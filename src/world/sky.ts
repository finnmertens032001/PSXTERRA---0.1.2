/**
 * Living sky orchestrator combining:
 * - SkyDome (Bayer-dithered gradient, pixel sun disc/glow, phase-masked moon)
 * - CloudLayers (world-anchored 3D PS1 clouds, cirrus, sea-of-clouds, sun rays, wisps)
 * - StarField (twinkling night stars + faint Milky Way band)
 */

import * as THREE from 'three';
import type { AppConfig, DayKeyframeConfig } from '../config';
import type { SkyTextureSet } from '../textures/sky';
import type { CelestialState } from './celestial';
import type { CloudLightingPalette } from './sky/cloudLighting';
import { CLOUD_SHADOW_WORLD_SCALE, CloudLayers } from './sky/clouds';
import type { CloudImmersionState, CloudQualityConfig, CloudQualityOption } from './sky/cloudSystem';
import { SkyDome } from './sky/skyDome';
import { StarField } from './sky/stars';
import {
  resolveTwilightAtmosphere,
  type TwilightArchetypeId,
  type TwilightCloudStyle,
} from './sky/twilightProfiles';
import { computeNightLighting, lerpHex } from './nightLighting';
import type { WeatherState } from './weather';
import { clamp, smoothstep } from '../core/math';

export interface SkyAtmosphereState {
  zenithHex: number;
  midSkyHex: number;
  horizonHex: number;
  fogHex: number;
  lightColorHex: number;
  ambientSkyHex: number;
  ambientGroundHex: number;
  twilightWeight: number;
  archetype: TwilightArchetypeId;
  cloudStyle: TwilightCloudStyle;
}

export class SkySystem {
  private readonly group = new THREE.Group();
  private readonly dome: SkyDome;
  private readonly clouds: CloudLayers;
  private readonly stars: StarField;
  private readonly sunDir = new THREE.Vector3(0.4, 0.7, 0.3);
  private atmosphereState: SkyAtmosphereState = {
    zenithHex: 0x3b78ca,
    midSkyHex: 0x89b8e6,
    horizonHex: 0xbcd4e8,
    fogHex: 0xc2d8e8,
    lightColorHex: 0xfff1dc,
    ambientSkyHex: 0x9cc0e6,
    ambientGroundHex: 0x56503c,
    twilightWeight: 0,
    archetype: 'fiery_ember',
    cloudStyle: 'stratocumulus_bars',
  };

  constructor(scene: THREE.Scene, _skyTex: SkyTextureSet) {
    this.dome = new SkyDome();
    this.clouds = new CloudLayers();
    this.stars = new StarField();
    this.group.add(this.dome.mesh, this.stars.group);
    scene.add(this.group);
    scene.add(this.clouds.worldGroup);
  }

  getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  getAtmosphereState(): SkyAtmosphereState {
    return this.atmosphereState;
  }

  getCloudShadowTex(): THREE.DataTexture {
    return this.clouds.shadowNoiseTex;
  }

  getCloudShadowOffset(): THREE.Vector2 {
    return this.clouds.shadowOffset;
  }

  getCloudShadowScale(): number {
    return CLOUD_SHADOW_WORLD_SCALE;
  }

  getCloudWorldGroup(): THREE.Object3D {
    return this.clouds.worldGroup;
  }

  setCloudDetailLevel(level: 0 | 1 | 2): void {
    this.clouds.setDetailLevel(level);
  }

  setCloudQuality(option: CloudQualityOption): void {
    this.clouds.setCloudQuality(option);
  }

  getCloudQualityConfig(): CloudQualityConfig {
    return this.clouds.getQualityConfig();
  }

  getCloudLighting(): CloudLightingPalette {
    return this.clouds.getLightingState();
  }

  getCloudImmersion(): CloudImmersionState {
    return this.clouds.getImmersionState();
  }

  update(
    dt: number,
    elapsed: number,
    cameraPos: THREE.Vector3,
    pal: DayKeyframeConfig,
    cel: CelestialState,
    weather: WeatherState,
    cfg: AppConfig,
    baseElevM = 0,
    dayOfYear = 172,
    latDeg = 46,
    hourLocal = 10.5,
    cameraQuat?: THREE.Quaternion,
    lonDeg = 25,
  ): void {
    this.group.position.copy(cameraPos);
    this.sunDir.set(cel.sunDir.x, cel.sunDir.y, cel.sunDir.z);
    const nl = computeNightLighting(cel, weather.cloudCoverage);
    const twilight = resolveTwilightAtmosphere({
      sunElevationDeg: cel.sunElevationDeg,
      dayOfYear,
      hourLocal,
      latDeg,
      lonDeg,
      cloudCoverage: weather.cloudCoverage,
      stormIntensity: weather.stormIntensity,
    });

    const isDryDistant = weather.activeKind === 'distant_thunder';
    const overcastAmt = isDryDistant
      ? 0
      : clamp(Math.max(weather.precipAmount * 1.12, weather.stormIntensity * 0.95), 0, 1);

    // Keep twilight vivid around horizon (-4.5°..+7°) and sink smoothly into night below -4.5°
    const duskKeep = smoothstep(-12.5, -4.5, cel.sunElevationDeg);
    const twBlend = clamp(twilight.twilightWeight * duskKeep * (1 - overcastAmt * 0.82), 0, 1);

    let effZenith = lerpHex(pal.zenith, nl.skyZenithHex, cel.nightFactor);
    let effHorizon = lerpHex(pal.horizon, nl.skyHorizonHex, cel.nightFactor);
    effZenith = lerpHex(effZenith, twilight.zenithHex, twBlend * 0.92);
    effHorizon = lerpHex(effHorizon, twilight.horizonHex, twBlend * 0.92);

    const baseFogHex = lerpHex(pal.fog, nl.fogHex, cel.nightFactor);
    let effFog = lerpHex(baseFogHex, twilight.fogHex, twBlend * 0.85);
    const effLightColor = lerpHex(pal.lightColor, twilight.sunLightHex, twBlend * 0.86);
    const effAmbientSky = lerpHex(
      lerpHex(pal.ambientSky, nl.ambientSkyHex, cel.nightFactor),
      twilight.ambientSkyHex,
      twBlend * 0.78,
    );
    const effAmbientGround = lerpHex(
      lerpHex(pal.ambientGround, nl.ambientGroundHex, cel.nightFactor),
      twilight.ambientGroundHex,
      twBlend * 0.78,
    );

    if (overcastAmt > 0.01) {
      const snowShare = clamp(
        weather.localSnowFactor * (weather.precipAmount > 0.05 ? 1 : weather.snowModeBlend),
        0,
        1,
      );
      const rainStageHex = lerpHex(0x64707d, 0x1b202a, clamp(weather.stormIntensity, 0, 1));
      const rainHorizHex = lerpHex(0x7d8895, 0x262c37, clamp(weather.stormIntensity, 0, 1));
      const snowZenHex = 0x7e8a98;
      const snowHorizHex = 0x9aa6b4;
      const dayKeep = 1 - cel.nightFactor * 0.85;
      const overcastZenHex = lerpHex(rainStageHex, snowZenHex, snowShare);
      const overcastHorHex = lerpHex(rainHorizHex, snowHorizHex, snowShare);
      effZenith = lerpHex(effZenith, overcastZenHex, clamp(overcastAmt * 0.92 * dayKeep, 0, 0.94));
      effHorizon = lerpHex(effHorizon, overcastHorHex, clamp(overcastAmt * 0.86 * dayKeep, 0, 0.90));
      effFog = lerpHex(effFog, overcastHorHex, clamp(overcastAmt * 0.82 * dayKeep, 0, 0.88));
    }

    const effMidSky = lerpHex(lerpHex(effHorizon, effZenith, 0.42), twilight.midSkyHex, twBlend * 0.94);
    this.atmosphereState = {
      zenithHex: effZenith,
      midSkyHex: effMidSky,
      horizonHex: effHorizon,
      fogHex: effFog,
      lightColorHex: effLightColor,
      ambientSkyHex: effAmbientSky,
      ambientGroundHex: effAmbientGround,
      twilightWeight: twBlend,
      archetype: twilight.archetype,
      cloudStyle: twilight.cloudStyle,
    };

    const domePal = twBlend > 0.01 ? { ...pal, lightColor: effLightColor } : pal;
    this.dome.update(domePal, cel, effZenith, effHorizon, overcastAmt, {
      midSkyHex: effMidSky,
      sunGlowHex: twilight.sunGlowHex,
      twilightWeight: twBlend,
      midBandHeight: twilight.midBandHeight,
      horizonBloomPow: twilight.horizonBloomPow,
      sunGlowStrength: twilight.sunGlowStrength,
      sunDiskScale: twilight.sunDiskScale,
      antiSolarStrength: twilight.antiSolarStrength,
    });
    this.stars.update(elapsed, cel.nightFactor, cfg.ENABLE_STARS, cfg.ENABLE_MILKY_WAY, nl.moonGlow);
    this.clouds.update(
      dt,
      cfg.ENABLE_CLOUDS,
      domePal,
      cel,
      weather,
      cameraPos,
      baseElevM,
      dayOfYear,
      latDeg,
      hourLocal,
      cameraQuat,
      effHorizon,
      twilight,
    );
  }

  getRootObject(): THREE.Object3D {
    return this.group;
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.dome.dispose();
    this.clouds.dispose();
    this.stars.dispose();
  }
}
