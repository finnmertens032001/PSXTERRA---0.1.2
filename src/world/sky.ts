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
import { computeNightLighting, lerpHex } from './nightLighting';
import type { WeatherState } from './weather';

export class SkySystem {
  private readonly group = new THREE.Group();
  private readonly dome: SkyDome;
  private readonly clouds: CloudLayers;
  private readonly stars: StarField;
  private readonly sunDir = new THREE.Vector3(0.4, 0.7, 0.3);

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
  ): void {
    this.group.position.copy(cameraPos);
    this.sunDir.set(cel.sunDir.x, cel.sunDir.y, cel.sunDir.z);
    const nl = computeNightLighting(cel, weather.cloudCoverage);
    const effZenith = lerpHex(pal.zenith, nl.skyZenithHex, cel.nightFactor);
    const effHorizon = lerpHex(pal.horizon, nl.skyHorizonHex, cel.nightFactor);
    this.dome.update(pal, cel, effZenith, effHorizon);
    this.stars.update(elapsed, cel.nightFactor, cfg.ENABLE_STARS, cfg.ENABLE_MILKY_WAY, nl.moonGlow);
    this.clouds.update(
      dt,
      cfg.ENABLE_CLOUDS,
      pal,
      cel,
      weather,
      cameraPos,
      baseElevM,
      dayOfYear,
      latDeg,
      hourLocal,
      cameraQuat,
      effHorizon,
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
