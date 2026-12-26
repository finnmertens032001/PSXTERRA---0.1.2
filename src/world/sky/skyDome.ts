/**
 * Bayer-dithered multi-band PS1/PS2 sky gradient dome with dramatic
 * sunrise/sunset scatter, anti-solar twilight belt, crisp pixel sun disc
 * with stepped dithered corona, and phase-masked pixel moon.
 */

import * as THREE from 'three';
import type { DayKeyframeConfig } from '../../config';
import type { CelestialState } from '../celestial';

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const DOME_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uZenith;
uniform vec3 uMidSky;
uniform vec3 uHorizon;
uniform vec3 uFog;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSunGlowColor;
uniform vec3 uMoonDir;
uniform float uMoonPhase;
uniform float uNightFactor;
uniform float uOvercast;
uniform float uTwilight;
uniform float uMidHeight;
uniform float uBloomPow;
uniform float uSunGlowStrength;
uniform float uSunDiskScale;
uniform float uAntiSolarStrength;
varying vec3 vDir;

float bayer4(vec2 p) {
  vec2 m = mod(floor(p), 4.0);
  int idx = int(m.y) * 4 + int(m.x);
  if (idx == 0) return 0.0 / 16.0 - 0.5;
  if (idx == 1) return 8.0 / 16.0 - 0.5;
  if (idx == 2) return 2.0 / 16.0 - 0.5;
  if (idx == 3) return 10.0 / 16.0 - 0.5;
  if (idx == 4) return 12.0 / 16.0 - 0.5;
  if (idx == 5) return 4.0 / 16.0 - 0.5;
  if (idx == 6) return 14.0 / 16.0 - 0.5;
  if (idx == 7) return 6.0 / 16.0 - 0.5;
  if (idx == 8) return 3.0 / 16.0 - 0.5;
  if (idx == 9) return 11.0 / 16.0 - 0.5;
  if (idx == 10) return 1.0 / 16.0 - 0.5;
  if (idx == 11) return 9.0 / 16.0 - 0.5;
  if (idx == 12) return 15.0 / 16.0 - 0.5;
  if (idx == 13) return 7.0 / 16.0 - 0.5;
  if (idx == 14) return 13.0 / 16.0 - 0.5;
  return 5.0 / 16.0 - 0.5;
}

void main() {
  vec3 dir = normalize(vDir);
  float b = bayer4(gl_FragCoord.xy);
  float h = clamp(dir.y, 0.0, 1.0);

  vec3 sDir = normalize(uSunDir);
  float sunCos = max(dot(dir, sDir), 0.0);
  float antiCos = max(dot(dir, -sDir), 0.0);
  float overcastFade = 1.0 - smoothstep(0.15, 0.72, uOvercast);

  // PS1/PS2 3-stop Bayer-dithered sky gradient (horizon -> twilight mid-belt -> zenith)
  float ditherH = clamp(pow(h, 0.64) + b * 0.042, 0.0, 1.0);
  float midPivot = clamp(uMidHeight, 0.14, 0.45);
  float lowT = smoothstep(0.0, midPivot, ditherH);
  float highT = smoothstep(midPivot * 0.82, 1.0, ditherH);
  float lowBand = floor(lowT * 12.0 + 0.5) / 12.0;
  float highBand = floor(highT * 14.0 + 0.5) / 14.0;

  // Keep mid-sky blend dormant at midday/night and vivid during sunrise/sunset
  vec3 baseSky = mix(uHorizon, uZenith, floor(ditherH * 16.0 + 0.5) / 16.0);
  vec3 twilightSky = mix(uHorizon, uMidSky, lowBand);
  twilightSky = mix(twilightSky, uZenith, highBand);
  vec3 sky = mix(baseSky, twilightSky, clamp(uTwilight * overcastFade, 0.0, 1.0));

  // Directional sunrise/sunset horizon fire & wide solar sector scatter
  float horizonBand = pow(1.0 - h, max(1.8, uBloomPow));
  float wideBelt = pow(1.0 - h, 2.2) * (0.28 + 0.72 * pow(sunCos, 1.8));
  float lowSunGlow = (1.0 - smoothstep(-0.02, 0.30, max(sDir.y, -0.05))) * (1.0 - uNightFactor * 0.88);
  float twGlow = clamp(uTwilight * 0.85 + lowSunGlow * 0.45, 0.0, 1.25);

  float sunScatterRaw =
    (pow(sunCos, 4.5) * horizonBand * 0.52 + pow(sunCos, 14.0) * pow(1.0 - h, 1.4) * 0.32 + wideBelt * 0.18) *
    twGlow * uSunGlowStrength * (0.12 + 0.88 * overcastFade);
  float sunScatterBand = floor(clamp(sunScatterRaw + b * 0.055, 0.0, 1.5) * 10.0 + 0.5) / 10.0;
  sky += uSunGlowColor * sunScatterBand;

  // Anti-solar Belt of Venus (soft rose/plum glow opposite the rising/setting sun)
  if (uTwilight > 0.02 && uAntiSolarStrength > 0.01) {
    float antiBand = smoothstep(0.02, 0.14, h) * (1.0 - smoothstep(0.14, 0.42, h));
    float antiAmt = antiBand * pow(antiCos, 2.0) * uTwilight * uAntiSolarStrength * overcastFade;
    float antiStep = floor(clamp(antiAmt + b * 0.06, 0.0, 1.0) * 6.0 + 0.5) / 6.0;
    sky = mix(sky, uMidSky * 1.15, antiStep * 0.42);
  }

  // Crisp pixel sun disc + stepped Bayer-dithered PS1 corona
  float sunVis = smoothstep(-0.05, 0.045, sDir.y) * overcastFade;
  float rawDot = dot(dir, sDir);
  float haloInner = pow(sunCos, 36.0) * 0.48 * (0.65 + uTwilight * 0.65);
  float haloOuter = pow(sunCos, 10.0) * 0.18 * uTwilight * uSunGlowStrength;
  float haloStepped = floor(clamp((haloInner + haloOuter) * sunVis + b * 0.055, 0.0, 1.2) * 8.0 + 0.5) / 8.0;

  // Sun disk slightly enlarges near the horizon (classic PS1/PS2 sunset sun)
  float diskRadius = mix(0.00145, 0.00245, clamp(uTwilight * (1.0 - smoothstep(0.0, 0.22, max(sDir.y, 0.0))), 0.0, 1.0)) * uSunDiskScale;
  float sunThresh = 1.0 - diskRadius;
  float sunDisc = step(sunThresh, rawDot + b * 0.00035) * sunVis;
  vec3 discCol = mix(uSunColor, uSunGlowColor * 1.18, uTwilight * 0.45);
  sky += uSunGlowColor * haloStepped + discCol * sunDisc * 1.55;

  // Crisp pixel moon disc with synodic phase shadow & smooth tight dithered halo
  vec3 mDir = normalize(uMoonDir);
  float mDot = dot(dir, mDir);
  float moonIllum = clamp(0.5 - 0.5 * cos(uMoonPhase * 6.2831853), 0.0, 1.0);
  float moonVis = smoothstep(-0.04, 0.10, mDir.y) * smoothstep(0.08, 0.55, uNightFactor + 0.25);

  if (moonVis > 0.01 && moonIllum > 0.02 && mDot > 0.94) {
    float haloFade = smoothstep(0.96, 0.999, mDot);
    float haloAmt = pow(max(mDot, 0.0), 140.0) * haloFade * moonIllum * moonVis;
    float haloBand = floor(clamp(haloAmt + b * 0.06, 0.0, 1.0) * 6.0 + 0.5) / 6.0;
    sky += vec3(0.08, 0.11, 0.19) * haloBand * 0.55;
  }

  if (mDot > 0.9974 && moonVis > 0.01) {
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), mDir));
    vec3 up = cross(mDir, right);
    vec2 lp = vec2(dot(dir - mDir, right), dot(dir - mDir, up)) / 0.048;
    float r2 = dot(lp, lp);
    if (r2 < 1.0) {
      float z = sqrt(max(0.0, 1.0 - r2));
      float pa = (uMoonPhase - 0.5) * 6.2831853;
      vec3 litDir = vec3(sin(pa), 0.08, cos(pa));
      float lit = dot(normalize(vec3(lp.x, lp.y, z)), normalize(litDir));
      float craters = 0.80 + 0.20 * sin(lp.x * 11.0) * cos(lp.y * 9.0 + lp.x * 5.0);
      vec3 moonCol = vec3(0.55, 0.62, 0.78) * craters * (0.45 + moonIllum * 0.55);
      float phaseMask = smoothstep(-0.08, 0.12, lit + b * 0.08);
      vec3 earthshine = sky * 0.35 + vec3(0.001, 0.0016, 0.0032);
      sky = mix(sky, mix(earthshine, moonCol, phaseMask), moonVis);
    }
  }

  // Blend cleanly below the horizon into palette fog
  float below = smoothstep(0.05, -0.05, dir.y);
  sky = mix(sky, uFog, below);

  gl_FragColor = vec4(sky, 1.0);
}
`;

export interface SkyDomeTwilightUniforms {
  midSkyHex?: number;
  sunGlowHex?: number;
  twilightWeight?: number;
  midBandHeight?: number;
  horizonBloomPow?: number;
  sunGlowStrength?: number;
  sunDiskScale?: number;
  antiSolarStrength?: number;
}

export class SkyDome {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: new THREE.Color(0x4a86d0) },
        uMidSky: { value: new THREE.Color(0xa6524e) },
        uHorizon: { value: new THREE.Color(0xbcd4e8) },
        uFog: { value: new THREE.Color(0xc8d8e4) },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uSunColor: { value: new THREE.Color(0xffe2b0) },
        uSunGlowColor: { value: new THREE.Color(0xffaa48) },
        uMoonDir: { value: new THREE.Vector3(-0.4, -0.7, -0.3) },
        uMoonPhase: { value: 0.5 },
        uNightFactor: { value: 0 },
        uOvercast: { value: 0 },
        uTwilight: { value: 0 },
        uMidHeight: { value: 0.26 },
        uBloomPow: { value: 3.6 },
        uSunGlowStrength: { value: 0.75 },
        uSunDiskScale: { value: 1.0 },
        uAntiSolarStrength: { value: 0.35 },
      },
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(58000, 20, 12), this.mat);
    this.mesh.renderOrder = -12;
  }

  update(
    pal: DayKeyframeConfig,
    cel: CelestialState,
    zenithOverrideHex?: number,
    horizonOverrideHex?: number,
    overcastAmt = 0,
    twilight?: SkyDomeTwilightUniforms,
  ): void {
    const u = this.mat.uniforms;
    u.uZenith.value.setHex(zenithOverrideHex ?? pal.zenith);
    u.uHorizon.value.setHex(horizonOverrideHex ?? pal.horizon);
    u.uFog.value.setHex(horizonOverrideHex ?? pal.horizon);
    u.uMidSky.value.setHex(twilight?.midSkyHex ?? horizonOverrideHex ?? pal.horizon);
    u.uSunColor.value.setHex(pal.lightColor);
    u.uSunGlowColor.value.setHex(twilight?.sunGlowHex ?? pal.lightColor);
    u.uSunDir.value.set(cel.sunDir.x, cel.sunDir.y, cel.sunDir.z);
    u.uMoonDir.value.set(cel.moonDir.x, cel.moonDir.y, cel.moonDir.z);
    u.uMoonPhase.value = cel.moonPhase;
    u.uNightFactor.value = cel.nightFactor;
    u.uOvercast.value = overcastAmt;
    u.uTwilight.value = twilight?.twilightWeight ?? 0;
    u.uMidHeight.value = twilight?.midBandHeight ?? 0.26;
    u.uBloomPow.value = twilight?.horizonBloomPow ?? 3.6;
    u.uSunGlowStrength.value = twilight?.sunGlowStrength ?? 0.75;
    u.uSunDiskScale.value = twilight?.sunDiskScale ?? 1.0;
    u.uAntiSolarStrength.value = twilight?.antiSolarStrength ?? 0.35;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
