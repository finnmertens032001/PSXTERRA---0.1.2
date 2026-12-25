/**
 * Procedural PSX-styled 3D weather effects renderer:
 * - Slanted wind-driven rain streaks (GPU camera-wrapped InstancedMesh, 1 draw call)
 * - Fluttering drifting snowflakes (GPU camera-wrapped Points, 1 draw call)
 * - Smooth overlapping sleet crossfade between rain and snow (no popping!)
 * - Ground/water raindrop splash flecks near the player (1 draw call)
 * - Jagged thunderstorm lightning bolts + distant dry horizon sheet-lightning glow
 * Zero external textures or audio files.
 */

import * as THREE from 'three';
import { clamp, smoothstep } from '../core/math';
import { hash1D } from '../core/noise';
import type { HeightSampler } from '../terrain/heightSampler';
import type { WeatherState } from './weather';

const RAIN_COUNT = 1200;
const RAIN_BOX_XZ = 46;
const RAIN_BOX_Y = 26;

const SNOW_COUNT = 1150;
const SNOW_BOX_XZ = 48;
const SNOW_BOX_Y = 26;

const SPLASH_COUNT = 96;
const SPLASH_RADIUS_M = 20;

const RAIN_VERT = /* glsl */ `
attribute vec3 aSeedPos;
attribute float aSeed;
attribute vec2 aTilt;
uniform vec3 uCamPos;
uniform float uFallAccum;
uniform vec2 uDriftAccum;
uniform vec2 uRainTilt;
uniform float uWindSpeed;
uniform float uDensity;
uniform float uNightFactor;
uniform float uLightning;
varying float vAlpha;
varying float vAlong;

void main() {
  vAlong = uv.y;
  // Deterministic density cull so light rain has fewer streaks and heavy rain fills the air
  if (aSeed > uDensity) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    return;
  }

  // Quantized speed steps (0.8..1.2) match CPU modulus (100 * box) so mod() wrapping is 100% seamless
  float speedStep = 0.8 + floor(aSeed * 4.99) * 0.1;
  float hStep = 0.9 + floor(fract(aSeed * 7.31) * 2.99) * 0.1;

  vec3 boxSize = vec3(${RAIN_BOX_XZ.toFixed(1)}, ${RAIN_BOX_Y.toFixed(1)}, ${RAIN_BOX_XZ.toFixed(1)});
  // Pure downward fall + smooth wind drift (strictly wrap-invariant across box boundaries)
  float dropAngleDriftY = -uFallAccum * speedStep;
  vec3 worldBase = aSeedPos + vec3(
    uDriftAccum.x * hStep,
    dropAngleDriftY,
    uDriftAccum.y * hStep
  );
  vec3 rel = mod(mod(worldBase - uCamPos + boxSize * 0.5, boxSize) + boxSize, boxSize) - boxSize * 0.5;
  vec3 center = uCamPos + rel;

  // Strictly downward falling velocity vector (-Y always dominates!), gently angled per wind + drop variation
  float fallMag = 19.0 + speedStep * 6.0;
  vec3 vel = normalize(vec3(uRainTilt.x + aTilt.x, -fallMag, uRainTilt.y + aTilt.y));
  vec3 toCamVec = uCamPos - center;
  float toCamLen = length(toCamVec);
  vec3 toCam = toCamLen > 0.01 ? toCamVec / toCamLen : vec3(0.0, 0.0, 1.0);
  vec3 rawSide = cross(vel, toCam);
  float rawLen = length(rawSide);
  vec3 side = rawLen > 0.02
    ? rawSide / rawLen
    : normalize(cross(vel, abs(vel.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));

  float streakLen = 0.78 + clamp(uWindSpeed * 0.24, 0.0, 0.56) + aSeed * 0.36;
  float streakW = 0.015 + clamp(uWindSpeed * 0.003, 0.0, 0.009);
  vec3 pos = center + side * (position.x * streakW) + vel * ((uv.y - 0.5) * streakLen);

  float dist = length(rel);
  float distFade = 1.0 - smoothstep(${(RAIN_BOX_XZ * 0.28).toFixed(1)}, ${(RAIN_BOX_XZ * 0.50).toFixed(1)}, dist);
  float nearFade = smoothstep(1.6, 3.6, dist);
  float visBase = mix(0.42, 0.22, uNightFactor) + uLightning * 0.26;
  vAlpha = distFade * nearFade * visBase;

  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}
`;

const RAIN_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
varying float vAlong;

void main() {
  // Subtle downward streak taper (uv.y = 0 is top tail, uv.y = 1 is leading bottom tip)
  float tip = smoothstep(0.0, 0.38, vAlong) * (1.0 - smoothstep(0.80, 1.0, vAlong));
  float a = vAlpha * tip * uOpacity;
  if (a < 0.015) discard;
  gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.72));
}
`;

const SNOW_VERT = /* glsl */ `
attribute float aSeed;
attribute float aSize;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uFallAccum;
uniform vec2 uDriftAccum;
uniform float uDensity;
varying float vAlpha;
varying float vSpin;

void main() {
  if (aSeed > uDensity) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vAlpha = 0.0;
    vSpin = 0.0;
    return;
  }

  float speedStep = 0.8 + floor(aSeed * 4.99) * 0.1;
  float hStep = 0.9 + floor(fract(aSeed * 5.71) * 2.99) * 0.1;
  float flutterPhase = aSeed * 62.83 + uTime * (1.3 + aSeed * 0.9);
  vec3 boxSize = vec3(${SNOW_BOX_XZ.toFixed(1)}, ${SNOW_BOX_Y.toFixed(1)}, ${SNOW_BOX_XZ.toFixed(1)});

  vec3 worldPos = position + vec3(
    uDriftAccum.x * hStep + sin(flutterPhase) * 1.15,
    -uFallAccum * speedStep,
    uDriftAccum.y * hStep + cos(flutterPhase * 0.83) * 1.15
  );
  vec3 rel = mod(mod(worldPos - uCamPos + boxSize * 0.5, boxSize) + boxSize, boxSize) - boxSize * 0.5;
  vec3 center = uCamPos + rel;

  float dist = length(rel);
  float distFade = 1.0 - smoothstep(${(SNOW_BOX_XZ * 0.30).toFixed(1)}, ${(SNOW_BOX_XZ * 0.50).toFixed(1)}, dist);
  float nearFade = smoothstep(0.6, 2.0, dist);
  vAlpha = distFade * nearFade * (0.62 + aSeed * 0.30);
  vSpin = aSeed * 6.28;

  vec4 mv = modelViewMatrix * vec4(center, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * (42.0 / max(4.0, -mv.z)), 1.4, 5.2);
}
`;

const SNOW_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;

void main() {
  // Crisp PSX square-rounded snowflake dot
  vec2 d = abs(gl_PointCoord - 0.5) * 2.0;
  float mask = 1.0 - smoothstep(0.55, 0.98, max(d.x, d.y) * 0.72 + length(d) * 0.28);
  float a = mask * vAlpha * uOpacity;
  if (a < 0.04) discard;
  gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.88));
}
`;

const SPLASH_VERT = /* glsl */ `
attribute float aLife;
uniform float uOpacity;
varying float vAlpha;
void main() {
  vAlpha = (1.0 - aLife) * uOpacity;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp((1.5 + aLife * 2.6) * (28.0 / max(4.0, -mv.z)), 1.2, 4.5);
}
`;

const SPLASH_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec2 d = abs(gl_PointCoord - 0.5) * 2.0;
  float r = length(d);
  // Crisp tiny PSX ring fleck
  float ring = smoothstep(0.35, 0.65, r) * (1.0 - smoothstep(0.75, 1.0, r));
  float dotMid = 1.0 - smoothstep(0.0, 0.55, r);
  float m = max(ring * 0.9, dotMid * 0.5);
  float a = m * vAlpha;
  if (a < 0.04) discard;
  gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.65));
}
`;

const SHEET_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SHEET_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
uniform float uIntensity;
varying vec2 vUv;
void main() {
  vec2 d = (vUv - vec2(0.5, 0.25)) * vec2(2.0, 1.5);
  float glow = exp(-dot(d, d) * 3.1) * (1.0 - smoothstep(0.65, 1.0, vUv.y));
  float a = glow * uIntensity;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.85));
}
`;

interface SplashSlot {
  x: number;
  y: number;
  z: number;
  life: number;
  speed: number;
}

const _dummyColor = new THREE.Color();

export class WeatherFxSystem {
  private readonly group = new THREE.Group();
  private readonly rainMesh: THREE.Mesh;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly snowPoints: THREE.Points;
  private readonly snowMat: THREE.ShaderMaterial;
  private readonly splashPoints: THREE.Points;
  private readonly splashMat: THREE.ShaderMaterial;
  private readonly splashPosAttr: THREE.BufferAttribute;
  private readonly splashLifeAttr: THREE.BufferAttribute;
  private readonly splashSlots: SplashSlot[] = [];
  private readonly boltGroup = new THREE.Group();
  private readonly boltLine: THREE.LineSegments;
  private readonly boltMat: THREE.LineBasicMaterial;
  private readonly boltPosAttr: THREE.BufferAttribute;
  private readonly sheetMesh: THREE.Mesh;
  private readonly sheetMat: THREE.ShaderMaterial;
  private readonly sampler: HeightSampler;
  private lastBoltSeed = -1;
  private splashCursor = 0;
  private rainFallAccum = 0;
  private rainDriftX = 0;
  private rainDriftZ = 0;
  private snowFallAccum = 0;
  private snowDriftX = 0;
  private snowDriftZ = 0;

  constructor(scene: THREE.Scene, sampler: HeightSampler) {
    this.sampler = sampler;
    this.group.name = 'weather-fx';

    // 1. Slanted wind-driven rain streaks (single instanced ribbon draw call)
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const rainGeo = new THREE.InstancedBufferGeometry();
    rainGeo.index = baseQuad.index;
    rainGeo.attributes.position = baseQuad.attributes.position;
    rainGeo.attributes.uv = baseQuad.attributes.uv;
    rainGeo.instanceCount = RAIN_COUNT;
    const rainSeeds = new Float32Array(RAIN_COUNT);
    const rainPos = new Float32Array(RAIN_COUNT * 3);
    const rainTilt = new Float32Array(RAIN_COUNT * 2);
    for (let i = 0; i < RAIN_COUNT; i++) {
      rainSeeds[i] = hash1D(i, 3109);
      rainPos[i * 3] = (hash1D(i, 3121) - 0.5) * RAIN_BOX_XZ;
      rainPos[i * 3 + 1] = (hash1D(i, 3137) - 0.5) * RAIN_BOX_Y;
      rainPos[i * 3 + 2] = (hash1D(i, 3163) - 0.5) * RAIN_BOX_XZ;
      rainTilt[i * 2] = (hash1D(i, 3181) - 0.5) * 4.4;
      rainTilt[i * 2 + 1] = (hash1D(i, 3191) - 0.5) * 4.4;
    }
    baseQuad.dispose();
    rainGeo.setAttribute('aSeedPos', new THREE.InstancedBufferAttribute(rainPos, 3));
    rainGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(rainSeeds, 1));
    rainGeo.setAttribute('aTilt', new THREE.InstancedBufferAttribute(rainTilt, 2));

    this.rainMat = new THREE.ShaderMaterial({
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uFallAccum: { value: 0 },
        uDriftAccum: { value: new THREE.Vector2(0, 0) },
        uRainTilt: { value: new THREE.Vector2(2.2, 1.3) },
        uWindSpeed: { value: 1.0 },
        uDensity: { value: 1.0 },
        uOpacity: { value: 0 },
        uColor: { value: new THREE.Color(0xbad0e4) },
        uNightFactor: { value: 0 },
        uLightning: { value: 0 },
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.rainMesh = new THREE.Mesh(rainGeo, this.rainMat);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 6;
    this.rainMesh.visible = false;

    // 2. Fluttering snowflakes (single GPU Points draw call)
    const snowGeo = new THREE.BufferGeometry();
    const snowPos = new Float32Array(SNOW_COUNT * 3);
    const snowSeeds = new Float32Array(SNOW_COUNT);
    const snowSizes = new Float32Array(SNOW_COUNT);
    for (let i = 0; i < SNOW_COUNT; i++) {
      snowPos[i * 3] = (hash1D(i, 4211) - 0.5) * SNOW_BOX_XZ;
      snowPos[i * 3 + 1] = (hash1D(i, 4217) - 0.5) * SNOW_BOX_Y;
      snowPos[i * 3 + 2] = (hash1D(i, 4229) - 0.5) * SNOW_BOX_XZ;
      snowSeeds[i] = hash1D(i, 4241);
      snowSizes[i] = 1.6 + hash1D(i, 4253) * 2.2;
    }
    snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
    snowGeo.setAttribute('aSeed', new THREE.BufferAttribute(snowSeeds, 1));
    snowGeo.setAttribute('aSize', new THREE.BufferAttribute(snowSizes, 1));

    this.snowMat = new THREE.ShaderMaterial({
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uFallAccum: { value: 0 },
        uDriftAccum: { value: new THREE.Vector2(0, 0) },
        uDensity: { value: 1.0 },
        uOpacity: { value: 0 },
        uColor: { value: new THREE.Color(0xcad4de) },
      },
      vertexShader: SNOW_VERT,
      fragmentShader: SNOW_FRAG,
      transparent: true,
      depthWrite: false,
    });
    this.snowPoints = new THREE.Points(snowGeo, this.snowMat);
    this.snowPoints.frustumCulled = false;
    this.snowPoints.renderOrder = 6;
    this.snowPoints.visible = false;

    // 3. Near-camera raindrop splash flecks on terrain/water
    const splashGeo = new THREE.BufferGeometry();
    const sPos = new Float32Array(SPLASH_COUNT * 3);
    const sLife = new Float32Array(SPLASH_COUNT);
    for (let i = 0; i < SPLASH_COUNT; i++) {
      this.splashSlots.push({ x: 0, y: -9999, z: 0, life: 1, speed: 3.0 + hash1D(i, 5113) * 2.2 });
      sLife[i] = 1;
    }
    this.splashPosAttr = new THREE.BufferAttribute(sPos, 3);
    this.splashLifeAttr = new THREE.BufferAttribute(sLife, 1);
    splashGeo.setAttribute('position', this.splashPosAttr);
    splashGeo.setAttribute('aLife', this.splashLifeAttr);
    this.splashMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0 },
        uColor: { value: new THREE.Color(0xc6d8e6) },
      },
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      transparent: true,
      depthWrite: false,
    });
    this.splashPoints = new THREE.Points(splashGeo, this.splashMat);
    this.splashPoints.frustumCulled = false;
    this.splashPoints.renderOrder = 5;
    this.splashPoints.visible = false;

    // 4. Close thunderstorm jagged branching bolt (24 segments = 48 verts)
    const maxBoltVerts = 48;
    const boltBuf = new Float32Array(maxBoltVerts * 3);
    this.boltPosAttr = new THREE.BufferAttribute(boltBuf, 3);
    const boltGeo = new THREE.BufferGeometry();
    boltGeo.setAttribute('position', this.boltPosAttr);
    this.boltMat = new THREE.LineBasicMaterial({
      color: 0xeef5ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.boltLine = new THREE.LineSegments(boltGeo, this.boltMat);
    this.boltLine.frustumCulled = false;
    this.boltLine.renderOrder = 7;
    this.boltLine.visible = false;

    // 5. Distant dry sheet-lightning horizon glow arc
    this.sheetMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x9fb8e8) },
        uIntensity: { value: 0 },
      },
      vertexShader: SHEET_VERT,
      fragmentShader: SHEET_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.sheetMesh = new THREE.Mesh(new THREE.PlaneGeometry(1800, 950), this.sheetMat);
    this.sheetMesh.renderOrder = 2;
    this.sheetMesh.visible = false;

    this.boltGroup.add(this.boltLine, this.sheetMesh);
    this.group.add(this.rainMesh, this.snowPoints, this.splashPoints, this.boltGroup);
    scene.add(this.group);
  }

  private rebuildBolt(camPos: THREE.Vector3, weather: WeatherState): void {
    const arr = this.boltPosAttr.array as Float32Array;
    arr.fill(0);
    const seed = weather.lightningBoltSeed;
    const dist = 420 + hash1D(seed, 11) * 520;
    const bx = camPos.x + weather.lightningDirX * dist;
    const bz = camPos.z + weather.lightningDirZ * dist;
    const topY = camPos.y + 520 + hash1D(seed, 17) * 240;
    const botY = (this.sampler.heightAt(bx, bz) ?? camPos.y - 30) - 20;

    const mainSegs = 12;
    let px = bx;
    let py = topY;
    let pz = bz;
    let outIdx = 0;

    const pushSeg = (ax: number, ay: number, az: number, ex: number, ey: number, ez: number) => {
      if (outIdx + 6 > arr.length) return;
      arr[outIdx++] = ax;
      arr[outIdx++] = ay;
      arr[outIdx++] = az;
      arr[outIdx++] = ex;
      arr[outIdx++] = ey;
      arr[outIdx++] = ez;
    };

    for (let i = 1; i <= mainSegs; i++) {
      const t = i / mainSegs;
      const ny = topY + (botY - topY) * t;
      const jScale = (1 - t * 0.55) * 48;
      const nx = bx + (hash1D(seed + i * 19, 23) - 0.5) * 2 * jScale;
      const nz = bz + (hash1D(seed + i * 31, 29) - 0.5) * 2 * jScale;
      pushSeg(px, py, pz, nx, ny, nz);

      // Occasional branching fork
      if (i > 2 && i < mainSegs - 2 && hash1D(seed + i * 43, 37) > 0.62) {
        let fx = nx;
        let fy = ny;
        let fz = nz;
        const dirSign = hash1D(seed + i * 53, 41) > 0.5 ? 1 : -1;
        for (let b = 0; b < 3; b++) {
          const ex = fx + dirSign * (18 + hash1D(seed + b * 7 + i, 47) * 28);
          const ey = fy - (34 + hash1D(seed + b * 11 + i, 59) * 32);
          const ez = fz + (hash1D(seed + b * 13 + i, 61) - 0.5) * 30;
          pushSeg(fx, fy, fz, ex, ey, ez);
          fx = ex;
          fy = ey;
          fz = ez;
        }
      }

      px = nx;
      py = ny;
      pz = nz;
    }

    this.boltPosAttr.needsUpdate = true;
    this.boltLine.geometry.setDrawRange(0, outIdx / 3);
  }

  update(
    dt: number,
    elapsed: number,
    camPos: THREE.Vector3,
    weather: WeatherState,
    nightFactor: number,
    underwater: boolean,
    getWaterSurfaceY?: (wx: number, wz: number) => number | null,
  ): void {
    if (underwater) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    const precip = clamp(weather.precipAmount, 0, 1);
    const snowF = clamp(weather.localSnowFactor, 0, 1);

    // Smooth overlapping sleet crossfade: rain stays visible until snowF ~ 0.85,
    // snow starts fading in gently around snowF ~ 0.12 so they nicely blend together!
    const rainMix = precip * (1 - smoothstep(0.18, 0.86, snowF));
    const snowMix = precip * smoothstep(0.10, 0.78, snowF);

    const stepDt = dt > 0 && dt < 0.25 ? dt : 0;

    // Rain streaks (strictly monotonic dt-integrated downward motion + wind tilt)
    if (rainMix > 0.01) {
      const fallSpeed = 20.5 + clamp(weather.windSpeed * 2.2, 0, 5.5);
      const tiltMag = clamp(weather.windSpeed * 2.6, 0.4, 6.2);
      const driftX = weather.windDirX * tiltMag;
      const driftZ = weather.windDirZ * tiltMag;
      // Wrap at exact multiple of 10 * box so speedStep (0.8..1.2) and hStep (0.9..1.1) stay 100% seamless
      const wrapY = RAIN_BOX_Y * 100;
      const wrapXZ = RAIN_BOX_XZ * 100;
      this.rainFallAccum = (this.rainFallAccum + fallSpeed * stepDt) % wrapY;
      this.rainDriftX = ((this.rainDriftX + driftX * stepDt) % wrapXZ + wrapXZ) % wrapXZ;
      this.rainDriftZ = ((this.rainDriftZ + driftZ * stepDt) % wrapXZ + wrapXZ) % wrapXZ;

      this.rainMesh.visible = true;
      this.rainMat.uniforms.uCamPos.value.copy(camPos);
      this.rainMat.uniforms.uFallAccum.value = this.rainFallAccum;
      this.rainMat.uniforms.uDriftAccum.value.set(this.rainDriftX, this.rainDriftZ);
      this.rainMat.uniforms.uRainTilt.value.set(driftX, driftZ);
      this.rainMat.uniforms.uWindSpeed.value = weather.windSpeed;
      this.rainMat.uniforms.uDensity.value = clamp(0.14 + rainMix * 0.86, 0, 1);
      this.rainMat.uniforms.uOpacity.value = clamp(rainMix * 1.15, 0, 1);
      this.rainMat.uniforms.uNightFactor.value = nightFactor;
      this.rainMat.uniforms.uLightning.value = weather.lightningFlash;
      _dummyColor.setHex(0xb4cadf).lerp(new THREE.Color(0x3a4a5e), nightFactor * 0.65);
      if (weather.lightningFlash > 0.02) {
        _dummyColor.lerp(new THREE.Color(0xdcebff), weather.lightningFlash * 0.7);
      }
      this.rainMat.uniforms.uColor.value.copy(_dummyColor);
    } else {
      this.rainMesh.visible = false;
    }

    // Snow flakes (strictly monotonic dt-integrated downward drift + gentle flutter)
    if (snowMix > 0.01) {
      const snowFall = 1.65 + clamp(weather.windSpeed - 0.7, 0, 2.0) * 0.75;
      const snowPush = 1.35 * weather.windSpeed;
      const wrapY = SNOW_BOX_Y * 100;
      const wrapXZ = SNOW_BOX_XZ * 100;
      this.snowFallAccum = (this.snowFallAccum + snowFall * stepDt) % wrapY;
      this.snowDriftX = ((this.snowDriftX + weather.windDirX * snowPush * stepDt) % wrapXZ + wrapXZ) % wrapXZ;
      this.snowDriftZ = ((this.snowDriftZ + weather.windDirZ * snowPush * stepDt) % wrapXZ + wrapXZ) % wrapXZ;

      this.snowPoints.visible = true;
      this.snowMat.uniforms.uCamPos.value.copy(camPos);
      this.snowMat.uniforms.uTime.value = elapsed;
      this.snowMat.uniforms.uFallAccum.value = this.snowFallAccum;
      this.snowMat.uniforms.uDriftAccum.value.set(this.snowDriftX, this.snowDriftZ);
      this.snowMat.uniforms.uDensity.value = clamp(0.15 + snowMix * 0.85, 0, 1);
      this.snowMat.uniforms.uOpacity.value = clamp(snowMix * 1.05, 0, 1);
      // Strictly cool off-white snow tint, dimmed cleanly at night
      _dummyColor.setHex(0xcbd5df).lerp(new THREE.Color(0x283344), nightFactor * 0.72);
      if (weather.lightningFlash > 0.02) {
        _dummyColor.lerp(new THREE.Color(0xdce8f8), weather.lightningFlash * 0.5);
      }
      this.snowMat.uniforms.uColor.value.copy(_dummyColor);
    } else {
      this.snowPoints.visible = false;
    }

    // Ground/water raindrop splash flecks
    if (rainMix > 0.08 && dt > 0) {
      this.splashPoints.visible = true;
      const spawnPerFrame = Math.min(18, Math.max(1, Math.round(rainMix * 10)));
      const sPos = this.splashPosAttr.array as Float32Array;
      const sLife = this.splashLifeAttr.array as Float32Array;

      for (let k = 0; k < spawnPerFrame; k++) {
        const idx = this.splashCursor;
        this.splashCursor = (this.splashCursor + 1) % SPLASH_COUNT;
        const slot = this.splashSlots[idx];
        const ang = Math.random() * Math.PI * 2;
        const rad = 2.0 + Math.random() * SPLASH_RADIUS_M;
        const sx = camPos.x + Math.cos(ang) * rad;
        const sz = camPos.z + Math.sin(ang) * rad;
        const waterY = getWaterSurfaceY ? getWaterSurfaceY(sx, sz) : null;
        const groundY = this.sampler.heightAt(sx, sz);
        const surfY = waterY !== null ? waterY : groundY;
        if (surfY !== null && Math.abs(surfY - camPos.y) < 16) {
          slot.x = sx;
          slot.y = surfY + 0.08;
          slot.z = sz;
          slot.life = 0;
        } else {
          slot.life = 1;
        }
      }

      for (let i = 0; i < SPLASH_COUNT; i++) {
        const slot = this.splashSlots[i];
        slot.life = Math.min(1, slot.life + slot.speed * dt);
        sPos[i * 3] = slot.x;
        sPos[i * 3 + 1] = slot.y;
        sPos[i * 3 + 2] = slot.z;
        sLife[i] = slot.life;
      }
      this.splashPosAttr.needsUpdate = true;
      this.splashLifeAttr.needsUpdate = true;
      this.splashMat.uniforms.uOpacity.value = clamp(rainMix * 0.72 * (1 - nightFactor * 0.45), 0, 0.8);
    } else if (rainMix <= 0.08) {
      this.splashPoints.visible = false;
    }

    // Lightning bolt & distant horizon sheet glow
    const flash = weather.lightningFlash;
    if (flash > 0.01) {
      if (weather.lightningIsDistant) {
        this.boltLine.visible = false;
        this.sheetMesh.visible = true;
        const dist = 2600;
        this.sheetMesh.position.set(
          camPos.x + weather.lightningDirX * dist,
          camPos.y + 320 + weather.lightningElevation * 700,
          camPos.z + weather.lightningDirZ * dist,
        );
        this.sheetMesh.lookAt(camPos.x, this.sheetMesh.position.y, camPos.z);
        this.sheetMat.uniforms.uIntensity.value = flash * 0.72;
        _dummyColor.setHex(0x8aa8dc).lerp(new THREE.Color(0xc8dcff), flash);
        this.sheetMat.uniforms.uColor.value.copy(_dummyColor);
      } else {
        if (weather.lightningBoltSeed !== this.lastBoltSeed) {
          this.lastBoltSeed = weather.lightningBoltSeed;
          this.rebuildBolt(camPos, weather);
        }
        this.boltLine.visible = weather.lightningBoltAge < 0.28;
        this.boltMat.opacity = clamp(flash * 1.15, 0, 1);

        // Soft ambient glow behind the close strike bolt too
        this.sheetMesh.visible = true;
        const dist = 900;
        this.sheetMesh.position.set(
          camPos.x + weather.lightningDirX * dist,
          camPos.y + 340,
          camPos.z + weather.lightningDirZ * dist,
        );
        this.sheetMesh.lookAt(camPos.x, this.sheetMesh.position.y, camPos.z);
        this.sheetMat.uniforms.uIntensity.value = flash * 0.55;
        this.sheetMat.uniforms.uColor.value.setHex(0xd4e6ff);
      }
    } else {
      this.boltLine.visible = false;
      this.sheetMesh.visible = false;
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.rainMesh.geometry.dispose();
    this.rainMat.dispose();
    this.snowPoints.geometry.dispose();
    this.snowMat.dispose();
    this.splashPoints.geometry.dispose();
    this.splashMat.dispose();
    this.boltLine.geometry.dispose();
    this.boltMat.dispose();
    this.sheetMesh.geometry.dispose();
    this.sheetMat.dispose();
  }
}
