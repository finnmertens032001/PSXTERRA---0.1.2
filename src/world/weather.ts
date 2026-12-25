/**
 * Global weather state: slowly turning wind direction, gusting speed,
 * drifting cloud coverage, dynamic/manual weather modes (clear, rain, snow,
 * distant thunder without rain, thunderstorm), smooth rain-to-snow coldness
 * blending, surface wetness, and lightning/thunder scheduling.
 * Zero Three.js imports (unit-testable).
 */

import { clamp, lerp, smoothstep } from '../core/math';
import { fbm2D } from '../core/noise';
import type { ClimateKind } from './climate';

export type WeatherMode =
  | 'auto'
  | 'clear'
  | 'light_rain'
  | 'rain'
  | 'heavy_rain'
  | 'snow'
  | 'distant_thunder'
  | 'thunderstorm';

export type ActiveWeatherKind = Exclude<WeatherMode, 'auto'>;

export interface WeatherModeOption {
  readonly id: WeatherMode;
  readonly label: string;
  readonly subtitle: string;
  readonly swatchHex: string;
}

export const WEATHER_MODE_OPTIONS: ReadonlyArray<WeatherModeOption> = [
  { id: 'auto', label: 'Auto (Dynamic)', subtitle: 'Naturally shifts over time', swatchHex: '#8ba3a8' },
  { id: 'clear', label: 'Clear', subtitle: 'Dry sky & gentle breeze', swatchHex: '#7eb2de' },
  { id: 'light_rain', label: 'Light Rain', subtitle: 'Soft drizzle, light overcast & breeze', swatchHex: '#6c88a3' },
  { id: 'rain', label: 'Moderate Rain', subtitle: 'Steady rainfall, shaded clouds & gusts', swatchHex: '#4f7090' },
  { id: 'heavy_rain', label: 'Heavy Rain', subtitle: 'Pouring rain, dark dense overcast & wind', swatchHex: '#3c526b' },
  { id: 'snow', label: 'Snow', subtitle: 'Drifting snow & pale winter overcast', swatchHex: '#c8d6e2' },
  { id: 'distant_thunder', label: 'Distant Thunder', subtitle: 'No rain · far dark clouds & rumble', swatchHex: '#56596e' },
  { id: 'thunderstorm', label: 'Heavy Thunderstorm', subtitle: 'Torrential rain, black clouds & lightning', swatchHex: '#252b38' },
];

export interface ThunderEvent {
  /** 0..1 strength of the thunder boom. */
  intensity: number;
  /** 0 = close sharp crack, 1 = very far muffled rolling rumble. */
  distance: number;
  /** True when originating from dry distant thunder (no rain). */
  isDistant: boolean;
}

export interface WeatherState {
  windDirX: number;
  windDirZ: number;
  windSpeed: number; // ~0.4 .. 3.2 normalized strength
  gust: number; // 0 .. 1 instantaneous gust pulse
  cloudCoverage: number; // 0 .. 1
  cloudOffsetX: number;
  cloudOffsetZ: number;
  // Weather modes & smooth intensities
  mode: WeatherMode;
  activeKind: ActiveWeatherKind;
  intensityTarget: number; // 0.25..1 user intensity scaler
  rainIntensity: number; // 0..1 precipitation rate for rain/sleet/storm (0 in clear & dry distant thunder)
  snowModeBlend: number; // 0..1 global snow-mode weight (1 when 'snow' mode is chosen)
  precipAmount: number; // 0..1 combined visible precipitation density (rain + snow)
  stormIntensity: number; // 0..1 dark brooding storm clouds/fog/wind
  wetness: number; // 0..1 surface wetness (slowly rises in rain, dries slowly after)
  fogBoost: number; // 0..1 extra fog closeness during heavy rain/snow/storm
  localSnowFactor: number; // 0..1 smoothed local rain(0) <-> sleet <-> snow(1) blend
  // Lightning & thunder state
  lightningFlash: number; // 0..1 sharp decaying flash (multiple sub-pulses)
  lightningDirX: number;
  lightningDirZ: number;
  lightningElevation: number; // radians/norm height (~0.08 horizon sheet glow .. 0.65 overhead bolt)
  lightningIsDistant: boolean;
  lightningBoltSeed: number;
  lightningBoltAge: number; // seconds since start of current strike
  thunderCount: number;
  pendingThunder: ThunderEvent | null;
}

interface PendingStrikeAudio {
  delayS: number;
  intensity: number;
  distance: number;
  isDistant: boolean;
}

interface ModeTarget {
  rain: number;
  snowMode: number;
  storm: number;
  cloudMin: number;
  windBase: number;
  gustScale: number;
  fogBoost: number;
}

function resolveTarget(kind: ActiveWeatherKind, scale: number): ModeTarget {
  const s = clamp(scale, 0.25, 1.0);
  const sn = (s - 0.25) / 0.75;
  switch (kind) {
    case 'clear':
      return {
        rain: 0,
        snowMode: 0,
        storm: 0,
        cloudMin: 0.12,
        windBase: 0.65,
        gustScale: 0.95,
        fogBoost: 0,
      };
    case 'light_rain':
      return {
        rain: lerp(0.16, 0.34, sn),
        snowMode: 0,
        storm: lerp(0.20, 0.36, sn),
        cloudMin: lerp(0.68, 0.78, s),
        windBase: lerp(0.82, 1.08, s),
        gustScale: lerp(0.95, 1.20, s),
        fogBoost: lerp(0.14, 0.28, s),
      };
    case 'rain':
      return {
        rain: lerp(0.42, 0.66, sn),
        snowMode: 0,
        storm: lerp(0.44, 0.64, sn),
        cloudMin: lerp(0.82, 0.91, s),
        windBase: lerp(1.08, 1.48, s),
        gustScale: lerp(1.15, 1.52, s),
        fogBoost: lerp(0.28, 0.48, s),
      };
    case 'heavy_rain':
      return {
        rain: lerp(0.70, 0.90, sn),
        snowMode: 0,
        storm: lerp(0.68, 0.86, sn),
        cloudMin: lerp(0.92, 0.97, s),
        windBase: lerp(1.42, 1.92, s),
        gustScale: lerp(1.35, 1.80, s),
        fogBoost: lerp(0.44, 0.66, s),
      };
    case 'snow':
      return {
        rain: 0,
        snowMode: lerp(0.45, 1.0, sn),
        storm: lerp(0.22, 0.52, s),
        cloudMin: lerp(0.76, 0.93, s),
        windBase: lerp(0.78, 1.48, s),
        gustScale: lerp(0.88, 1.50, s),
        fogBoost: lerp(0.32, 0.70, s),
      };
    case 'distant_thunder':
      return {
        rain: 0,
        snowMode: 0,
        storm: lerp(0.46, 0.78, s),
        cloudMin: lerp(0.28, 0.46, s),
        windBase: lerp(0.95, 1.45, s),
        gustScale: lerp(1.15, 1.50, s),
        fogBoost: lerp(0.16, 0.34, s),
      };
    case 'thunderstorm':
      return {
        rain: lerp(0.84, 1.0, sn),
        snowMode: 0,
        storm: lerp(0.84, 1.0, sn),
        cloudMin: lerp(0.96, 1.0, s),
        windBase: lerp(1.70, 2.38, s),
        gustScale: lerp(1.50, 2.08, s),
        fogBoost: lerp(0.56, 0.82, s),
      };
  }
}

/**
 * Computes a wide, organic, domain-warped local snow precipitation factor [0..1]
 * so rain smoothly fades into sleet and then pure snow as you climb toward cold regions
 * or mountain tops (never snapping at a biome border!).
 */
export function isWarmLowlandClimate(
  climateKind: ClimateKind,
  elevM: number,
  baseSnowLineM: number,
): boolean {
  if (climateKind === 'temperate') return false;
  if (!Number.isFinite(elevM) || !Number.isFinite(baseSnowLineM)) return true;
  // Warm belts never receive natural lowland snow unless well up toward alpine peaks.
  const marginM = climateKind === 'hotDesert' ? 60 : 140;
  return elevM < baseSnowLineM - marginM;
}

export function computeLocalSnowBlend(params: {
  elevM: number;
  baseSnowLineM: number;
  snowEnabled: boolean;
  latDeg: number;
  snowModeBlend: number;
  wx?: number;
  wz?: number;
  seed?: number;
  warmLowland?: boolean;
}): number {
  const {
    elevM,
    baseSnowLineM,
    snowEnabled,
    latDeg,
    snowModeBlend,
    wx = 0,
    wz = 0,
    seed = 0,
    warmLowland = false,
  } = params;

  // Explicit Snow mode gradually takes over regardless of elevation so users can see snow on any map.
  const forcedSnow = clamp(snowModeBlend, 0, 1);

  // Warm lowlands (desert, savanna, rainforest, Mediterranean coast) strictly never get natural snow.
  if (warmLowland) {
    return forcedSnow;
  }

  if (!snowEnabled || !Number.isFinite(elevM)) {
    // Polar fallback if terrain snow is disabled on a far-north map
    const polarCold = smoothstep(58, 76, Math.abs(latDeg));
    return clamp(Math.max(forcedSnow, polarCold * 0.85), 0, 1);
  }

  // Domain-warped organic transition edge (~±110 m horizontal variation so it never tracks a ruler contour)
  const warpX = wx + (fbm2D(wx * 0.0014, wz * 0.0014, 2, seed + 6101) - 0.5) * 320;
  const warpZ = wz + (fbm2D(wx * 0.0014 + 9.2, wz * 0.0014 - 5.7, 2, seed + 6121) - 0.5) * 320;
  const edgeWaveM = (fbm2D(warpX * 0.0022, warpZ * 0.0022, 2, seed + 6143) - 0.5) * 180;

  // Very wide smooth vertical fade: rain starts catching sleet ~160 m below baseSnowLineM
  // and finishes turning into pure snow ~180 m above baseSnowLineM (340 m total blend band!).
  const localLine = baseSnowLineM + edgeWaveM;
  const altCold = smoothstep(localLine - 160, localLine + 180, elevM);

  // Subtle latitude chill nudges cold transitions slightly lower far north
  const latCold = smoothstep(52, 72, Math.abs(latDeg)) * 0.35;
  const naturalCold = clamp(altCold + latCold * (1 - altCold * 0.5), 0, 1);

  return clamp(Math.max(forcedSnow, naturalCold), 0, 1);
}

/** Smooth approach helper for frame-rate independent transitions. */
function approachExp(cur: number, target: number, rate: number, dt: number): number {
  if (dt <= 0) return cur;
  const alpha = 1 - Math.exp(-rate * dt);
  return lerp(cur, target, alpha);
}

export class WeatherSystem {
  private elapsed = 0;
  private readonly baseCoverage: number;
  private overrideCoverage: number | null = null;
  private mode: WeatherMode = 'auto';
  private climateKind: ClimateKind = 'temperate';
  private autoKind: ActiveWeatherKind = 'clear';
  private autoTimerS = 140;
  private intensityTarget = 0.72;
  private strikeTimerS = 8.0;
  private flashTimer = 0;
  private flashDuration = 0.45;
  private flashDoublePulse = false;
  private flashPeak = 1.0;
  private pendingAudio: PendingStrikeAudio[] = [];
  private rngState = 1337;
  private windAngleOffset = 0;
  private state: WeatherState;

  constructor(defaultCoverage = 0.4) {
    this.baseCoverage = clamp(defaultCoverage, 0, 1);
    this.state = {
      windDirX: 0.86,
      windDirZ: 0.51,
      windSpeed: 0.9,
      gust: 0.2,
      cloudCoverage: this.baseCoverage,
      cloudOffsetX: 0,
      cloudOffsetZ: 0,
      mode: 'auto',
      activeKind: 'clear',
      intensityTarget: this.intensityTarget,
      rainIntensity: 0,
      snowModeBlend: 0,
      precipAmount: 0,
      stormIntensity: 0,
      wetness: 0,
      fogBoost: 0,
      localSnowFactor: 0,
      lightningFlash: 0,
      lightningDirX: 0.7,
      lightningDirZ: -0.71,
      lightningElevation: 0.25,
      lightningIsDistant: false,
      lightningBoltSeed: 1,
      lightningBoltAge: 99,
      thunderCount: 0,
      pendingThunder: null,
    };
  }

  private rand(): number {
    // Deterministic fast LCG for repeatable weather & unit tests
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  setCoverageOverride(cov: number | null): void {
    this.overrideCoverage = cov === null ? null : clamp(cov, 0, 1);
    if (this.overrideCoverage !== null && this.state.stormIntensity < 0.05) {
      this.state.cloudCoverage = this.overrideCoverage;
    }
  }

  setMode(mode: WeatherMode, immediate = false): void {
    this.mode = mode;
    this.state.mode = mode;
    if (mode !== 'auto') {
      this.state.activeKind = mode;
      if (mode === 'distant_thunder') {
        this.strikeTimerS = Math.min(this.strikeTimerS, 2.2);
      } else if (mode === 'thunderstorm') {
        this.strikeTimerS = Math.min(this.strikeTimerS, 1.8);
      }
    } else {
      this.state.activeKind = this.autoKind;
    }

    if (immediate) {
      const target = resolveTarget(this.state.activeKind, this.intensityTarget);
      this.state.rainIntensity = target.rain;
      this.state.snowModeBlend = target.snowMode;
      this.state.precipAmount = Math.max(target.rain, target.snowMode);
      this.state.stormIntensity = target.storm;
      this.state.fogBoost = target.fogBoost;
      this.state.wetness = target.rain > 0.05 ? clamp(target.rain * 0.9, 0, 1) : 0;
      this.state.localSnowFactor = target.snowMode;
    }
  }

  getMode(): WeatherMode {
    return this.mode;
  }

  setIntensity(intensity01: number): void {
    this.intensityTarget = clamp(intensity01, 0.25, 1.0);
    this.state.intensityTarget = this.intensityTarget;
  }

  getIntensity(): number {
    return this.intensityTarget;
  }

  /**
   * Sets the dominant Köppen climate driving dynamic 'auto' weather probabilities.
   * When `seedInitial` is true (or climate changes while in auto mode), seeds an authentic
   * starting condition (e.g. humid rain in tropical rainforest, dry clear in hot desert).
   */
  setClimateKind(kind: ClimateKind, seedInitial = false): void {
    const changed = this.climateKind !== kind;
    this.climateKind = kind;
    if (!seedInitial && !changed) return;

    if (kind === 'tropicalRainforest') {
      this.autoKind = this.rand() < 0.45 ? 'rain' : this.rand() < 0.78 ? 'heavy_rain' : 'light_rain';
      this.autoTimerS = 95 + this.rand() * 75;
    } else if (kind === 'hotDesert') {
      this.autoKind = 'clear';
      this.autoTimerS = 260 + this.rand() * 140;
    } else if (kind === 'savanna') {
      this.autoKind = 'clear';
      this.autoTimerS = 180 + this.rand() * 120;
    } else if (kind === 'mediterranean') {
      this.autoKind = 'clear';
      this.autoTimerS = 210 + this.rand() * 120;
    } else if (kind === 'tropicalParadise') {
      this.autoKind = 'clear';
      this.autoTimerS = 160 + this.rand() * 90;
    } else {
      // Preserve exact default temperate behavior
      if (seedInitial) {
        this.autoKind = 'clear';
        this.autoTimerS = 140;
      }
    }

    if (this.mode === 'auto') {
      this.state.activeKind = this.autoKind;
      if (seedInitial || changed) {
        const target = resolveTarget(this.autoKind, this.intensityTarget);
        this.state.rainIntensity = target.rain;
        this.state.snowModeBlend = target.snowMode;
        this.state.precipAmount = Math.max(target.rain, target.snowMode);
        this.state.stormIntensity = target.storm;
        this.state.fogBoost = target.fogBoost;
        this.state.wetness = kind === 'hotDesert' ? 0 : target.rain > 0.05 ? clamp(target.rain * 0.9, 0, 1) : 0;
        if (kind !== 'temperate') {
          this.state.localSnowFactor = 0;
        }
      }
    }
  }

  getClimateKind(): ClimateKind {
    return this.climateKind;
  }

  /** Smoothly feeds current world altitude/latitude coldness so rain and snow crossfade gracefully. */
  updateLocalColdness(targetSnowFactor: number, dtSeconds: number, immediate = false): void {
    const t = clamp(targetSnowFactor, 0, 1);
    if (immediate) {
      this.state.localSnowFactor = t;
    } else {
      // Gentle ~1.8s crossfade so rain and snow nicely & slowly fade into each other
      this.state.localSnowFactor = approachExp(this.state.localSnowFactor, t, 0.85, Math.min(Math.max(dtSeconds, 0), 0.25));
    }
  }

  /** Manually trigger a lightning flash & delayed thunder roll (for testing or P menu button). */
  triggerLightning(distantOverride?: boolean): void {
    const isDistant =
      distantOverride !== undefined
        ? distantOverride
        : this.state.activeKind === 'distant_thunder' || this.state.rainIntensity < 0.2;
    const angle = this.rand() * Math.PI * 2;
    this.state.lightningDirX = Math.cos(angle);
    this.state.lightningDirZ = Math.sin(angle);
    this.state.lightningIsDistant = isDistant;
    this.state.lightningElevation = isDistant ? 0.08 + this.rand() * 0.14 : 0.34 + this.rand() * 0.30;
    this.state.lightningBoltSeed = Math.floor(this.rand() * 100000) + 1;
    this.state.lightningBoltAge = 0;

    this.flashTimer = 0;
    this.flashDuration = isDistant ? 0.55 + this.rand() * 0.35 : 0.36 + this.rand() * 0.22;
    this.flashDoublePulse = this.rand() > (isDistant ? 0.45 : 0.30);
    this.flashPeak = isDistant ? 0.45 + this.rand() * 0.30 : 0.85 + this.rand() * 0.25;
    this.state.thunderCount += 1;

    // Speed of sound feel: far dry thunder rolls in after 3.0–6.2 s; close storms crack after 0.35–2.1 s
    const distance = isDistant ? clamp(0.68 + this.rand() * 0.30, 0.65, 1.0) : clamp(0.08 + this.rand() * 0.48, 0.05, 0.65);
    const delayS = isDistant ? 2.4 + this.rand() * 3.4 : 0.3 + this.rand() * 1.8;
    const intensity = isDistant ? 0.52 + this.rand() * 0.34 : 0.78 + this.rand() * 0.22;

    this.pendingAudio.push({
      delayS,
      intensity: intensity * lerp(0.75, 1.0, this.intensityTarget),
      distance,
      isDistant,
    });
  }

  private advanceAutoCycle(dt: number): void {
    this.autoTimerS -= dt;
    if (this.autoTimerS > 0) return;

    const r = this.rand();
    if (this.climateKind === 'hotDesert') {
      // Sahara / hot desert: bone-dry (~95% clear, rare dry distant thunder, zero auto rain/snow)
      if (this.autoKind === 'clear' && r < 0.05) {
        this.autoKind = 'distant_thunder';
        this.autoTimerS = 50 + this.rand() * 45;
      } else {
        this.autoKind = 'clear';
        this.autoTimerS = 260 + this.rand() * 180;
      }
      this.state.activeKind = this.autoKind;
      return;
    }

    if (this.climateKind === 'tropicalRainforest') {
      // Tropical rainforest: almost always raining (~85% rain/heavy_rain/thunderstorm, brief misty breaks)
      if (r < 0.14) {
        this.autoKind = 'clear';
        this.autoTimerS = 26 + this.rand() * 24;
      } else if (r < 0.34) {
        this.autoKind = 'light_rain';
        this.autoTimerS = 75 + this.rand() * 60;
      } else if (r < 0.66) {
        this.autoKind = 'rain';
        this.autoTimerS = 95 + this.rand() * 75;
      } else if (r < 0.88) {
        this.autoKind = 'heavy_rain';
        this.autoTimerS = 80 + this.rand() * 65;
      } else {
        this.autoKind = 'thunderstorm';
        this.autoTimerS = 65 + this.rand() * 55;
      }
      this.state.activeKind = this.autoKind;
      return;
    }

    if (this.climateKind === 'savanna') {
      // Savanna: warm sunny dry spells + occasional dramatic afternoon thunderstorms
      if (this.autoKind === 'clear') {
        if (r < 0.72) {
          this.autoKind = 'clear';
          this.autoTimerS = 170 + this.rand() * 120;
        } else if (r < 0.90) {
          this.autoKind = 'distant_thunder';
          this.autoTimerS = 65 + this.rand() * 45;
        } else {
          this.autoKind = 'thunderstorm';
          this.autoTimerS = 65 + this.rand() * 55;
        }
      } else if (this.autoKind === 'distant_thunder') {
        this.autoKind = r < 0.55 ? 'thunderstorm' : 'clear';
        this.autoTimerS = r < 0.55 ? 65 + this.rand() * 50 : 170 + this.rand() * 120;
      } else if (this.autoKind === 'thunderstorm') {
        this.autoKind = r < 0.50 ? 'rain' : 'clear';
        this.autoTimerS = r < 0.50 ? 55 + this.rand() * 40 : 180 + this.rand() * 130;
      } else {
        this.autoKind = 'clear';
        this.autoTimerS = 185 + this.rand() * 130;
      }
      this.state.activeKind = this.autoKind;
      return;
    }

    if (this.climateKind === 'mediterranean') {
      // Mediterranean: mostly sunny clear skies with occasional light passing showers
      if (this.autoKind === 'clear') {
        if (r < 0.76) {
          this.autoKind = 'clear';
          this.autoTimerS = 190 + this.rand() * 130;
        } else if (r < 0.94) {
          this.autoKind = 'light_rain';
          this.autoTimerS = 55 + this.rand() * 45;
        } else {
          this.autoKind = 'rain';
          this.autoTimerS = 50 + this.rand() * 40;
        }
      } else {
        this.autoKind = r < 0.25 && this.autoKind === 'light_rain' ? 'rain' : 'clear';
        this.autoTimerS = this.autoKind === 'clear' ? 200 + this.rand() * 140 : 50 + this.rand() * 40;
      }
      this.state.activeKind = this.autoKind;
      return;
    }

    if (this.climateKind === 'tropicalParadise') {
      // Tropical Palm Paradise (Hawaii): bright sunny skies with short warm passing showers, zero snow
      if (this.autoKind === 'clear') {
        if (r < 0.68) {
          this.autoKind = 'clear';
          this.autoTimerS = 140 + this.rand() * 100;
        } else if (r < 0.86) {
          this.autoKind = 'light_rain';
          this.autoTimerS = 22 + this.rand() * 20;
        } else if (r < 0.94) {
          this.autoKind = 'rain';
          this.autoTimerS = 26 + this.rand() * 22;
        } else {
          this.autoKind = 'distant_thunder';
          this.autoTimerS = 40 + this.rand() * 25;
        }
      } else {
        // Passing showers clear rapidly back to sunshine
        this.autoKind = r < 0.85 ? 'clear' : 'light_rain';
        this.autoTimerS = this.autoKind === 'clear' ? 150 + this.rand() * 80 : 20 + this.rand() * 16;
      }
      this.state.activeKind = this.autoKind;
      return;
    }

    // Temperate default cycle (strictly unchanged)
    if (this.autoKind === 'clear') {
      if (r < 0.32) {
        this.autoKind = 'distant_thunder';
        this.autoTimerS = 70 + this.rand() * 55;
      } else if (r < 0.72) {
        this.autoKind = 'light_rain';
        this.autoTimerS = 75 + this.rand() * 65;
      } else {
        this.autoKind = 'rain';
        this.autoTimerS = 85 + this.rand() * 80;
      }
    } else if (this.autoKind === 'distant_thunder') {
      if (r < 0.40) {
        this.autoKind = 'heavy_rain';
        this.autoTimerS = 70 + this.rand() * 65;
      } else if (r < 0.75) {
        this.autoKind = 'thunderstorm';
        this.autoTimerS = 75 + this.rand() * 65;
      } else {
        this.autoKind = 'clear';
        this.autoTimerS = 140 + this.rand() * 100;
      }
    } else if (this.autoKind === 'light_rain') {
      if (r < 0.62) {
        this.autoKind = 'rain';
        this.autoTimerS = 85 + this.rand() * 75;
      } else {
        this.autoKind = 'clear';
        this.autoTimerS = 140 + this.rand() * 100;
      }
    } else if (this.autoKind === 'rain') {
      if (r < 0.42) {
        this.autoKind = 'heavy_rain';
        this.autoTimerS = 70 + this.rand() * 65;
      } else if (r < 0.65) {
        this.autoKind = 'light_rain';
        this.autoTimerS = 60 + this.rand() * 50;
      } else {
        this.autoKind = 'clear';
        this.autoTimerS = 150 + this.rand() * 110;
      }
    } else if (this.autoKind === 'heavy_rain') {
      if (r < 0.48) {
        this.autoKind = 'thunderstorm';
        this.autoTimerS = 75 + this.rand() * 65;
      } else {
        this.autoKind = 'rain';
        this.autoTimerS = 75 + this.rand() * 65;
      }
    } else {
      this.autoKind = r < 0.45 ? 'heavy_rain' : r < 0.80 ? 'rain' : 'clear';
      this.autoTimerS = 95 + this.rand() * 85;
    }
    this.state.activeKind = this.autoKind;
  }

  update(dtSeconds: number): WeatherState {
    const dt = dtSeconds > 0 && dtSeconds < 1.0 ? dtSeconds : 0;
    this.elapsed += dt;
    const t = this.elapsed;

    // Clear one-shot thunder event from previous tick
    this.state.pendingThunder = null;

    if (this.mode === 'auto' && dt > 0) {
      this.advanceAutoCycle(dt);
    } else if (this.mode !== 'auto') {
      this.state.activeKind = this.mode;
    }

    const target = resolveTarget(this.state.activeKind, this.intensityTarget);
    // Smooth ~2.5-3.5 second transitions for rain, snow, storm darkening & fog
    const rampInRate = 0.72;
    const rampOutRate = 0.48;
    const snowRate = 0.65;
    this.state.rainIntensity = approachExp(
      this.state.rainIntensity,
      target.rain,
      target.rain > this.state.rainIntensity ? rampInRate : rampOutRate,
      dt,
    );
    this.state.snowModeBlend = approachExp(this.state.snowModeBlend, target.snowMode, snowRate, dt);
    this.state.stormIntensity = approachExp(
      this.state.stormIntensity,
      target.storm,
      target.storm > this.state.stormIntensity ? 0.65 : 0.40,
      dt,
    );
    this.state.fogBoost = approachExp(this.state.fogBoost, target.fogBoost, 0.55, dt);

    // Combined precipitation density so rain<->snow crossfade stays rich without dipping to 0
    this.state.precipAmount = clamp(Math.max(this.state.rainIntensity, this.state.snowModeBlend), 0, 1);

    // Wetness rises during rain (slowed when falling mostly as snow, suppressed in hot desert auto mode)
    const activeLiquidRain =
      this.climateKind === 'hotDesert' && this.mode === 'auto'
        ? 0
        : this.state.rainIntensity * (1 - clamp(this.state.localSnowFactor, 0, 1) * 0.85);
    const wetTarget = activeLiquidRain > 0.05 ? clamp(activeLiquidRain * 1.15, 0, 1) : 0;
    const wetRate = wetTarget > this.state.wetness ? 0.26 : 0.06;
    this.state.wetness = approachExp(this.state.wetness, wetTarget, wetRate, dt);

    // Slow wind direction drift across minutes (+ subtle storm shift)
    this.windAngleOffset += this.state.stormIntensity * dt * 0.015;
    const angle = 0.52 + this.windAngleOffset + Math.sin(t * 0.008) * 0.65 + Math.cos(t * 0.0031) * 0.35;
    this.state.windDirX = Math.cos(angle);
    this.state.windDirZ = Math.sin(angle);

    // Smooth breeze + stronger storm gusts during heavy rain/thunderstorm
    const gustWave = Math.max(0, Math.sin(t * 0.21) * Math.sin(t * 0.073 + 1.1));
    const stormGustWave = Math.max(0, Math.sin(t * 0.63 + 0.7) * Math.sin(t * 0.29 + 2.3));
    const rawGust = lerp(gustWave * 1.2, Math.max(gustWave * 1.1, stormGustWave * 1.35), this.state.stormIntensity);
    this.state.gust = clamp(rawGust, 0, 1);
    const targetWindSpeed = target.windBase + Math.sin(t * 0.05) * 0.25 + this.state.gust * target.gustScale;
    this.state.windSpeed = approachExp(this.state.windSpeed, Math.max(0.4, targetWindSpeed), 0.95, dt);

    // Slowly drifting cloud coverage around base default, raised smoothly for rain/snow/storms
    let baseTargetCov: number;
    if (this.overrideCoverage === null) {
      const drift = Math.sin(t * 0.011 + 0.4) * 0.14 + Math.cos(t * 0.0047) * 0.08;
      baseTargetCov = clamp(this.baseCoverage + drift, 0.12, 0.82);
    } else {
      baseTargetCov = this.overrideCoverage;
    }
    const desiredCov = Math.max(baseTargetCov, target.cloudMin * clamp(this.state.stormIntensity * 1.15 + this.state.precipAmount * 0.6, 0, 1));
    if (this.overrideCoverage !== null && this.state.stormIntensity < 0.02 && this.state.precipAmount < 0.02) {
      this.state.cloudCoverage = this.overrideCoverage;
    } else {
      const covRate = desiredCov > this.state.cloudCoverage ? 0.56 : 0.36;
      this.state.cloudCoverage = approachExp(this.state.cloudCoverage, clamp(desiredCov, 0, 0.98), covRate, dt);
    }

    // World-space cloud scroll offset (shared by cloud planes & ground cloud shadows)
    const speedMetersPerSec = 18 * this.state.windSpeed;
    this.state.cloudOffsetX += this.state.windDirX * speedMetersPerSec * Math.min(dt, 0.25);
    this.state.cloudOffsetZ += this.state.windDirZ * speedMetersPerSec * Math.min(dt, 0.25);

    // Lightning scheduling for distant thunder (dry!) and thunderstorm
    const canThunder =
      this.state.activeKind === 'distant_thunder' || this.state.activeKind === 'thunderstorm';
    if (canThunder && dt > 0) {
      this.strikeTimerS -= dt;
      if (this.strikeTimerS <= 0) {
        const isDistant = this.state.activeKind === 'distant_thunder';
        this.triggerLightning(isDistant);
        const pace = lerp(1.5, 0.72, this.intensityTarget);
        this.strikeTimerS = isDistant
          ? (8.5 + this.rand() * 11.5) * pace
          : (4.8 + this.rand() * 8.2) * pace;
      }
    }

    // Active lightning flash envelope (double flicker for realistic storm snap)
    if (this.state.lightningBoltAge < 3.0) {
      this.state.lightningBoltAge += dt;
    }
    if (this.flashTimer < this.flashDuration) {
      this.flashTimer += dt;
      const p = clamp(this.flashTimer / Math.max(0.05, this.flashDuration), 0, 1);
      const pulse1 = Math.exp(-p * 6.5) * (1 - smoothstep(0.85, 1.0, p));
      const pulse2 = this.flashDoublePulse
        ? Math.exp(-Math.pow((p - 0.34) * 10.5, 2)) * 0.72
        : 0;
      this.state.lightningFlash = clamp(Math.max(pulse1, pulse2) * this.flashPeak, 0, 1.0);
    } else {
      this.state.lightningFlash = 0;
    }

    // Advance delayed thunder audio queue (emits at most one per frame)
    if (this.pendingAudio.length > 0 && dt > 0) {
      for (let i = this.pendingAudio.length - 1; i >= 0; i--) {
        const item = this.pendingAudio[i];
        item.delayS -= dt;
        if (item.delayS <= 0) {
          this.pendingAudio.splice(i, 1);
          if (!this.state.pendingThunder || item.intensity > this.state.pendingThunder.intensity) {
            this.state.pendingThunder = {
              intensity: item.intensity,
              distance: item.distance,
              isDistant: item.isDistant,
            };
          }
        }
      }
    }

    return this.state;
  }

  getState(): WeatherState {
    return this.state;
  }
}
