/**
 * World-anchored 3D PS1 cloud system:
 * - Stage 1: world-anchored drift, altitude bands 0.2–10 km above local ground (36 km domain).
 * - Stage 2: stratus, stratocumulus bars, fair-weather cumulus, towering cauliflower
 *   cumulus, altocumulus mackerel ripples, 3D & sheet cirrus streaks, cumulonimbus
 *   anvil stacks with 16-tile puff atlas & 4-tile impostor silhouettes.
 * - Stage 3: quantized PS1 lit/shaded/base/underlit bands reacting dramatically to
 *   each sunrise & sunset archetype (fiery under-lighting, dark twilight tops,
 *   high-altitude crimson/gold glow, backlit rims, radial sun-ray shafts).
 * - Stage 4: close-range Bayer near-fade, rolling sea-of-clouds deck, 4.2 km
 *   mackerel altocumulus layer, and dual 6.8/8.8 km multi-channel cirrus layers.
 */

import * as THREE from 'three';
import type { DayKeyframeConfig } from '../../config';
import { clamp, lerp, smoothstep } from '../../core/math';
import { hash1D } from '../../core/noise';
import type { CelestialState } from '../celestial';
import type { WeatherState } from '../weather';
import {
  computeCloudLighting,
  lerpCloudLighting,
  type CloudLightingPalette,
} from './cloudLighting';
import {
  buildWorldCloudLayout,
  CLOUD_DOMAIN_M,
  CLOUD_HALF_DOMAIN_M,
  CLOUD_LOD_IMPOSTOR_START_M,
  CLOUD_LOD_NEAR_END_M,
  CLOUD_QUALITY_PRESETS,
  evaluateCloudImmersion,
  evaluateCloudLifeState,
  evaluateCloudWorldPos,
  resolveCloudQualityConfig,
  resolveCloudRegime,
  type CloudImmersionState,
  type CloudQualityConfig,
  type CloudQualityOption,
  type CloudRegime,
  type WorldCloudAnchor,
} from './cloudSystem';
import {
  buildCirrusStreakTex,
  buildCloudPuffAtlasTex,
  buildCloudPuffImpostorTex,
  buildCloudWispTex,
  buildStratocumulusDeckTex,
  buildTileableCloudNoiseTex,
} from './cloudTextures';
import type { TwilightAtmosphereState } from './twilightProfiles';

export const CLOUD_SHADOW_WORLD_SCALE = 0.00024;

const BAYER4_GLSL = /* glsl */ `
float bayer2(vec2 p) {
  return 2.0 * p.x + 3.0 * p.y - 4.0 * p.x * p.y;
}
float bayer4(vec2 p) {
  vec2 m = mod(floor(p), 4.0);
  return (4.0 * bayer2(mod(m, 2.0)) + bayer2(floor(m * 0.5))) * 0.0625 - 0.5;
}
`;

const PUFF_VERT = /* glsl */ `
attribute vec3 aAnchorBase;    // unwrapped world anchor (x, baseY + baseElev, z)
attribute vec3 aLocalOffset;   // puff center relative to cloud center (life-scaled)
attribute vec3 aMassExtent;    // cloud half-widths (rx, height, rz) for unified mass lighting
attribute vec3 aPuffMeta;      // x: base radius, y: aspectY, z: base rotation (rad)
attribute vec4 aPuffAnim;      // x: tile index (0..15), y: morph phase, z: lodRank (0..1), w: overlapRank (0..1)
attribute vec2 aCloudMeta;     // x: windFactor, y: lifeScale

uniform vec3 uCamPos;
uniform vec2 uWindOffset;
uniform float uTime;
uniform float uNearEnd;
uniform float uImpostorStart;
uniform float uKeepRatio;
uniform float uDomain;
uniform float uHalfDomain;

varying vec2 vAtlasUv;
varying vec3 vMassNormal;
varying float vMassHeight01;
varying vec3 vWorldPos;
varying float vFadeKeep;
varying float vAltNorm;

void main() {
  vec2 drifted = aAnchorBase.xz + uWindOffset * aCloudMeta.x;
  vec2 wrappedXZ = mod(mod(drifted + uHalfDomain, uDomain) + uDomain, uDomain) - uHalfDomain;
  vec3 anchorWorld = vec3(wrappedXZ.x, aAnchorBase.y, wrappedXZ.y);
  vec3 puffCenter = anchorWorld + aLocalOffset;

  vec3 toCamVec = uCamPos - puffCenter;
  float distSq = dot(toCamVec, toCamVec);
  float distXZ = length(toCamVec.xz);

  float distFrac = clamp(distXZ / max(1.0, uNearEnd), 0.0, 1.0);
  float keepCut = uKeepRatio * mix(1.0, 0.78, distFrac);
  float lodKeep = 1.0 - smoothstep(keepCut, keepCut + 0.16, aPuffAnim.z);
  float impFade = 1.0 - smoothstep(uImpostorStart, uNearEnd, distXZ);

  float lifeVis = clamp(aCloudMeta.y, 0.0, 1.0);
  if (lodKeep * impFade * lifeVis < 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAtlasUv = vec2(0.0);
    vMassNormal = vec3(0.0, 1.0, 0.0);
    vMassHeight01 = 0.5;
    vWorldPos = puffCenter;
    vFadeKeep = 0.0;
    vAltNorm = 0.0;
    return;
  }

  float dist3D = sqrt(max(0.0001, distSq));
  float insideNear = 1.0 - smoothstep(85.0, 280.0, dist3D);
  float overlapKeep = mix(1.0, step(aPuffAnim.w, 0.42), insideNear);
  float closeFade = smoothstep(60.0, 155.0, dist3D);

  float keep = lodKeep * overlapKeep * closeFade * impFade * lifeVis;
  vFadeKeep = keep;

  if (keep < 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAtlasUv = vec2(0.0);
    vMassNormal = vec3(0.0, 1.0, 0.0);
    vMassHeight01 = 0.5;
    vWorldPos = puffCenter;
    vAltNorm = 0.0;
    return;
  }

  float phase = aPuffAnim.y;
  float ang = uTime * 0.16 + phase * 6.2831853;
  float s = sin(ang);
  float c = cos(ang);
  float breathe = 1.0 + s * 0.04;
  puffCenter += vec3(s * 6.0, c * 2.5, (s - c) * 4.0);

  float rot = aPuffMeta.z + c * 0.04;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 localQ = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);
  float lodGrow = 1.0 + distFrac * 0.18;
  float sizeX = aPuffMeta.x * breathe * lodGrow;
  float sizeY = aPuffMeta.x * aPuffMeta.y * breathe * lodGrow;

  vec3 toCam = toCamVec / dist3D;
  vec3 refUp = abs(toCam.y) > 0.94 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(refUp, toCam));
  vec3 up = cross(toCam, right);

  vec3 worldPos = puffCenter + right * (localQ.x * sizeX) + up * (localQ.y * sizeY);
  vWorldPos = worldPos;
  vAltNorm = smoothstep(2000.0, 6200.0, aAnchorBase.y);

  vec3 normPos = vec3(
    aLocalOffset.x / max(1.0, aMassExtent.x),
    (aLocalOffset.y - aMassExtent.y * 0.42) / max(1.0, aMassExtent.y * 0.62),
    aLocalOffset.z / max(1.0, aMassExtent.z)
  );
  float approxY = worldPos.y - anchorWorld.y;
  vMassHeight01 = clamp(approxY / max(1.0, aMassExtent.y), 0.0, 1.0);
  vMassNormal = normalize(normPos + vec3(0.0, (worldPos.y - puffCenter.y) / max(1.0, aMassExtent.y) * 0.55, 0.0));

  // Map quad UV (0..1) into one of the 16 atlas tiles (4x4) with safe inset
  float tileIdx = floor(aPuffAnim.x + 0.5);
  float tx = mod(tileIdx, 4.0);
  float ty = floor(tileIdx * 0.25);
  vec2 tileOrigin = vec2(tx, ty) * 0.25;
  vAtlasUv = tileOrigin + (uv * 0.242 + 0.004);

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const PUFF_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uPuffAtlas;
uniform vec3 uKeyDir;
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uBaseColor;
uniform vec3 uRimColor;
uniform vec3 uUnderlitColor;
uniform vec3 uTopShadowColor;
uniform vec3 uHighLitColor;
uniform vec3 uHighShadowColor;
uniform float uRimStrength;
uniform float uUnderlightStrength;
uniform float uTwilightFactor;
uniform vec3 uFogColor;
uniform vec3 uCamPos;
uniform float uHalfDomain;
uniform float uDistantStormAmt;
uniform vec2 uDistantStormDir;
uniform float uCloudFlash;
uniform float uLightningIsDistant;
uniform float uOvercastAmt;

varying vec2 vAtlasUv;
varying vec3 vMassNormal;
varying float vMassHeight01;
varying vec3 vWorldPos;
varying float vFadeKeep;
varying float vAltNorm;
${BAYER4_GLSL}

void main() {
  if (vFadeKeep < 0.015) discard;

  vec4 tex = texture2D(uPuffAtlas, vAtlasUv);
  if (tex.r < 0.03) discard;

  float b = bayer4(gl_FragCoord.xy);
  float rimDom = max(abs(vWorldPos.x), abs(vWorldPos.z)) / max(1.0, uHalfDomain);
  float domFade = 1.0 - smoothstep(0.84, 0.99, rimDom);
  float density = tex.r * vFadeKeep * domFade;

  if ((density + b * 0.34) < 0.24) discard;

  vec3 n = normalize(vMassNormal);
  vec3 toCamVec = uCamPos - vWorldPos;
  float dist3D = length(toCamVec);
  vec3 vDir = dist3D > 0.001 ? toCamVec / dist3D : vec3(0.0, 1.0, 0.0);
  vec3 kDir = normalize(uKeyDir);

  // Sun-sector directional warmth so clouds toward the rising/setting sun blaze brighter
  float sunSector = max(dot(-vDir, kDir), 0.0);
  float sunAzimuthMix = smoothstep(0.15, 0.92, sunSector) * uTwilightFactor;

  float ndotl = dot(n, kDir) * 0.5 + 0.5;
  float rawShade = clamp(ndotl * 0.52 + vMassHeight01 * 0.48, 0.0, 1.0) * tex.g;
  rawShade *= mix(1.0, 0.72 + vMassHeight01 * 0.28, uOvercastAmt);
  float shade = floor(clamp(rawShade + b * 0.14, 0.0, 1.0) * 4.0 + 0.5) * 0.25;

  vec3 effLit = mix(uLitColor, uHighLitColor, vAltNorm * 0.85);
  vec3 effShadow = mix(uShadowColor, uHighShadowColor, vAltNorm * 0.75);

  vec3 col = mix(uBaseColor, effShadow, smoothstep(0.0, 0.46, shade));
  col = mix(col, effLit, smoothstep(0.42, 0.92, shade));

  // Dramatic twilight reaction: low sun lights cloud bellies/flanks from below while upper backs go moody violet/indigo
  if (uUnderlightStrength > 0.01) {
    float bellyMask = (1.0 - smoothstep(0.10, 0.78, vMassHeight01)) * (0.35 + 0.65 * ndotl);
    float underAmt = bellyMask * uUnderlightStrength * (0.45 + 0.55 * sunSector);
    float underStep = floor(clamp(underAmt + b * 0.12, 0.0, 1.0) * 4.0 + 0.5) * 0.25;
    col = mix(col, uUnderlitColor, underStep * 0.85);

    float darkTopMask = smoothstep(0.45, 0.95, vMassHeight01) * (1.0 - ndotl) * uUnderlightStrength;
    float topStep = floor(clamp(darkTopMask + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, uTopShadowColor, topStep * 0.62 * (1.0 - vAltNorm * 0.7));
  }

  // Forward-scattering backlit silver/gold/scarlet rim
  float bs2 = sunSector * sunSector;
  float crownMask = mix(smoothstep(0.24, 0.92, vMassHeight01), 1.0, uUnderlightStrength * 0.55) * smoothstep(0.14, 0.88, ndotl);
  float rimAmt = clamp(crownMask * (0.08 + bs2 * bs2 * 0.94 + sunAzimuthMix * 0.28) * uRimStrength, 0.0, 0.82);
  rimAmt = floor(clamp(rimAmt + b * 0.10, 0.0, 1.0) * 4.0 + 0.5) * 0.25;
  col = mix(col, uRimColor, rimAmt * 0.72);

  // Distant stormcloud bank
  vec2 toWorldXZ = vWorldPos.xz - uCamPos.xz;
  float distXZ = length(toWorldXZ);
  float dirDot = distXZ > 1.0 ? dot(toWorldXZ / distXZ, uDistantStormDir) : 0.0;
  float bankDir = smoothstep(0.10, 0.78, dirDot);
  float bankDist = smoothstep(3200.0, 13500.0, distXZ);
  float bankMask = bankDir * bankDist * uDistantStormAmt;
  if (bankMask > 0.01) {
    float bStep = floor(clamp(bankMask + b * 0.14, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    vec3 stormBankCol = mix(vec3(0.055, 0.068, 0.105), vec3(0.16, 0.18, 0.24), shade);
    col = mix(col, stormBankCol, bStep * 0.86);
  }

  if (uCloudFlash > 0.01) {
    float belly = 1.0 - smoothstep(0.18, 0.86, vMassHeight01);
    float fMask = uLightningIsDistant > 0.5
      ? bankDir * bankDist * (0.45 + belly * 0.55)
      : (0.35 + belly * 0.65);
    float fAmt = floor(clamp(uCloudFlash * fMask + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, vec3(0.76, 0.84, 1.0), fAmt * (uLightningIsDistant > 0.5 ? 0.58 : 0.48));
  }

  float hFog = smoothstep(6500.0, 21000.0, dist3D);
  col = mix(col, uFogColor, hFog * (0.58 - bankMask * 0.22));

  gl_FragColor = vec4(col, 1.0);
}
`;

const IMPOSTOR_VERT = /* glsl */ `
attribute float aShadeBias;
attribute float aTileIdx;
varying vec3 vWorldPos;
varying vec2 vAtlasUv;
varying float vShadeBias;
varying float vRawY;

void main() {
  vShadeBias = aShadeBias;
  vRawY = uv.y;
  float tx = mod(floor(aTileIdx + 0.5), 2.0);
  float ty = floor(floor(aTileIdx + 0.5) * 0.5);
  vAtlasUv = vec2(tx, ty) * 0.5 + (uv * 0.49 + 0.005);
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const IMPOSTOR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uImpostorTex;
uniform vec3 uKeyDir;
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uBaseColor;
uniform vec3 uRimColor;
uniform vec3 uUnderlitColor;
uniform vec3 uTopShadowColor;
uniform float uRimStrength;
uniform float uUnderlightStrength;
uniform float uTwilightFactor;
uniform vec3 uFogColor;
uniform vec3 uCamPos;
uniform float uImpostorStart;
uniform float uNearEnd;
uniform float uImpostorEnd;
uniform float uHalfDomain;
uniform float uDistantStormAmt;
uniform vec2 uDistantStormDir;
uniform float uCloudFlash;
uniform float uLightningIsDistant;
uniform float uOvercastAmt;
varying vec3 vWorldPos;
varying vec2 vAtlasUv;
varying float vShadeBias;
varying float vRawY;
${BAYER4_GLSL}

void main() {
  float b = bayer4(gl_FragCoord.xy);
  vec3 toCam = uCamPos - vWorldPos;
  float dist3D = length(toCam);
  float distXZ = length(toCam.xz);
  float inFade = smoothstep(uImpostorStart, uNearEnd, distXZ);
  float outFade = 1.0 - smoothstep(uImpostorEnd * 0.75, uImpostorEnd, distXZ);
  float rimDom = max(abs(vWorldPos.x), abs(vWorldPos.z)) / max(1.0, uHalfDomain);
  float edgeFade = 1.0 - smoothstep(0.84, 0.99, rimDom);
  float vis = inFade * outFade * edgeFade;
  if (vis < 0.02 || (b + 0.5) > vis) discard;

  vec4 tex = texture2D(uImpostorTex, vAtlasUv);
  if (tex.a < 0.5) discard;

  float rawImp = tex.r + vShadeBias + b * 0.12;
  rawImp *= mix(1.0, 0.78, uOvercastAmt);
  float shade = clamp(rawImp, 0.0, 1.0);
  shade = floor(shade * 3.0 + 0.5) / 3.0;
  vec3 col = mix(uBaseColor, uShadowColor, smoothstep(0.0, 0.45, shade));
  col = mix(col, uLitColor, smoothstep(0.42, 0.92, shade));

  vec3 vDir = dist3D > 0.001 ? toCam / dist3D : vec3(0.0, 1.0, 0.0);
  vec3 kDir = normalize(uKeyDir);
  float fwdScatter = max(dot(-vDir, kDir), 0.0);

  if (uUnderlightStrength > 0.01) {
    float belly = 1.0 - smoothstep(0.15, 0.75, vRawY);
    float underAmt = belly * uUnderlightStrength * (0.4 + 0.6 * fwdScatter);
    float underStep = floor(clamp(underAmt + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, uUnderlitColor, underStep * 0.80);

    float topMask = smoothstep(0.55, 0.96, vRawY) * (1.0 - fwdScatter * 0.65) * uUnderlightStrength;
    col = mix(col, uTopShadowColor, clamp(topMask * 0.58, 0.0, 0.58));
  }

  float rim = tex.g * uRimStrength * (0.08 + pow(fwdScatter, 4.0) * 0.96 + fwdScatter * uTwilightFactor * 0.30);
  col = mix(col, uRimColor, clamp(rim * 0.75, 0.0, 0.75));

  vec2 toWorldXZ = vWorldPos.xz - uCamPos.xz;
  float dirDot = distXZ > 1.0 ? dot(toWorldXZ / distXZ, uDistantStormDir) : 0.0;
  float bankDir = smoothstep(0.08, 0.76, dirDot);
  float bankDist = smoothstep(3200.0, 13500.0, distXZ);
  float bankMask = bankDir * bankDist * uDistantStormAmt;
  if (bankMask > 0.01) {
    float bStep = floor(clamp(bankMask + b * 0.14, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    vec3 stormBankCol = mix(vec3(0.050, 0.062, 0.098), vec3(0.15, 0.17, 0.23), shade);
    col = mix(col, stormBankCol, bStep * 0.88);
  }

  if (uCloudFlash > 0.01) {
    float fMask = uLightningIsDistant > 0.5 ? bankDir * bankDist : 0.75;
    float fAmt = floor(clamp(uCloudFlash * fMask + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, vec3(0.76, 0.84, 1.0), fAmt * (uLightningIsDistant > 0.5 ? 0.62 : 0.45));
  }

  float hFog = smoothstep(8500.0, 25000.0, dist3D);
  col = mix(col, uFogColor, hFog * (0.64 - bankMask * 0.24));

  gl_FragColor = vec4(col, 1.0);
}
`;

const CIRRUS_VERT = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const CIRRUS_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uCirrusTex;
uniform vec2 uWindOffset;
uniform float uScale;
uniform float uCoverage;
uniform vec3 uChannelWeights; // x: sweeping mare's-tails, y: mackerel ripples, z: lenticular bands
uniform vec3 uKeyDir;
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uTwilightFactor;
uniform vec3 uFogColor;
uniform vec3 uCamPos;
uniform float uOpacity;
varying vec3 vWorldPos;
${BAYER4_GLSL}

void main() {
  if (uOpacity < 0.01) discard;
  float b = bayer4(gl_FragCoord.xy);
  vec2 uv = vWorldPos.xz * uScale + uWindOffset;
  vec3 ch = texture2D(uCirrusTex, uv).rgb;
  vec3 ch2 = texture2D(uCirrusTex, uv * 0.57 + vec2(0.23, 0.41)).rgb;

  float wSum = max(0.001, uChannelWeights.x + uChannelWeights.y + uChannelWeights.z);
  vec3 w = uChannelWeights / wSum;
  float dPrimary = dot(ch, w);
  float dMacro = dot(ch2, w);
  float d = mix(dPrimary, dPrimary * 0.68 + dMacro * 0.42, 0.45);

  float thresh = mix(0.68, 0.28, clamp(uCoverage, 0.0, 1.0));
  float alpha = smoothstep(thresh, thresh + 0.22, d);
  if (alpha < 0.04) discard;
  float dAlpha = alpha * uOpacity;
  if (dAlpha + b * 0.14 < 0.12) discard;

  vec3 toCam = uCamPos - vWorldPos;
  float distXZ = length(toCam.xz);
  float rimFade = 1.0 - smoothstep(16000.0, 29500.0, distXZ);
  if (rimFade < 0.02) discard;

  vec3 vDir = normalize(vWorldPos - uCamPos);
  vec3 kDir = normalize(uKeyDir);
  float sunSector = max(dot(vDir, kDir), 0.0);

  // Thin wispy edges glow brightest while thick cores show twilight gradient
  float ridgeLit = clamp(d * 0.80 + (1.0 - alpha) * 0.35 * uTwilightFactor + sunSector * 0.25 * uTwilightFactor, 0.0, 1.0);
  float shade = floor(clamp(ridgeLit + b * 0.12, 0.0, 1.0) * 4.0 + 0.5) * 0.25;
  vec3 col = mix(uShadowColor, uLitColor, shade);

  float sheen = (pow(sunSector, 4.5) * 0.85 + sunSector * 0.22 * uTwilightFactor) * uRimStrength;
  col = mix(col, uRimColor, clamp(sheen * 0.72, 0.0, 0.78));

  col = mix(uFogColor, col, clamp(rimFade * 1.35, 0.0, 1.0));
  float outA = mix(dAlpha, 1.0, smoothstep(0.28, 0.52, dAlpha));
  gl_FragColor = vec4(col, outA * rimFade);
}
`;

const DECK_VERT = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const DECK_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uDeckTex;
uniform vec2 uWindOffset;
uniform float uScale;
uniform float uCoverage;
uniform float uOpacity;
uniform float uIsAbove;
uniform float uBarMix; // 0 = rolling mounds, 1 = parallel twilight stratocumulus bars
uniform vec3 uKeyDir;
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uBaseColor;
uniform vec3 uRimColor;
uniform vec3 uUnderlitColor;
uniform float uRimStrength;
uniform float uUnderlightStrength;
uniform float uTwilightFactor;
uniform vec3 uFogColor;
uniform vec3 uCamPos;
uniform float uDistantStormAmt;
uniform vec2 uDistantStormDir;
uniform float uCloudFlash;
uniform float uLightningIsDistant;
uniform float uOvercastAmt;
varying vec3 vWorldPos;
${BAYER4_GLSL}

void main() {
  if (uOpacity < 0.01 && uDistantStormAmt < 0.01) discard;
  float b = bayer4(gl_FragCoord.xy);
  vec2 uv = vWorldPos.xz * uScale + uWindOffset;
  vec3 t1 = texture2D(uDeckTex, uv).rgb;
  vec3 t2 = texture2D(uDeckTex, uv * 0.43 + vec2(0.31, 0.17)).rgb;
  vec3 t3 = texture2D(uDeckTex, uv * 1.65 - vec2(0.19, 0.41)).rgb;

  float barW = clamp(uBarMix * (1.0 - uOvercastAmt * 0.75), 0.0, 1.0);
  float c1 = mix(t1.r, t1.g, barW);
  float c2 = mix(t2.r, t2.g, barW);
  float c3 = mix(t3.r, t3.b, uOvercastAmt);
  float dBase = c1 * 0.50 + c2 * 0.28 + c3 * 0.22;
  float d = mix(dBase, 0.44 + dBase * 0.56, uOvercastAmt);

  vec2 toWorldXZ = vWorldPos.xz - uCamPos.xz;
  float distXZ = length(toWorldXZ);
  float dirDot = distXZ > 1.0 ? dot(toWorldXZ / distXZ, uDistantStormDir) : 0.0;
  float bankDir = smoothstep(0.12, 0.74, dirDot);
  float bankDist = smoothstep(4200.0, 13800.0, distXZ);
  float bankMask = bankDir * bankDist * uDistantStormAmt;

  float effCov = clamp(max(uCoverage, bankMask * 0.96), 0.0, 1.0);
  float thresh = mix(mix(0.68, 0.14, effCov), 0.01, uOvercastAmt * 0.94);
  float mask = smoothstep(thresh, thresh + mix(0.24, 0.14, uOvercastAmt), d);
  float horizonFade = 1.0 - smoothstep(mix(14500.0, 19500.0, uOvercastAmt), 29500.0, distXZ);
  float altGap = abs(uCamPos.y - vWorldPos.y);
  float nearAltFade = smoothstep(45.0, 280.0, altGap);
  float effOp = max(uOpacity, bankMask * 0.94);
  float alpha = mask * effOp * horizonFade * nearAltFade;
  float solidOvercast = smoothstep(0.76, 0.92, alpha);
  if (solidOvercast < 0.5 && (alpha < 0.04 || (b + 0.5) > alpha * 1.18)) discard;

  vec2 sunStep = normalize(uKeyDir.xz + vec2(0.001)) * 0.012;
  vec3 tSun = texture2D(uDeckTex, uv + sunStep).rgb;
  float dSun = mix(tSun.r, tSun.g, barW);
  float slopeLit = clamp((c1 - dSun) * 2.8 + 0.5, 0.0, 1.0);
  float belowBillow = clamp(c2 * 0.45 + c1 * 0.35 + slopeLit * 0.20, 0.0, 1.0);
  float shade = mix(belowBillow, slopeLit * 0.55 + dBase * 0.45, uIsAbove);
  shade = floor(clamp(shade + b * 0.13, 0.0, 1.0) * 5.0 + 0.5) / 5.0;

  vec3 deepBelly = uBaseColor * mix(1.0, 0.72, uOvercastAmt);
  vec3 belowCol = mix(deepBelly, uShadowColor, smoothstep(0.08, 0.92, shade) * mix(0.85, 0.96, uOvercastAmt));
  vec3 aboveCol = mix(uShadowColor, uLitColor, smoothstep(0.18, 0.88, shade));
  vec3 col = mix(belowCol, aboveCol, uIsAbove);

  vec3 vDir = normalize(vWorldPos - uCamPos);
  vec3 kDir = normalize(uKeyDir);
  float sunSector = max(dot(vDir, kDir), 0.0);

  // Dramatic twilight reaction on deck undersides & gaps: dark cloud ridges with fiery orange/rose edges & troughs facing sun!
  if (uUnderlightStrength > 0.01 && uIsAbove < 0.5) {
    float slitEdge = (1.0 - smoothstep(0.45, 0.95, mask)) * 0.55 + slopeLit * 0.45;
    float bellyGlow = slitEdge * uUnderlightStrength * (0.25 + 0.75 * pow(sunSector, 1.5)) * (1.0 - uOvercastAmt * 0.72);
    float gStep = floor(clamp(bellyGlow + b * 0.12, 0.0, 1.0) * 4.0 + 0.5) * 0.25;
    col = mix(col, uUnderlitColor, gStep * 0.88);
  }

  if (bankMask > 0.01) {
    float bStep = floor(clamp(bankMask + b * 0.14, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    vec3 bankCol = mix(vec3(0.045, 0.056, 0.090), vec3(0.14, 0.16, 0.22), shade);
    col = mix(col, bankCol, bStep * 0.90);
  }

  float sheen = (pow(sunSector, 4.5) + sunSector * 0.18 * uTwilightFactor) * uRimStrength * (1.0 - bankMask * 0.85);
  col = mix(col, uRimColor, clamp(sheen * 0.55, 0.0, 0.62));

  if (uCloudFlash > 0.01) {
    float fMask = uLightningIsDistant > 0.5 ? bankDir * bankDist : (0.55 + (1.0 - shade) * 0.45);
    float fAmt = floor(clamp(uCloudFlash * fMask + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, vec3(0.76, 0.84, 1.0), fAmt * (uLightningIsDistant > 0.5 ? 0.62 : 0.46));
  }

  float fogMix = smoothstep(8000.0, 27500.0, distXZ);
  col = mix(col, uFogColor, fogMix * (0.76 - bankMask * 0.26));

  gl_FragColor = vec4(col, 1.0);
}
`;

const RAY_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RAY_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
uniform float uStrength;
uniform float uTime;
varying vec2 vUv;
${BAYER4_GLSL}

void main() {
  if (uStrength < 0.01) discard;
  float b = bayer4(gl_FragCoord.xy);
  float along = 1.0 - vUv.y;
  float across = abs(vUv.x - 0.5) * 2.0;
  float taper = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.08, vUv.y);
  float widthFade = 1.0 - smoothstep(0.1, 0.95, across);
  float shimmer = 0.78 + 0.22 * sin(vUv.x * 16.0 + uTime * 0.35);
  float alpha = taper * widthFade * along * shimmer * uStrength * 0.34;
  if (alpha < 0.02 || (b + 0.5) > alpha * 2.1) discard;
  gl_FragColor = vec4(uColor * alpha, alpha);
}
`;

const WISP_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const WISP_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uWispTex;
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;
${BAYER4_GLSL}

void main() {
  if (uOpacity < 0.01) discard;
  vec4 t = texture2D(uWispTex, vUv);
  float a = t.a * uOpacity;
  float b = bayer4(gl_FragCoord.xy);
  if (a < 0.03 || (b + 0.5) > a * 1.45) discard;
  gl_FragColor = vec4(uColor, a * 0.62);
}
`;

interface SmokePuffInstance {
  ox: number;
  oy: number;
  oz: number;
  size: number;
  aspectY: number;
  rot: number;
  tileIdx: number;
  morphPhase: number;
  lodRank: number;
  overlapRank: number;
}

const MAX_ACTIVE_PUFFS = 820;
const PUFF_BUDGET_LOW = 260;
const PUFF_BUDGET_MEDIUM = 490;
const PUFF_BUDGET_HIGH = 800;

function buildOctagonPuffGeometry(): THREE.BufferGeometry {
  const c = 0.38;
  const pos = new Float32Array([
    -c, -1, 0,
     c, -1, 0,
     1, -c, 0,
     1,  c, 0,
     c,  1, 0,
    -c,  1, 0,
    -1,  c, 0,
    -1, -c, 0,
  ]);
  const uv = new Float32Array(16);
  for (let i = 0; i < 8; i++) {
    uv[i * 2] = pos[i * 3] * 0.5 + 0.5;
    uv[i * 2 + 1] = pos[i * 3 + 1] * 0.5 + 0.5;
  }
  const idx = new Uint16Array([
    0, 1, 2, 0, 2, 3, 0, 3, 4,
    0, 4, 5, 0, 5, 6, 0, 6, 7,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/**
 * Generates overlapping soft PS1 smoke-particle puffs tuned per cloud kind and
 * selecting appropriate tiles from the 16-variant 4x4 puff atlas.
 */
function buildCloudSmokePuffs(anchor: WorldCloudAnchor): SmokePuffInstance[] {
  const puffs: SmokePuffInstance[] = [];
  const r = anchor.radiusM;
  const h = Math.max(140, anchor.topY - anchor.baseY);
  const seed = anchor.id * 197 + 31;

  const pickTile = (i: number, salt: number, rowMin: number, rowCount: number): number => {
    const rIdx = Math.floor(hash1D(i, seed + salt + 7) * rowCount) % rowCount;
    return (rowMin + rIdx) % 16;
  };

  const sxEff = Math.min(anchor.stretchX, 1.48);
  const szEff = Math.max(0.76, Math.min(anchor.stretchZ, 1.15));
  const puffStretchScale = 0.85 + 0.15 * sxEff;

  const pushPuff = (
    ox: number, oy: number, oz: number,
    size: number, aspectY: number, i: number, salt: number, lodRank: number,
    tileMin = 0, tileCount = 4, rotTilt = 0.22,
  ) => {
    puffs.push({
      ox: ox * sxEff,
      oy,
      oz: oz * szEff,
      size: size * puffStretchScale,
      aspectY,
      rot: (hash1D(i, seed + salt) - 0.5) * rotTilt,
      tileIdx: pickTile(i, salt, tileMin, tileCount),
      morphPhase: hash1D(i, seed + salt + 13),
      lodRank: clamp(lodRank, 0, 1),
      overlapRank: hash1D(i, seed + salt + 23),
    });
  };

  if (anchor.kind === 'stratus') {
    const count = 12;
    for (let i = 0; i < count; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.45;
      const d = Math.sqrt((i + 0.15) / count) * r * 0.66;
      pushPuff(
        Math.cos(a) * d,
        h * (0.28 + hash1D(i, seed + 17) * 0.30),
        Math.sin(a) * d * (0.72 + hash1D(i, seed + 23) * 0.24),
        r * (0.48 + hash1D(i, seed + 31) * 0.14),
        0.46 + hash1D(i, seed + 41) * 0.12,
        i, 53, i < 6 ? 0.05 + i * 0.05 : 0.40 + (i - 6) * 0.08,
        4, 4, 0.14,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'cirrus') {
    const count = 10;
    for (let i = 0; i < count; i++) {
      const frac = i / (count - 1) - 0.5;
      pushPuff(
        frac * r * 0.88,
        h * (0.34 + hash1D(i, seed + 19) * 0.28),
        Math.sin(frac * 2.8 + hash1D(i, seed + 29) * 0.8) * r * 0.14,
        r * (0.44 + hash1D(i, seed + 37) * 0.14),
        0.34 + hash1D(i, seed + 43) * 0.12,
        i, 67, i < 5 ? 0.05 + i * 0.06 : 0.40 + (i - 5) * 0.09,
        8, 4, 0.12,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'altocumulus') {
    const count = 12;
    for (let i = 0; i < count; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 11) - 0.5) * 0.5;
      const d = Math.sqrt((i + 0.15) / count) * r * 0.62;
      pushPuff(
        Math.cos(a) * d,
        h * (0.24 + hash1D(i, seed + 19) * 0.34),
        Math.sin(a) * d * (0.78 + hash1D(i, seed + 29) * 0.22),
        r * (0.40 + hash1D(i, seed + 37) * 0.14),
        0.54 + hash1D(i, seed + 43) * 0.14,
        i, 61, i < 6 ? 0.05 + i * 0.05 : 0.40 + (i - 6) * 0.08,
        8, 4, 0.18,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'stratocumulus') {
    const count = 16;
    for (let i = 0; i < count; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.48;
      const d = Math.sqrt((i + 0.2) / count) * r * 0.64;
      pushPuff(
        Math.cos(a) * d,
        h * (0.18 + hash1D(i, seed + 17) * 0.34),
        Math.sin(a) * d * (0.76 + hash1D(i, seed + 23) * 0.24),
        r * (0.46 + hash1D(i, seed + 31) * 0.16),
        0.54 + hash1D(i, seed + 41) * 0.14,
        i, 71, i < 8 ? 0.04 + i * 0.045 : 0.42 + (i - 8) * 0.06,
        4, 4, 0.16,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'cumulus_tower') {
    const baseAspect = clamp((h * 0.28) / (r * 0.55), 0.62, 0.95);
    for (let i = 0; i < 8; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.45;
      const d = Math.sqrt((i + 0.15) / 8) * r * 0.58;
      pushPuff(
        Math.cos(a) * d, h * (0.08 + hash1D(i, seed + 17) * 0.10), Math.sin(a) * d,
        r * (0.50 + hash1D(i, seed + 31) * 0.14), baseAspect + (hash1D(i, seed + 41) - 0.5) * 0.10,
        i, 83, i < 5 ? 0.04 + i * 0.05 : 0.44 + (i - 5) * 0.11,
        4, 4, 0.16,
      );
    }
    const midAspect = clamp((h * 0.30) / (r * 0.50), 0.78, 1.18);
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const a = i * 2.3999632 + 1.0 + (hash1D(i, seed + 109) - 0.5) * 0.55;
      const d = r * (0.05 + hash1D(i, seed + 127) * (0.29 - t * 0.12));
      pushPuff(
        Math.cos(a) * d, h * (0.22 + t * 0.52), Math.sin(a) * d,
        r * (0.48 - t * 0.05 + hash1D(i, seed + 149) * 0.10), midAspect + (hash1D(i, seed + 157) - 0.5) * 0.12,
        i, 163, i < 6 ? 0.04 + (i / 6) * 0.26 : 0.36 + ((i - 6) / 6) * 0.34,
        12, 4, 0.22,
      );
    }
    for (let i = 0; i < 8; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 223) - 0.5) * 0.5;
      const d = Math.sqrt((i + 0.1) / 8) * r * 0.28;
      pushPuff(
        Math.cos(a) * d, h * (0.72 + (i / 8) * 0.18), Math.sin(a) * d,
        r * (0.42 + (1 - i / 8) * 0.12), 0.78 + hash1D(i, seed + 281) * 0.18,
        i, 293, i < 4 ? 0.06 + i * 0.07 : 0.42 + (i - 4) * 0.11,
        0, 4, 0.24,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'cumulonimbus') {
    const baseAspect = clamp((h * 0.20) / (r * 0.62), 0.58, 0.95);
    for (let i = 0; i < 10; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.45;
      const d = Math.sqrt((i + 0.15) / 10) * r * 0.66;
      pushPuff(
        Math.cos(a) * d, h * (0.05 + hash1D(i, seed + 17) * 0.09), Math.sin(a) * d,
        r * (0.56 + hash1D(i, seed + 31) * 0.14), baseAspect + (hash1D(i, seed + 41) - 0.5) * 0.08,
        i, 89, i < 6 ? 0.04 + i * 0.05 : 0.44 + (i - 6) * 0.08,
        4, 4, 0.14,
      );
    }
    const coreAspect = clamp((h * 0.28) / (r * 0.58), 0.88, 1.28);
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const a = i * 2.3999632 + 0.8 + (hash1D(i, seed + 109) - 0.5) * 0.5;
      const d = r * (0.04 + hash1D(i, seed + 127) * 0.24);
      pushPuff(
        Math.cos(a) * d, h * (0.16 + t * 0.58), Math.sin(a) * d,
        r * (0.54 + hash1D(i, seed + 149) * 0.14), coreAspect + (hash1D(i, seed + 157) - 0.5) * 0.10,
        i, 173, i < 6 ? 0.05 + (i / 6) * 0.25 : 0.36 + ((i - 6) / 6) * 0.34,
        12, 4, 0.20,
      );
    }
    for (let i = 0; i < 12; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 251) - 0.5) * 0.45;
      const d = Math.sqrt((i + 0.15) / 12) * r * 0.82;
      pushPuff(
        Math.cos(a) * d, h * (0.78 + hash1D(i, seed + 263) * 0.14), Math.sin(a) * d,
        r * (0.54 + hash1D(i, seed + 271) * 0.16), 0.46 + hash1D(i, seed + 281) * 0.16,
        i, 307, i < 6 ? 0.05 + i * 0.05 : 0.42 + (i - 6) * 0.08,
        8, 8, 0.12,
      );
    }
    return puffs;
  }

  // Fair-weather cumulus (uses tiles 0..3 & 12..15)
  for (let i = 0; i < 8; i++) {
    const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.48;
    const d = Math.sqrt((i + 0.18) / 8) * r * 0.60;
    pushPuff(
      Math.cos(a) * d,
      h * (0.10 + hash1D(i, seed + 17) * 0.12),
      Math.sin(a) * d * (0.82 + hash1D(i, seed + 23) * 0.20),
      r * (0.46 + hash1D(i, seed + 31) * 0.14),
      0.62 + hash1D(i, seed + 41) * 0.14,
      i, 53, i < 5 ? 0.05 + i * 0.06 : 0.44 + (i - 5) * 0.11,
      0, 4, 0.16,
    );
  }
  for (let i = 0; i < 8; i++) {
    const a = i * 2.3999632 + 1.15 + (hash1D(i, seed + 109) - 0.5) * 0.5;
    const d = Math.sqrt((i + 0.15) / 8) * r * 0.44;
    pushPuff(
      Math.cos(a) * d,
      h * (0.32 + hash1D(i, seed + 127) * 0.24),
      Math.sin(a) * d * (0.80 + hash1D(i, seed + 137) * 0.20),
      r * (0.46 + hash1D(i, seed + 149) * 0.12),
      0.76 + hash1D(i, seed + 157) * 0.18,
      i, 173, i < 4 ? 0.04 + i * 0.07 : 0.42 + (i - 4) * 0.11,
      12, 4, 0.24,
    );
  }
  for (let i = 0; i < 6; i++) {
    const t = i < 3 ? 0 : 1;
    const ta = t * 2.2 + hash1D(t, seed + 223) * 0.9;
    const td = r * (0.08 + hash1D(t, seed + 229) * 0.16);
    const a = hash1D(i, seed + 251) * Math.PI * 2;
    const d = hash1D(i, seed + 263) * r * 0.16;
    pushPuff(
      Math.cos(ta) * td + Math.cos(a) * d,
      h * (0.58 + (i % 3) * (t === 0 ? 0.12 : 0.10)),
      Math.sin(ta) * td + Math.sin(a) * d,
      r * (0.38 + (1 - (i % 3) / 3) * 0.10),
      0.80 + hash1D(i, seed + 281) * 0.18,
      i, 307, i % 3 === 0 ? 0.06 + t * 0.1 : 0.44 + (i - 1) * 0.09,
      0, 4, 0.26,
    );
  }
  return puffs;
}

function buildCrossImpostorGeometry(): THREE.BufferGeometry {
  const a = new THREE.PlaneGeometry(2, 1);
  a.translate(0, 0.42, 0);
  const b = new THREE.PlaneGeometry(2, 1);
  b.rotateY(Math.PI * 0.5);
  b.translate(0, 0.42, 0);

  const posA = a.getAttribute('position');
  const posB = b.getAttribute('position');
  const uvA = a.getAttribute('uv');
  const uvB = b.getAttribute('uv');
  const idxA = a.getIndex()!;
  const idxB = b.getIndex()!;

  const pos = new Float32Array((posA.count + posB.count) * 3);
  pos.set(posA.array as Float32Array, 0);
  pos.set(posB.array as Float32Array, posA.count * 3);

  const uv = new Float32Array((uvA.count + uvB.count) * 2);
  uv.set(uvA.array as Float32Array, 0);
  uv.set(uvB.array as Float32Array, uvA.count * 2);

  const idx = new Uint16Array(idxA.count + idxB.count);
  idx.set(idxA.array as Uint16Array, 0);
  for (let i = 0; i < idxB.count; i++) {
    idx[idxA.count + i] = idxB.getX(i) + posA.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  a.dispose();
  b.dispose();
  return out;
}

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _sunVec = new THREE.Vector3();

interface WispSeed {
  mesh: THREE.Mesh;
  ox: number;
  oy: number;
  oz: number;
  phase: number;
  speed: number;
  size: number;
}

interface SunRayShaft {
  mesh: THREE.Mesh;
  angleOffset: number;
  tiltOffset: number;
}

export class CloudLayers {
  /** World-anchored group placed at (0, 0, 0) in scene — NEVER parented to cameraPos. */
  readonly worldGroup = new THREE.Group();
  readonly shadowNoiseTex: THREE.DataTexture;
  readonly shadowOffset = new THREE.Vector2(0, 0);

  private readonly puffSurfaceTex: THREE.DataTexture;
  private readonly impostorTex: THREE.DataTexture;
  private readonly cirrusTex: THREE.DataTexture;
  private readonly deckTex: THREE.DataTexture;
  private readonly wispTex: THREE.DataTexture;

  private readonly anchors: WorldCloudAnchor[];
  private readonly anchorPuffs: SmokePuffInstance[][];
  private readonly activeSortBuf: Array<{ idx: number; distSq: number; lifeScale: number; lifeHeight: number }> = [];
  private readonly anchorBaseAttr: THREE.InstancedBufferAttribute;
  private readonly localOffsetAttr: THREE.InstancedBufferAttribute;
  private readonly massExtentAttr: THREE.InstancedBufferAttribute;
  private readonly puffMetaAttr: THREE.InstancedBufferAttribute;
  private readonly puffAnimAttr: THREE.InstancedBufferAttribute;
  private readonly cloudMetaAttr: THREE.InstancedBufferAttribute;
  private activePuffCount = 0;
  private readonly puffMesh: THREE.InstancedMesh;
  private readonly puffMat: THREE.ShaderMaterial;
  private readonly impostorMesh: THREE.InstancedMesh;
  private readonly impostorMat: THREE.ShaderMaterial;
  private readonly deckMesh: THREE.Mesh;
  private readonly deckMat: THREE.ShaderMaterial;
  private readonly altoDeckMesh: THREE.Mesh;
  private readonly altoDeckMat: THREE.ShaderMaterial;
  private readonly cirrusLowMesh: THREE.Mesh;
  private readonly cirrusLowMat: THREE.ShaderMaterial;
  private readonly cirrusHighMesh: THREE.Mesh;
  private readonly cirrusHighMat: THREE.ShaderMaterial;

  private readonly rayGroup = new THREE.Group();
  private readonly rayMat: THREE.ShaderMaterial;
  private readonly rays: SunRayShaft[] = [];

  private readonly wispGroup = new THREE.Group();
  private readonly wispMat: THREE.ShaderMaterial;
  private readonly wisps: WispSeed[] = [];

  private qualityOption: CloudQualityOption = 'medium';
  private autoTier: 0 | 1 | 2 = 1;
  private qualityCfg: CloudQualityConfig = CLOUD_QUALITY_PRESETS.medium;
  private autoAccumTime = 0;
  private autoAccumFrames = 0;
  private autoBelowSec = 0;
  private autoAboveSec = 0;

  private simTime = 0;
  private lastMatrixUpdateT = -Infinity;
  private lastPuffCamX = Infinity;
  private lastPuffCamZ = Infinity;
  private lastBaseElev = Infinity;
  private lastCoverage = -1;
  private lastLightUpdateT = -Infinity;
  private readonly distantDir = new THREE.Vector2(0.8, -0.6);

  private smoothedLight: CloudLightingPalette;
  private targetLight: CloudLightingPalette;
  private lastRegime: CloudRegime = resolveCloudRegime(0.4, 170, 45, 10.5);
  private lastImmersion: CloudImmersionState = {
    density: 0,
    wispFactor: 0,
    seaAboveFactor: 0,
    insideKind: null,
    verticalPos01: 0.5,
  };

  constructor() {
    this.worldGroup.name = 'world-clouds-3d';
    this.rayGroup.name = 'cloud-sun-rays';
    this.wispGroup.name = 'cloud-wisps-near';

    this.shadowNoiseTex = buildTileableCloudNoiseTex(256, 4111, 5);
    this.puffSurfaceTex = buildCloudPuffAtlasTex(32);
    this.impostorTex = buildCloudPuffImpostorTex(64);
    this.cirrusTex = buildCirrusStreakTex(256);
    this.deckTex = buildStratocumulusDeckTex(256);
    this.wispTex = buildCloudWispTex(64);

    const layout = buildWorldCloudLayout(4111);
    this.anchors = layout.anchors;
    this.anchorPuffs = this.anchors.map((a) => buildCloudSmokePuffs(a));

    const initCel: CelestialState = {
      sunDir: { x: 0.4, y: 0.7, z: 0.3 },
      moonDir: { x: -0.4, y: -0.7, z: -0.3 },
      sunElevationDeg: 45,
      sunAzimuthDeg: 145,
      moonPhase: 0.5,
      nightFactor: 0,
      lampFactor: 0,
    };
    this.smoothedLight = computeCloudLighting(initCel, 0xbcd4e8, 0, 0.4);
    this.targetLight = this.smoothedLight;

    // 1. Near camera-facing PS1 smoke-puff billboards
    const puffGeo = buildOctagonPuffGeometry();
    this.anchorBaseAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_PUFFS * 3), 3);
    this.localOffsetAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_PUFFS * 3), 3);
    this.massExtentAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_PUFFS * 3), 3);
    this.puffMetaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_PUFFS * 3), 3);
    this.puffAnimAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_PUFFS * 4), 4);
    this.cloudMetaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_PUFFS * 2), 2);
    this.anchorBaseAttr.setUsage(THREE.DynamicDrawUsage);
    this.localOffsetAttr.setUsage(THREE.DynamicDrawUsage);
    this.massExtentAttr.setUsage(THREE.DynamicDrawUsage);
    this.puffMetaAttr.setUsage(THREE.DynamicDrawUsage);
    this.puffAnimAttr.setUsage(THREE.DynamicDrawUsage);
    this.cloudMetaAttr.setUsage(THREE.DynamicDrawUsage);

    puffGeo.setAttribute('aAnchorBase', this.anchorBaseAttr);
    puffGeo.setAttribute('aLocalOffset', this.localOffsetAttr);
    puffGeo.setAttribute('aMassExtent', this.massExtentAttr);
    puffGeo.setAttribute('aPuffMeta', this.puffMetaAttr);
    puffGeo.setAttribute('aPuffAnim', this.puffAnimAttr);
    puffGeo.setAttribute('aCloudMeta', this.cloudMetaAttr);

    this.puffMat = new THREE.ShaderMaterial({
      uniforms: {
        uPuffAtlas: { value: this.puffSurfaceTex },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x98aec8) },
        uBaseColor: { value: new THREE.Color(0x637690) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uUnderlitColor: { value: new THREE.Color(0xff8444) },
        uTopShadowColor: { value: new THREE.Color(0x282644) },
        uHighLitColor: { value: new THREE.Color(0xffe0c8) },
        uHighShadowColor: { value: new THREE.Color(0x685678) },
        uRimStrength: { value: 0.4 },
        uUnderlightStrength: { value: 0 },
        uTwilightFactor: { value: 0 },
        uFogColor: { value: new THREE.Color(0xb8d4ea) },
        uCamPos: { value: new THREE.Vector3() },
        uWindOffset: { value: new THREE.Vector2() },
        uTime: { value: 0 },
        uNearEnd: { value: CLOUD_LOD_NEAR_END_M },
        uImpostorStart: { value: CLOUD_LOD_IMPOSTOR_START_M },
        uKeepRatio: { value: 0.85 },
        uDomain: { value: CLOUD_DOMAIN_M },
        uHalfDomain: { value: CLOUD_HALF_DOMAIN_M },
        uDistantStormAmt: { value: 0 },
        uDistantStormDir: { value: new THREE.Vector2(0.8, -0.6) },
        uCloudFlash: { value: 0 },
        uLightningIsDistant: { value: 0 },
        uOvercastAmt: { value: 0 },
      },
      vertexShader: PUFF_VERT,
      fragmentShader: PUFF_FRAG,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.puffMesh = new THREE.InstancedMesh(puffGeo, this.puffMat, MAX_ACTIVE_PUFFS);
    this.puffMesh.count = 0;
    this.puffMesh.name = 'cloud-puffs-3d';
    this.puffMesh.frustumCulled = false;
    this.puffMesh.renderOrder = 0;

    // 2. Far crossed-card impostors (4 silhouette tiles in 2x2 atlas)
    const impGeo = buildCrossImpostorGeometry();
    const impShades = new Float32Array(this.anchors.length);
    const impTiles = new Float32Array(this.anchors.length);
    for (let i = 0; i < this.anchors.length; i++) {
      const k = this.anchors[i].kind;
      impShades[i] = k === 'cumulonimbus' ? -0.08 : k === 'cumulus_tower' ? 0.06 : 0.03;
      impTiles[i] = this.anchors[i].impostorTile;
    }
    impGeo.setAttribute('aShadeBias', new THREE.InstancedBufferAttribute(impShades, 1));
    impGeo.setAttribute('aTileIdx', new THREE.InstancedBufferAttribute(impTiles, 1));

    this.impostorMat = new THREE.ShaderMaterial({
      uniforms: {
        uImpostorTex: { value: this.impostorTex },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x889fb8) },
        uBaseColor: { value: new THREE.Color(0x5b6e87) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uUnderlitColor: { value: new THREE.Color(0xff8444) },
        uTopShadowColor: { value: new THREE.Color(0x282644) },
        uRimStrength: { value: 0.4 },
        uUnderlightStrength: { value: 0 },
        uTwilightFactor: { value: 0 },
        uFogColor: { value: new THREE.Color(0xb8d4ea) },
        uCamPos: { value: new THREE.Vector3() },
        uImpostorStart: { value: CLOUD_LOD_IMPOSTOR_START_M },
        uNearEnd: { value: CLOUD_LOD_NEAR_END_M },
        uImpostorEnd: { value: 24000 },
        uHalfDomain: { value: CLOUD_HALF_DOMAIN_M },
        uDistantStormAmt: { value: 0 },
        uDistantStormDir: { value: new THREE.Vector2(0.8, -0.6) },
        uCloudFlash: { value: 0 },
        uLightningIsDistant: { value: 0 },
        uOvercastAmt: { value: 0 },
      },
      vertexShader: IMPOSTOR_VERT,
      fragmentShader: IMPOSTOR_FRAG,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.impostorMesh = new THREE.InstancedMesh(impGeo, this.impostorMat, this.anchors.length);
    this.impostorMesh.name = 'cloud-impostors';
    this.impostorMesh.frustumCulled = false;
    this.impostorMesh.renderOrder = 0;

    // 3. World-anchored rolling Stratocumulus / Cloud-Bars / Sea-of-Clouds deck (~1.9 km above ground)
    const deckGeo = new THREE.PlaneGeometry(58000, 58000);
    deckGeo.rotateX(Math.PI * 0.5);
    this.deckMat = new THREE.ShaderMaterial({
      uniforms: {
        uDeckTex: { value: this.deckTex },
        uWindOffset: { value: new THREE.Vector2(0, 0) },
        uScale: { value: 0.000064 },
        uCoverage: { value: 0.4 },
        uOpacity: { value: 0 },
        uIsAbove: { value: 0 },
        uBarMix: { value: 0.28 },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x9fb8d4) },
        uBaseColor: { value: new THREE.Color(0x637690) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uUnderlitColor: { value: new THREE.Color(0xff8444) },
        uRimStrength: { value: 0.4 },
        uUnderlightStrength: { value: 0 },
        uTwilightFactor: { value: 0 },
        uFogColor: { value: new THREE.Color(0xb8d4ea) },
        uCamPos: { value: new THREE.Vector3() },
        uDistantStormAmt: { value: 0 },
        uDistantStormDir: { value: new THREE.Vector2(0.8, -0.6) },
        uCloudFlash: { value: 0 },
        uLightningIsDistant: { value: 0 },
        uOvercastAmt: { value: 0 },
      },
      vertexShader: DECK_VERT,
      fragmentShader: DECK_FRAG,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.deckMesh = new THREE.Mesh(deckGeo, this.deckMat);
    this.deckMesh.name = 'cloud-sea-deck';
    this.deckMesh.renderOrder = -2;

    // 4a. Mid-altitude Altocumulus / Mackerel-Sky sheet (~4.2 km above local ground)
    const altoGeo = new THREE.PlaneGeometry(58000, 58000);
    altoGeo.rotateX(Math.PI * 0.5);
    this.altoDeckMat = this.makeCirrusMat(0.000084, 0.46, new THREE.Vector3(0.15, 0.75, 0.25));
    this.altoDeckMesh = new THREE.Mesh(altoGeo, this.altoDeckMat);
    this.altoDeckMesh.name = 'cloud-altocumulus-mackerel';
    this.altoDeckMesh.renderOrder = -3;

    // 4b. High Cirrus streak layers (6.8 km and 8.8 km above local ground)
    const cirrusGeoA = new THREE.PlaneGeometry(58000, 58000);
    cirrusGeoA.rotateX(Math.PI * 0.5);
    this.cirrusLowMat = this.makeCirrusMat(0.000072, 0.56, new THREE.Vector3(0.68, 0.16, 0.24));
    this.cirrusLowMesh = new THREE.Mesh(cirrusGeoA, this.cirrusLowMat);
    this.cirrusLowMesh.name = 'cloud-cirrus-low';
    this.cirrusLowMesh.renderOrder = -4;

    const cirrusGeoB = new THREE.PlaneGeometry(62000, 62000);
    cirrusGeoB.rotateX(Math.PI * 0.5);
    this.cirrusHighMat = this.makeCirrusMat(0.000048, 0.46, new THREE.Vector3(0.55, 0.10, 0.45));
    this.cirrusHighMesh = new THREE.Mesh(cirrusGeoB, this.cirrusHighMat);
    this.cirrusHighMesh.name = 'cloud-cirrus-high';
    this.cirrusHighMesh.renderOrder = -5;

    // 5. Cheap additive dithered radial sun-ray shafts
    this.rayMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xffe6a8) },
        uStrength: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: RAY_VERT,
      fragmentShader: RAY_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    const rayGeo = new THREE.PlaneGeometry(5200, 19000);
    rayGeo.translate(0, -9500, 0);
    const rayCount = 5;
    for (let i = 0; i < rayCount; i++) {
      const m = new THREE.Mesh(rayGeo, this.rayMat);
      m.renderOrder = 2;
      this.rayGroup.add(m);
      this.rays.push({
        mesh: m,
        angleOffset: (i - (rayCount - 1) * 0.5) * 0.19,
        tiltOffset: (hash1D(i, 7703) - 0.5) * 0.12,
      });
    }

    // 6. Close-range drifting wisps placeholder
    this.wispMat = new THREE.ShaderMaterial({
      uniforms: {
        uWispTex: { value: this.wispTex },
        uColor: { value: new THREE.Color(0xebf2fa) },
        uOpacity: { value: 0 },
      },
      vertexShader: WISP_VERT,
      fragmentShader: WISP_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    const wispGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(wispGeo, this.wispMat);
      m.renderOrder = 5;
      this.wispGroup.add(m);
      this.wisps.push({
        mesh: m,
        ox: (hash1D(i, 8801) - 0.5) * 44,
        oy: (hash1D(i, 8819) - 0.5) * 20,
        oz: -18 - hash1D(i, 8837) * 42,
        phase: hash1D(i, 8861) * Math.PI * 2,
        speed: 0.45 + hash1D(i, 8887) * 0.55,
        size: 16 + hash1D(i, 8911) * 22,
      });
    }
    this.wispGroup.visible = false;

    this.worldGroup.add(
      this.cirrusHighMesh,
      this.cirrusLowMesh,
      this.altoDeckMesh,
      this.deckMesh,
      this.impostorMesh,
      this.puffMesh,
      this.rayGroup,
      this.wispGroup,
    );
    this.applyQualityConfig(CLOUD_QUALITY_PRESETS.medium);
  }

  private makeCirrusMat(scale: number, opacity: number, weights: THREE.Vector3): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uCirrusTex: { value: this.cirrusTex },
        uWindOffset: { value: new THREE.Vector2(0, 0) },
        uScale: { value: scale },
        uCoverage: { value: 0.4 },
        uChannelWeights: { value: weights },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x9fb8d4) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uRimStrength: { value: 0.4 },
        uTwilightFactor: { value: 0 },
        uFogColor: { value: new THREE.Color(0xb8d4ea) },
        uCamPos: { value: new THREE.Vector3() },
        uOpacity: { value: opacity },
      },
      vertexShader: CIRRUS_VERT,
      fragmentShader: CIRRUS_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      fog: false,
    });
  }

  setCloudQuality(option: CloudQualityOption): void {
    const changed = this.qualityOption !== option;
    this.qualityOption = option;
    if (option === 'auto' && changed) {
      this.autoTier = 1;
      this.autoBelowSec = 0;
      this.autoAboveSec = 0;
    }
    this.applyQualityConfig(resolveCloudQualityConfig(option, this.autoTier));
  }

  private applyQualityConfig(cfg: CloudQualityConfig): void {
    this.qualityCfg = cfg;
    this.puffMesh.visible = cfg.enabled;
    this.impostorMesh.visible = cfg.enabled;
    this.cirrusLowMesh.visible = cfg.enabled && cfg.showCirrusLow;
    this.cirrusHighMesh.visible = cfg.enabled && cfg.showCirrusHigh;
    this.altoDeckMesh.visible = cfg.enabled && cfg.showCirrusLow;
    this.deckMesh.visible = cfg.enabled && (cfg.showStratocumulusDeck || cfg.showSeaOfClouds);
    this.rayGroup.visible = cfg.enabled && cfg.showSunRays;
    if (!cfg.showWisps || !cfg.enabled) this.wispGroup.visible = false;

    this.puffMat.uniforms.uNearEnd.value = cfg.nearEndM;
    this.puffMat.uniforms.uImpostorStart.value = cfg.impostorStartM;
    this.impostorMat.uniforms.uNearEnd.value = cfg.nearEndM;
    this.impostorMat.uniforms.uImpostorStart.value = cfg.impostorStartM;
    this.impostorMat.uniforms.uImpostorEnd.value = cfg.impostorEndM;

    this.lastMatrixUpdateT = -Infinity;
  }

  private sampleAutoQuality(dt: number): void {
    if (this.qualityOption !== 'auto' || dt <= 0 || dt > 0.5) return;
    this.autoAccumTime += dt;
    this.autoAccumFrames += 1;
    if (this.autoAccumTime < 0.5) return;
    const fps = this.autoAccumFrames / this.autoAccumTime;
    this.autoAccumTime = 0;
    this.autoAccumFrames = 0;

    if (fps < 42) {
      this.autoBelowSec += 0.5;
      this.autoAboveSec = 0;
      if (this.autoBelowSec >= 2.5 && this.autoTier < 2) {
        this.autoTier = (this.autoTier + 1) as 0 | 1 | 2;
        this.autoBelowSec = 0;
        this.applyQualityConfig(resolveCloudQualityConfig('auto', this.autoTier));
      }
    } else if (fps > 56) {
      this.autoAboveSec += 0.5;
      this.autoBelowSec = 0;
      if (this.autoAboveSec >= 6.0 && this.autoTier > 0) {
        this.autoTier = (this.autoTier - 1) as 0 | 1 | 2;
        this.autoAboveSec = 0;
        this.applyQualityConfig(resolveCloudQualityConfig('auto', this.autoTier));
      }
    } else {
      this.autoBelowSec = Math.max(0, this.autoBelowSec - 0.25);
      this.autoAboveSec = Math.max(0, this.autoAboveSec - 0.25);
    }
  }

  setDetailLevel(level: 0 | 1 | 2): void {
    if (level === 0) this.applyQualityConfig(CLOUD_QUALITY_PRESETS.off);
    else if (level === 1) this.applyQualityConfig(CLOUD_QUALITY_PRESETS.low);
    else this.applyQualityConfig(resolveCloudQualityConfig(this.qualityOption === 'off' ? 'medium' : this.qualityOption, this.autoTier));
  }

  getQualityConfig(): CloudQualityConfig {
    return this.qualityCfg;
  }

  getLightingState(): CloudLightingPalette {
    return this.smoothedLight;
  }

  getImmersionState(): CloudImmersionState {
    return this.lastImmersion;
  }

  getRegime(): CloudRegime {
    return this.lastRegime;
  }

  private getPuffBudget(): number {
    if (!this.qualityCfg.enabled) return 0;
    if (this.qualityCfg.id === 'low') return PUFF_BUDGET_LOW;
    if (this.qualityCfg.id === 'high') return PUFF_BUDGET_HIGH;
    return PUFF_BUDGET_MEDIUM;
  }

  private updateMatrices(
    weather: WeatherState,
    baseElevM: number,
    regime: CloudRegime,
    cameraPos: THREE.Vector3,
  ): void {
    const budget = this.getPuffBudget();
    const nearCutoff = this.qualityCfg.nearEndM + 1200;
    const half = CLOUD_HALF_DOMAIN_M;
    this.activeSortBuf.length = 0;

    for (let i = 0; i < this.anchors.length; i++) {
      const anchor = this.anchors[i];
      const kindW = regime.weights[anchor.kind];
      const life = evaluateCloudLifeState(anchor, this.simTime);
      if (kindW < anchor.appearThreshold || !life.active) {
        _scale.set(0, 0, 0);
        _pos.set(0, -10000, 0);
        _quat.identity();
        _mat4.compose(_pos, _quat, _scale);
        this.impostorMesh.setMatrixAt(i, _mat4);
        continue;
      }

      const w = evaluateCloudWorldPos(anchor, weather.cloudOffsetX, weather.cloudOffsetZ, baseElevM, CLOUD_DOMAIN_M);
      const h = Math.max(120, anchor.topY - anchor.baseY) * life.heightScale;

      _pos.set(w.x, w.y, w.z);
      _euler.set(0, anchor.yaw, 0);
      _quat.setFromEuler(_euler);
      _scale.set(
        anchor.radiusM * anchor.stretchX * 1.15 * life.scale,
        h * 1.08,
        anchor.radiusM * anchor.stretchZ * 1.15 * life.scale,
      );
      _mat4.compose(_pos, _quat, _scale);
      this.impostorMesh.setMatrixAt(i, _mat4);

      if (budget > 0) {
        let dx = w.x - cameraPos.x;
        let dz = w.z - cameraPos.z;
        if (dx > half) dx -= CLOUD_DOMAIN_M;
        else if (dx < -half) dx += CLOUD_DOMAIN_M;
        if (dz > half) dz -= CLOUD_DOMAIN_M;
        else if (dz < -half) dz += CLOUD_DOMAIN_M;
        const limit = nearCutoff + anchor.radiusM * Math.max(anchor.stretchX, anchor.stretchZ);
        if (Math.abs(dx) <= limit && Math.abs(dz) <= limit) {
          const distSq = dx * dx + dz * dz;
          if (distSq <= limit * limit) {
            this.activeSortBuf.push({
              idx: i,
              distSq,
              lifeScale: life.scale,
              lifeHeight: life.heightScale,
            });
          }
        }
      }
    }
    this.impostorMesh.instanceMatrix.needsUpdate = true;

    this.activeSortBuf.sort((a, b) => a.distSq - b.distSq);

    const aBase = this.anchorBaseAttr.array as Float32Array;
    const aOff = this.localOffsetAttr.array as Float32Array;
    const aExt = this.massExtentAttr.array as Float32Array;
    const aMeta = this.puffMetaAttr.array as Float32Array;
    const aAnim = this.puffAnimAttr.array as Float32Array;
    const aCloud = this.cloudMetaAttr.array as Float32Array;

    let write = 0;
    for (let c = 0; c < this.activeSortBuf.length && write < budget; c++) {
      const entry = this.activeSortBuf[c];
      const anchor = this.anchors[entry.idx];
      const puffs = this.anchorPuffs[entry.idx];
      const cloudH = Math.max(140, anchor.topY - anchor.baseY) * entry.lifeHeight;
      const radX = anchor.radiusM * anchor.stretchX * entry.lifeScale;
      const radZ = anchor.radiusM * anchor.stretchZ * entry.lifeScale;
      const baseY = baseElevM + anchor.baseY;
      const cy = Math.cos(anchor.yaw);
      const sy = Math.sin(anchor.yaw);

      for (let p = 0; p < puffs.length && write < budget; p++) {
        const pf = puffs[p];
        const rx = pf.ox * entry.lifeScale;
        const rz = pf.oz * entry.lifeScale;
        const i3 = write * 3;
        const i4 = write * 4;
        const i2 = write * 2;
        aBase[i3] = anchor.x;
        aBase[i3 + 1] = baseY;
        aBase[i3 + 2] = anchor.z;
        aOff[i3] = rx * cy - rz * sy;
        aOff[i3 + 1] = pf.oy * entry.lifeHeight;
        aOff[i3 + 2] = rx * sy + rz * cy;
        aExt[i3] = Math.max(1, radX);
        aExt[i3 + 1] = cloudH;
        aExt[i3 + 2] = Math.max(1, radZ);
        aMeta[i3] = pf.size * entry.lifeScale;
        aMeta[i3 + 1] = pf.aspectY;
        aMeta[i3 + 2] = pf.rot;
        aAnim[i4] = pf.tileIdx;
        aAnim[i4 + 1] = pf.morphPhase;
        aAnim[i4 + 2] = pf.lodRank;
        aAnim[i4 + 3] = pf.overlapRank;
        aCloud[i2] = anchor.windFactor;
        aCloud[i2 + 1] = entry.lifeScale;
        write++;
      }
    }

    this.activePuffCount = write;
    this.puffMesh.count = write;
    if (write > 0) {
      this.anchorBaseAttr.needsUpdate = true;
      this.localOffsetAttr.needsUpdate = true;
      this.massExtentAttr.needsUpdate = true;
      this.puffMetaAttr.needsUpdate = true;
      this.puffAnimAttr.needsUpdate = true;
      this.cloudMetaAttr.needsUpdate = true;
    }

    if (Math.abs(baseElevM - this.lastBaseElev) > 1.0) {
      this.deckMesh.position.set(0, baseElevM + 1900, 0);
      this.altoDeckMesh.position.set(0, baseElevM + 4250, 0);
      this.cirrusLowMesh.position.set(0, baseElevM + 6800, 0);
      this.cirrusHighMesh.position.set(0, baseElevM + 8800, 0);
    }
  }

  private updateSunRays(cameraPos: THREE.Vector3, cel: CelestialState, light: CloudLightingPalette): void {
    const show = this.qualityCfg.enabled && this.qualityCfg.showSunRays && light.sunRayStrength > 0.02 && cel.sunDir.y > 0.015;
    this.rayGroup.visible = show;
    if (!show) return;

    this.rayMat.uniforms.uColor.value.setRGB(light.sunRayColor.r, light.sunRayColor.g, light.sunRayColor.b);
    this.rayMat.uniforms.uStrength.value = light.sunRayStrength;
    this.rayMat.uniforms.uTime.value = this.simTime;

    _sunVec.set(cel.sunDir.x, cel.sunDir.y, cel.sunDir.z).normalize();
    this.rayGroup.position.set(
      cameraPos.x + _sunVec.x * 16500,
      cameraPos.y + _sunVec.y * 16500,
      cameraPos.z + _sunVec.z * 16500,
    );
    this.rayGroup.lookAt(cameraPos);
    for (let i = 0; i < this.rays.length; i++) {
      const r = this.rays[i];
      r.mesh.position.set(0, 0, 0);
      r.mesh.rotation.set(r.tiltOffset * 0.6, 0, r.angleOffset * 2.1);
    }
  }

  private updateWisps(
    _cameraPos: THREE.Vector3,
    _cameraQuat: THREE.Quaternion,
    _immersion: CloudImmersionState,
    _light: CloudLightingPalette,
  ): void {
    this.wispGroup.visible = false;
  }

  update(
    dt: number,
    enabled: boolean,
    pal: DayKeyframeConfig,
    cel: CelestialState,
    weather: WeatherState,
    cameraPos: THREE.Vector3,
    baseElevM = 0,
    dayOfYear = 172,
    latDeg = 46,
    hourLocal = 10.5,
    cameraQuat?: THREE.Quaternion,
    horizonHexOverride?: number,
    twilight?: TwilightAtmosphereState,
  ): void {
    if (dt > 0 && dt < 0.5) {
      this.simTime += dt;
      this.sampleAutoQuality(dt);
    }

    const active = enabled && this.qualityCfg.enabled;
    this.worldGroup.visible = active;
    if (!active) {
      this.lastImmersion = {
        density: 0,
        wispFactor: 0,
        seaAboveFactor: 0,
        insideKind: null,
        verticalPos01: 0.5,
      };
      return;
    }

    this.shadowOffset.set(
      (weather.cloudOffsetX * CLOUD_SHADOW_WORLD_SCALE) % 1,
      (weather.cloudOffsetZ * CLOUD_SHADOW_WORLD_SCALE) % 1,
    );

    this.lastRegime = resolveCloudRegime(
      weather.cloudCoverage,
      dayOfYear,
      latDeg,
      hourLocal,
      twilight?.cloudShapes,
    );

    const camMoved = Math.hypot(cameraPos.x - this.lastPuffCamX, cameraPos.z - this.lastPuffCamZ);
    const needsMatrix =
      this.simTime - this.lastMatrixUpdateT > 0.55 ||
      camMoved > 220 ||
      Math.abs(baseElevM - this.lastBaseElev) > 1.0 ||
      Math.abs(weather.cloudCoverage - this.lastCoverage) > 0.012;
    if (needsMatrix) {
      this.updateMatrices(weather, baseElevM, this.lastRegime, cameraPos);
      this.lastMatrixUpdateT = this.simTime;
      this.lastPuffCamX = cameraPos.x;
      this.lastPuffCamZ = cameraPos.z;
      this.lastBaseElev = baseElevM;
      this.lastCoverage = weather.cloudCoverage;
    }

    const isDryDistant = weather.activeKind === 'distant_thunder';
    const snowShare = clamp(weather.localSnowFactor * (weather.precipAmount > 0.05 ? 1 : weather.snowModeBlend), 0, 1);
    const overcastAmt = isDryDistant
      ? 0
      : clamp(Math.max(weather.precipAmount * 1.15, weather.stormIntensity * 0.88), 0, 1);
    const distantBankAmt = isDryDistant ? clamp(weather.stormIntensity * 1.15, 0, 1) : 0;
    const rawDx = weather.lightningDirX;
    const rawDz = weather.lightningDirZ;
    const rawDLen = Math.hypot(rawDx, rawDz);
    if (rawDLen > 0.01) {
      const steer = dt > 0 ? clamp(dt * 0.6, 0.02, 1) : 1;
      this.distantDir.x = lerp(this.distantDir.x, rawDx / rawDLen, steer);
      this.distantDir.y = lerp(this.distantDir.y, rawDz / rawDLen, steer);
      this.distantDir.normalize();
    }
    const effectiveStorm = isDryDistant
      ? weather.stormIntensity * 0.22
      : Math.max(this.lastRegime.stormFactor, weather.stormIntensity);
    const cloudFlash = clamp(weather.lightningFlash, 0, 1);
    const isDistantFlash = weather.lightningIsDistant ? 1 : 0;

    if (this.simTime - this.lastLightUpdateT >= this.qualityCfg.lightUpdateIntervalS) {
      this.targetLight = computeCloudLighting(
        cel,
        horizonHexOverride ?? pal.horizon,
        effectiveStorm,
        weather.cloudCoverage,
        snowShare,
        twilight,
      );
      this.lastLightUpdateT = this.simTime;
    }
    const smoothAlpha = dt > 0 ? clamp(dt * 4.5, 0.04, 1) : 1;
    this.smoothedLight = lerpCloudLighting(this.smoothedLight, this.targetLight, smoothAlpha);
    const L = this.smoothedLight;

    this.lastImmersion = evaluateCloudImmersion(
      cameraPos,
      this.anchors,
      weather.cloudOffsetX,
      weather.cloudOffsetZ,
      baseElevM,
      this.lastRegime,
      this.simTime,
      CLOUD_DOMAIN_M,
    );

    // Sync puff uniforms
    const pu = this.puffMat.uniforms;
    pu.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z).normalize();
    pu.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    pu.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    pu.uBaseColor.value.setRGB(L.base.r, L.base.g, L.base.b);
    pu.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    pu.uUnderlitColor.value.setRGB(L.underlit.r, L.underlit.g, L.underlit.b);
    pu.uTopShadowColor.value.setRGB(L.topShadow.r, L.topShadow.g, L.topShadow.b);
    pu.uHighLitColor.value.setRGB(L.highLit.r, L.highLit.g, L.highLit.b);
    pu.uHighShadowColor.value.setRGB(L.highShadow.r, L.highShadow.g, L.highShadow.b);
    pu.uRimStrength.value = L.rimStrength;
    pu.uUnderlightStrength.value = L.underlightStrength;
    pu.uTwilightFactor.value = L.twilightFactor;
    pu.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    pu.uCamPos.value.copy(cameraPos);
    pu.uWindOffset.value.set(weather.cloudOffsetX, weather.cloudOffsetZ);
    pu.uTime.value = this.simTime;
    pu.uKeepRatio.value = Math.max(0.52, this.qualityCfg.puffDetailRatio);
    pu.uDistantStormAmt.value = distantBankAmt;
    pu.uDistantStormDir.value.copy(this.distantDir);
    pu.uCloudFlash.value = cloudFlash;
    pu.uLightningIsDistant.value = isDistantFlash;
    pu.uOvercastAmt.value = overcastAmt;

    // Sync impostor uniforms
    const iu = this.impostorMat.uniforms;
    iu.uKeyDir.value.copy(pu.uKeyDir.value);
    iu.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    iu.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    iu.uBaseColor.value.setRGB(L.base.r, L.base.g, L.base.b);
    iu.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    iu.uUnderlitColor.value.setRGB(L.underlit.r, L.underlit.g, L.underlit.b);
    iu.uTopShadowColor.value.setRGB(L.topShadow.r, L.topShadow.g, L.topShadow.b);
    iu.uRimStrength.value = L.rimStrength;
    iu.uUnderlightStrength.value = L.underlightStrength;
    iu.uTwilightFactor.value = L.twilightFactor;
    iu.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    iu.uCamPos.value.copy(cameraPos);
    iu.uDistantStormAmt.value = distantBankAmt;
    iu.uDistantStormDir.value.copy(this.distantDir);
    iu.uCloudFlash.value = cloudFlash;
    iu.uLightningIsDistant.value = isDistantFlash;
    iu.uOvercastAmt.value = overcastAmt;

    // Sync rolling stratocumulus / twilight cloud-bars / sea-of-clouds deck
    const shapes = twilight?.cloudShapes;
    const stratoBarMix = shapes ? shapes.stratoBars : 0.25;
    const deckTwilightBoost = L.twilightFactor * stratoBarMix * 0.34;
    const deckOpFromAbove = this.qualityCfg.showSeaOfClouds ? this.lastImmersion.seaAboveFactor : 0;
    const deckOpFromBelow =
      this.qualityCfg.showStratocumulusDeck
        ? Math.max(
            clamp((this.lastRegime.weights.stratocumulus - 0.30) * 1.15 + deckTwilightBoost, 0, 0.78),
            smoothstep(0.05, 0.55, overcastAmt) * 0.99,
          )
        : smoothstep(0.08, 0.65, overcastAmt) * 0.95;
    const isAbove = cameraPos.y > baseElevM + 1950 ? 1 : 0;
    const deckOp = Math.max(deckOpFromAbove, deckOpFromBelow * (1 - isAbove * 0.25));
    const du = this.deckMat.uniforms;
    du.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000064 * 0.92) % 1,
      (weather.cloudOffsetZ * 0.000064 * 0.92) % 1,
    );
    du.uCoverage.value = clamp(
      lerp(weather.cloudCoverage * 0.9 + this.lastImmersion.seaAboveFactor * 0.16 + deckTwilightBoost * 0.35, 1.0, overcastAmt),
      0,
      1,
    );
    du.uOpacity.value = deckOp;
    du.uIsAbove.value = isAbove;
    du.uBarMix.value = stratoBarMix;
    du.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    du.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    du.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    du.uBaseColor.value.setRGB(L.base.r, L.base.g, L.base.b);
    du.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    du.uUnderlitColor.value.setRGB(L.underlit.r, L.underlit.g, L.underlit.b);
    du.uRimStrength.value = L.rimStrength;
    du.uUnderlightStrength.value = L.underlightStrength;
    du.uTwilightFactor.value = L.twilightFactor;
    du.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    du.uCamPos.value.copy(cameraPos);
    du.uDistantStormAmt.value = distantBankAmt;
    du.uDistantStormDir.value.copy(this.distantDir);
    du.uCloudFlash.value = cloudFlash;
    du.uLightningIsDistant.value = isDistantFlash;
    du.uOvercastAmt.value = overcastAmt;

    // Sync mid-altitude Altocumulus / Mackerel-Sky sheet (4.25 km)
    const cirrusVis = 1 - smoothstep(0.35, 0.85, overcastAmt);
    const mackW = shapes ? shapes.mackerelLayer : 0.25;
    const lentW = shapes ? shapes.lenticularVeil : 0.25;
    const altoCov = clamp(this.lastRegime.weights.altocumulus * 0.78 + mackW * 0.24, 0, 0.90);
    const altoOp = clamp((0.20 + mackW * 0.44 + lentW * 0.22) * (0.55 + L.twilightFactor * 0.55), 0, 0.72) * cirrusVis;
    const au = this.altoDeckMat.uniforms;
    au.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000084 * 1.15 + 0.19) % 1,
      (weather.cloudOffsetZ * 0.000084 * 1.15 + 0.43) % 1,
    );
    au.uCoverage.value = altoCov;
    au.uOpacity.value = altoOp;
    au.uChannelWeights.value.set(0.14, 0.25 + mackW * 0.95, 0.18 + lentW * 0.65);
    au.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    au.uLitColor.value.setRGB(L.highLit.r, L.highLit.g, L.highLit.b);
    au.uShadowColor.value.setRGB(L.highShadow.r, L.highShadow.g, L.highShadow.b);
    au.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    au.uRimStrength.value = L.rimStrength;
    au.uTwilightFactor.value = L.twilightFactor;
    au.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    au.uCamPos.value.copy(cameraPos);

    // Sync cirrus streak layers (6.8 km and 8.8 km)
    const cirrusW = this.lastRegime.weights.cirrus;
    const sweepW = shapes ? shapes.sweepingCirrus : 0.55;
    const cLow = this.cirrusLowMat.uniforms;
    cLow.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000072 * 1.35) % 1,
      (weather.cloudOffsetZ * 0.000072 * 1.35) % 1,
    );
    cLow.uCoverage.value = Math.min(0.88, cirrusW * 0.95 + 0.08);
    cLow.uOpacity.value = clamp(0.42 + sweepW * 0.24, 0.28, 0.68) * cirrusVis;
    cLow.uChannelWeights.value.set(0.40 + sweepW * 0.75, 0.15 + mackW * 0.35, 0.18 + lentW * 0.45);
    cLow.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    cLow.uLitColor.value.setRGB(L.highLit.r, L.highLit.g, L.highLit.b);
    cLow.uShadowColor.value.setRGB(L.highShadow.r, L.highShadow.g, L.highShadow.b);
    cLow.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    cLow.uRimStrength.value = L.rimStrength;
    cLow.uTwilightFactor.value = L.twilightFactor;
    cLow.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    cLow.uCamPos.value.copy(cameraPos);

    const cHigh = this.cirrusHighMat.uniforms;
    cHigh.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000048 * 1.65 + 0.37) % 1,
      (weather.cloudOffsetZ * 0.000048 * 1.65 + 0.53) % 1,
    );
    cHigh.uCoverage.value = Math.min(0.82, cirrusW * 0.88 + 0.06);
    cHigh.uOpacity.value = clamp(0.34 + lentW * 0.26, 0.24, 0.62) * cirrusVis;
    cHigh.uChannelWeights.value.set(0.35 + sweepW * 0.55, 0.10 + mackW * 0.25, 0.30 + lentW * 0.75);
    cHigh.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    cHigh.uLitColor.value.setRGB(L.highLit.r, L.highLit.g, L.highLit.b);
    cHigh.uShadowColor.value.setRGB(L.highShadow.r, L.highShadow.g, L.highShadow.b);
    cHigh.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    cHigh.uRimStrength.value = L.rimStrength;
    cHigh.uTwilightFactor.value = L.twilightFactor;
    cHigh.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    cHigh.uCamPos.value.copy(cameraPos);

    this.updateSunRays(cameraPos, cel, L);
    if (cameraQuat) {
      this.updateWisps(cameraPos, cameraQuat, this.lastImmersion, L);
    }
  }

  getAnchorCount(): number {
    return this.anchors.length;
  }

  getPuffCount(): number {
    return this.activePuffCount;
  }

  dispose(): void {
    this.worldGroup.parent?.remove(this.worldGroup);
    this.puffMesh.geometry.dispose();
    this.puffMat.dispose();
    this.impostorMesh.geometry.dispose();
    this.impostorMat.dispose();
    this.deckMesh.geometry.dispose();
    this.deckMat.dispose();
    this.altoDeckMesh.geometry.dispose();
    this.altoDeckMat.dispose();
    this.cirrusLowMesh.geometry.dispose();
    this.cirrusLowMat.dispose();
    this.cirrusHighMesh.geometry.dispose();
    this.cirrusHighMat.dispose();
    if (this.rays.length > 0) this.rays[0].mesh.geometry.dispose();
    this.rayMat.dispose();
    if (this.wisps.length > 0) this.wisps[0].mesh.geometry.dispose();
    this.wispMat.dispose();
    this.shadowNoiseTex.dispose();
    this.puffSurfaceTex.dispose();
    this.impostorTex.dispose();
    this.cirrusTex.dispose();
    this.deckTex.dispose();
    this.wispTex.dispose();
  }
}
