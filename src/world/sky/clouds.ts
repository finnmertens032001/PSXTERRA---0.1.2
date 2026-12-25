/**
 * World-anchored 3D PS1 cloud system:
 * - Stage 1: world-anchored drift, altitude bands 0.2–10 km above local ground.
 * - Stage 2: stratus, stratocumulus, fair-weather cumulus, towering cauliflower
 *   cumulus, altocumulus, cirrus streaks, cumulonimbus anvil stacks with
 *   irregular placement, slow grow/morph/dissolve lifecycle, and
 *   season/weather/time regimes (including clear-sky days).
 * - Stage 3: quantized PS1 lit/shaded/base bands driven by sun/moon direction
 *   (noon white/blue-grey, golden hour gold/orange, sunset pink/purple/peach,
 *   blue hour violet, night dim blue-grey + silver moon rims), backlit glow,
 *   cheap radial sun-ray shafts, and clean occlusion of stars/moon behind clouds.
 * - Stage 4: close-range Bayer near-fade (no hard clipping), drifting wisp
 *   sprites when flying into/through clouds, whiteout tint output, and a
 *   world-anchored rolling "sea of clouds" deck when flying high above.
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
attribute vec4 aPuffAnim;      // x: tile index (0..3), y: morph phase, z: lodRank (0..1), w: overlapRank (0..1)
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

void main() {
  // Wrap cloud anchor seamlessly on GPU so wind drift costs ZERO CPU buffer uploads
  vec2 drifted = aAnchorBase.xz + uWindOffset * aCloudMeta.x;
  vec2 wrappedXZ = mod(mod(drifted + uHalfDomain, uDomain) + uDomain, uDomain) - uHalfDomain;
  vec3 anchorWorld = vec3(wrappedXZ.x, aAnchorBase.y, wrappedXZ.y);
  vec3 puffCenter = anchorWorld + aLocalOffset;

  vec3 toCamVec = uCamPos - puffCenter;
  float distSq = dot(toCamVec, toCamVec);
  float distXZ = length(toCamVec.xz);

  // Distance thinning: drop secondary puffs smoothly with distance and Cloud Quality
  float distFrac = clamp(distXZ / max(1.0, uNearEnd), 0.0, 1.0);
  float keepCut = uKeepRatio * mix(1.0, 0.44, distFrac);
  float lodKeep = 1.0 - smoothstep(keepCut, keepCut + 0.18, aPuffAnim.z);
  // Complementary dither fade out into distant impostor band
  float impFade = 1.0 - smoothstep(uImpostorStart, uNearEnd, distXZ);

  float lifeVis = clamp(aCloudMeta.y, 0.0, 1.0);
  if (lodKeep * impFade * lifeVis < 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAtlasUv = vec2(0.0);
    vMassNormal = vec3(0.0, 1.0, 0.0);
    vMassHeight01 = 0.5;
    vWorldPos = puffCenter;
    vFadeKeep = 0.0;
    return;
  }

  float dist3D = sqrt(max(0.0001, distSq));
  // Overlap cap when camera flies inside or very close to the cloud (protects fillrate)
  float insideNear = 1.0 - smoothstep(85.0, 280.0, dist3D);
  float overlapKeep = mix(1.0, step(aPuffAnim.w, 0.42), insideNear);
  // Close-camera dither fade (prevents blinding flat planes when inside a cloud)
  float closeFade = smoothstep(60.0, 155.0, dist3D);

  float keep = lodKeep * overlapKeep * closeFade * impFade * lifeVis;
  vFadeKeep = keep;

  if (keep < 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAtlasUv = vec2(0.0);
    vMassNormal = vec3(0.0, 1.0, 0.0);
    vMassHeight01 = 0.5;
    vWorldPos = puffCenter;
    return;
  }

  // Slow organic morphing, gentle drift, and subtle rotation
  float phase = aPuffAnim.y;
  float ang = uTime * 0.16 + phase * 6.2831853;
  float s = sin(ang);
  float c = cos(ang);
  float breathe = 1.0 + s * 0.06;
  puffCenter += vec3(s * 11.0, c * 5.0, (s - c) * 7.5);

  float rot = aPuffMeta.z + c * 0.12;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 localQ = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);
  float sizeX = aPuffMeta.x * breathe;
  float sizeY = aPuffMeta.x * aPuffMeta.y * breathe;

  // Spherical camera-facing billboard (works from above, below, or inside — no flat cards)
  vec3 toCam = toCamVec / dist3D;
  vec3 refUp = abs(toCam.y) > 0.94 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(refUp, toCam));
  vec3 up = cross(toCam, right);

  vec3 worldPos = puffCenter + right * (localQ.x * sizeX) + up * (localQ.y * sizeY);
  vWorldPos = worldPos;

  // Light the cloud as ONE unified mass using the smooth ellipsoid normal of the whole cluster
  vec3 normPos = vec3(
    aLocalOffset.x / max(1.0, aMassExtent.x),
    (aLocalOffset.y - aMassExtent.y * 0.42) / max(1.0, aMassExtent.y * 0.62),
    aLocalOffset.z / max(1.0, aMassExtent.z)
  );
  float approxY = worldPos.y - anchorWorld.y;
  vMassHeight01 = clamp(approxY / max(1.0, aMassExtent.y), 0.0, 1.0);
  vMassNormal = normalize(normPos + vec3(0.0, (worldPos.y - puffCenter.y) / max(1.0, aMassExtent.y) * 0.55, 0.0));

  // Map quad UV (0..1) into one of the 4 atlas tiles (2x2) with safe inset
  float tileIdx = floor(aPuffAnim.x + 0.5);
  float tx = mod(tileIdx, 2.0);
  float ty = floor(tileIdx * 0.5);
  vec2 tileOrigin = vec2(tx, ty) * 0.5;
  vAtlasUv = tileOrigin + (uv * 0.49 + 0.005);

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const PUFF_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uPuffAtlas;
uniform vec3 uKeyDir; // pre-normalized on CPU
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uBaseColor;
uniform vec3 uRimColor;
uniform float uRimStrength;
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
${BAYER4_GLSL}

void main() {
  if (vFadeKeep < 0.015) discard;

  vec4 tex = texture2D(uPuffAtlas, vAtlasUv);
  if (tex.r < 0.03) discard;

  // Screen-pixel-aligned branchless Bayer 4x4 ordered dither (no sparkling/crawling)
  float b = bayer4(gl_FragCoord.xy);
  float rimDom = max(abs(vWorldPos.x), abs(vWorldPos.z)) / max(1.0, uHalfDomain);
  float domFade = 1.0 - smoothstep(0.84, 0.99, rimDom);
  float density = tex.r * vFadeKeep * domFade;

  // Ordered Bayer cutout: solid dense middle -> scattered PS1 dots at edges -> 0 outside
  if ((density + b * 0.48) < 0.34) discard;

  vec3 n = normalize(vMassNormal);
  vec3 toCamVec = uCamPos - vWorldPos;
  float dist3D = length(toCamVec);
  vec3 vDir = dist3D > 0.001 ? toCamVec / dist3D : vec3(0.0, 1.0, 0.0);

  // One-mass shading: bright sun side, cool shaded side, darker flat underside (deepened under overcast)
  float ndotl = dot(n, uKeyDir) * 0.5 + 0.5;
  float rawShade = clamp(ndotl * 0.52 + vMassHeight01 * 0.48, 0.0, 1.0) * tex.g;
  rawShade *= mix(1.0, 0.72 + vMassHeight01 * 0.28, uOvercastAmt);
  float shade = floor(clamp(rawShade + b * 0.14, 0.0, 1.0) * 4.0 + 0.5) * 0.25;

  vec3 col = mix(uBaseColor, uShadowColor, smoothstep(0.0, 0.46, shade));
  col = mix(col, uLitColor, smoothstep(0.42, 0.92, shade));

  // Soft backlit silver/gold glow focused toward the active sun/moon side (not washing out the whole sky)
  float bs1 = max(dot(-vDir, uKeyDir), 0.0);
  float bs2 = bs1 * bs1;
  float crownMask = smoothstep(0.28, 0.92, vMassHeight01) * smoothstep(0.18, 0.88, ndotl);
  float rimAmt = clamp(crownMask * (0.08 + bs2 * bs2 * 0.92) * uRimStrength, 0.0, 0.72);
  rimAmt = floor(clamp(rimAmt + b * 0.10, 0.0, 1.0) * 3.0 + 0.5) * 0.3333;
  col = mix(col, uRimColor, rimAmt * 0.62);

  // Distant stormcloud bank (dark slate anvil tint far away toward thunder)
  vec2 toWorldXZ = vWorldPos.xz - uCamPos.xz;
  float distXZ = length(toWorldXZ);
  float dirDot = distXZ > 1.0 ? dot(toWorldXZ / distXZ, uDistantStormDir) : 0.0;
  float bankDir = smoothstep(0.10, 0.78, dirDot);
  float bankDist = smoothstep(3200.0, 12500.0, distXZ);
  float bankMask = bankDir * bankDist * uDistantStormAmt;
  if (bankMask > 0.01) {
    float bStep = floor(clamp(bankMask + b * 0.14, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    vec3 stormBankCol = mix(vec3(0.055, 0.068, 0.105), vec3(0.16, 0.18, 0.24), shade);
    col = mix(col, stormBankCol, bStep * 0.86);
  }

  // Lightning flash inside distant anvil bank or across overhead storm cloud bellies
  if (uCloudFlash > 0.01) {
    float belly = 1.0 - smoothstep(0.18, 0.86, vMassHeight01);
    float fMask = uLightningIsDistant > 0.5
      ? bankDir * bankDist * (0.45 + belly * 0.55)
      : (0.35 + belly * 0.65);
    float fAmt = floor(clamp(uCloudFlash * fMask + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, vec3(0.76, 0.84, 1.0), fAmt * (uLightningIsDistant > 0.5 ? 0.58 : 0.48));
  }

  // Match distant horizon fog color smoothly
  float hFog = smoothstep(5500.0, 18500.0, dist3D);
  col = mix(col, uFogColor, hFog * (0.58 - bankMask * 0.22));

  gl_FragColor = vec4(col, 1.0);
}
`;

const IMPOSTOR_VERT = /* glsl */ `
attribute float aShadeBias;
varying vec3 vWorldPos;
varying vec2 vUv;
varying float vShadeBias;

void main() {
  vUv = uv;
  vShadeBias = aShadeBias;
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
uniform float uRimStrength;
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
varying vec2 vUv;
varying float vShadeBias;
${BAYER4_GLSL}

void main() {
  float b = bayer4(gl_FragCoord.xy);
  vec3 toCam = uCamPos - vWorldPos;
  float dist3D = length(toCam);
  float distXZ = length(toCam.xz);
  // Complementary Bayer dither in where 3D puffs fade out
  float inFade = smoothstep(uImpostorStart, uNearEnd, distXZ);
  float outFade = 1.0 - smoothstep(uImpostorEnd * 0.75, uImpostorEnd, distXZ);
  float rimDom = max(abs(vWorldPos.x), abs(vWorldPos.z)) / max(1.0, uHalfDomain);
  float edgeFade = 1.0 - smoothstep(0.84, 0.99, rimDom);
  float vis = inFade * outFade * edgeFade;
  if (vis < 0.02 || (b + 0.5) > vis) discard;

  vec4 tex = texture2D(uImpostorTex, vUv);
  if (tex.a < 0.5) discard;

  float rawImp = tex.r + vShadeBias + b * 0.12;
  rawImp *= mix(1.0, 0.78, uOvercastAmt);
  float shade = clamp(rawImp, 0.0, 1.0);
  shade = floor(shade * 3.0 + 0.5) / 3.0;
  vec3 col = mix(uBaseColor, uShadowColor, smoothstep(0.0, 0.45, shade));
  col = mix(col, uLitColor, smoothstep(0.42, 0.92, shade));

  // Backlit rim glow on upper-edge pixels baked in green channel
  vec3 vDir = dist3D > 0.001 ? toCam / dist3D : vec3(0.0, 1.0, 0.0);
  float fwdScatter = pow(max(dot(-vDir, normalize(uKeyDir)), 0.0), 5.0);
  float rim = tex.g * uRimStrength * (0.08 + fwdScatter * 0.96);
  col = mix(col, uRimColor, clamp(rim * 0.7, 0.0, 0.7));

  // Distant brooding stormcloud bank in the thunder direction (authentic PS1 Bayer stepped darkening)
  vec2 toWorldXZ = vWorldPos.xz - uCamPos.xz;
  float dirDot = distXZ > 1.0 ? dot(toWorldXZ / distXZ, uDistantStormDir) : 0.0;
  float bankDir = smoothstep(0.08, 0.76, dirDot);
  float bankDist = smoothstep(3200.0, 12500.0, distXZ);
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

  float hFog = smoothstep(7500.0, 23000.0, dist3D);
  col = mix(col, uFogColor, hFog * (0.68 - bankMask * 0.24));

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
uniform vec3 uKeyDir;
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform vec3 uFogColor;
uniform vec3 uCamPos;
uniform float uOpacity;
varying vec3 vWorldPos;
${BAYER4_GLSL}

void main() {
  float b = bayer4(gl_FragCoord.xy);
  // Sample strictly from world XZ + wind offset so cirrus stays anchored in world space
  vec2 uv = vWorldPos.xz * uScale + uWindOffset;
  float d = texture2D(uCirrusTex, uv).r;
  float thresh = mix(0.76, 0.32, clamp(uCoverage, 0.0, 1.0));
  float alpha = smoothstep(thresh, thresh + 0.24, d);
  if (alpha < 0.04) discard;
  // Ordered dither cutout for crisp PS1 look & clean occlusion of stars/moon behind streaks
  float dAlpha = alpha * uOpacity;
  if (dAlpha + b * 0.18 < 0.20) discard;

  vec3 toCam = uCamPos - vWorldPos;
  float distXZ = length(toCam.xz);
  float rimFade = 1.0 - smoothstep(14000.0, 28500.0, distXZ);
  if (rimFade < 0.02) discard;

  float shade = floor(clamp(d + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
  vec3 col = mix(uShadowColor, uLitColor, shade);

  // Subtle sun/moon backlit sheen along wispy cirrus streaks
  vec3 vDir = normalize(vWorldPos - uCamPos);
  float sheen = pow(max(dot(vDir, normalize(uKeyDir)), 0.0), 6.0) * uRimStrength;
  col = mix(col, uRimColor, clamp(sheen * 0.65, 0.0, 0.65));

  col = mix(uFogColor, col, clamp(rimFade * 1.35, 0.0, 1.0));
  // Smoothly ramp into opaque dithered cutout at dense core so stars/moon stay occluded without contour lines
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
uniform vec3 uKeyDir;
uniform vec3 uLitColor;
uniform vec3 uShadowColor;
uniform vec3 uBaseColor;
uniform vec3 uRimColor;
uniform float uRimStrength;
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
  float d1 = texture2D(uDeckTex, uv).r;
  float d2 = texture2D(uDeckTex, uv * 0.43 + vec2(0.31, 0.17)).r;
  float d3 = texture2D(uDeckTex, uv * 1.65 - vec2(0.19, 0.41)).r;
  float d4 = texture2D(uDeckTex, uv * 3.10 + vec2(0.67, 0.29)).r;
  float dBase = d1 * 0.50 + d2 * 0.26 + d3 * 0.16 + d4 * 0.08;
  // Boost continuous density under overcast so heavy rain seals the sky without blue gaps
  float d = mix(dBase, 0.44 + dBase * 0.56, uOvercastAmt);

  vec2 toWorldXZ = vWorldPos.xz - uCamPos.xz;
  float distXZ = length(toWorldXZ);
  float dirDot = distXZ > 1.0 ? dot(toWorldXZ / distXZ, uDistantStormDir) : 0.0;
  float bankDir = smoothstep(0.12, 0.74, dirDot);
  float bankDist = smoothstep(4200.0, 12800.0, distXZ);
  float bankMask = bankDir * bankDist * uDistantStormAmt;

  float effCov = clamp(max(uCoverage, bankMask * 0.96), 0.0, 1.0);
  float thresh = mix(mix(0.68, 0.14, effCov), 0.01, uOvercastAmt * 0.94);
  float mask = smoothstep(thresh, thresh + mix(0.24, 0.14, uOvercastAmt), d);
  // Wide world horizon fade; overcast deck reaches closer to horizon before dissolving into fog
  float horizonFade = 1.0 - smoothstep(mix(14000.0, 19500.0, uOvercastAmt), 29000.0, distXZ);
  // Softly dissolve right underneath the camera when passing through the deck plane
  float altGap = abs(uCamPos.y - vWorldPos.y);
  float nearAltFade = smoothstep(45.0, 280.0, altGap);
  float effOp = max(uOpacity, bankMask * 0.94);
  float alpha = mask * effOp * horizonFade * nearAltFade;
  float solidOvercast = smoothstep(0.76, 0.92, alpha);
  if (solidOvercast < 0.5 && (alpha < 0.04 || (b + 0.5) > alpha * 1.18)) discard;

  // Approximate mound & thick rolling cloud-belly lighting from multi-octave noise + derivative
  vec2 sunStep = normalize(uKeyDir.xz + vec2(0.001)) * 0.012;
  float dSun = texture2D(uDeckTex, uv + sunStep).r;
  float slopeLit = clamp((dBase - dSun) * 2.8 + 0.5, 0.0, 1.0);
  float belowBillow = clamp(d2 * 0.45 + d1 * 0.35 + slopeLit * 0.20, 0.0, 1.0);
  float shade = mix(belowBillow, slopeLit * 0.55 + dBase * 0.45, uIsAbove);
  shade = floor(clamp(shade + b * 0.13, 0.0, 1.0) * 5.0 + 0.5) / 5.0;

  // From above: bright sunlit rolling tops & cool troughs ("sea of clouds").
  // From below: richly sculpted heavy rain-cloud bellies (deep dark troughs -> brooding mid slate).
  vec3 deepBelly = uBaseColor * mix(1.0, 0.72, uOvercastAmt);
  vec3 belowCol = mix(deepBelly, uShadowColor, smoothstep(0.08, 0.92, shade) * mix(0.85, 0.96, uOvercastAmt));
  vec3 aboveCol = mix(uShadowColor, uLitColor, smoothstep(0.18, 0.88, shade));
  vec3 col = mix(belowCol, aboveCol, uIsAbove);

  // Dark brooding stormcloud bank on the far horizon during distant thunder (no rain overhead)
  if (bankMask > 0.01) {
    float bStep = floor(clamp(bankMask + b * 0.14, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    vec3 bankCol = mix(vec3(0.045, 0.056, 0.090), vec3(0.14, 0.16, 0.22), shade);
    col = mix(col, bankCol, bStep * 0.90);
  }

  vec3 vDir = normalize(vWorldPos - uCamPos);
  float sheen = pow(max(dot(vDir, normalize(uKeyDir)), 0.0), 5.0) * uRimStrength * (1.0 - bankMask * 0.85);
  col = mix(col, uRimColor, clamp(sheen * 0.48, 0.0, 0.48));

  // Stepped PS1 sheet-lightning glow pulsing inside distant storm bank or overhead storm bellies
  if (uCloudFlash > 0.01) {
    float fMask = uLightningIsDistant > 0.5 ? bankDir * bankDist : (0.55 + (1.0 - shade) * 0.45);
    float fAmt = floor(clamp(uCloudFlash * fMask + b * 0.12, 0.0, 1.0) * 3.0 + 0.5) / 3.0;
    col = mix(col, vec3(0.76, 0.84, 1.0), fAmt * (uLightningIsDistant > 0.5 ? 0.62 : 0.46));
  }

  float fogMix = smoothstep(8000.0, 27000.0, distXZ);
  col = mix(col, uFogColor, fogMix * (0.78 - bankMask * 0.26));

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
  // Radial spoke pattern anchored around bottom center -> sunward fan
  float along = 1.0 - vUv.y;
  float across = abs(vUv.x - 0.5) * 2.0;
  float taper = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.08, vUv.y);
  float widthFade = 1.0 - smoothstep(0.1, 0.95, across);
  float shimmer = 0.78 + 0.22 * sin(vUv.x * 16.0 + uTime * 0.35);
  float alpha = taper * widthFade * along * shimmer * uStrength * 0.32;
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

const MAX_ACTIVE_PUFFS = 780;
const PUFF_BUDGET_LOW = 260;
const PUFF_BUDGET_MEDIUM = 460;
const PUFF_BUDGET_HIGH = 760;

/**
 * Corner-trimmed octagon billboard geometry: removes ~19% of dead transparent
 * square-corner pixels while keeping the entire 2px-padded puff blob inside.
 */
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
    0, 1, 2,
    0, 2, 3,
    0, 3, 4,
    0, 4, 5,
    0, 5, 6,
    0, 6, 7,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/**
 * Generates overlapping soft PS1 smoke-particle puffs tuned per cloud kind:
 * tight puff counts keep silhouettes rich while slashing GPU overdraw.
 */
function buildCloudSmokePuffs(anchor: WorldCloudAnchor): SmokePuffInstance[] {
  const puffs: SmokePuffInstance[] = [];
  const r = anchor.radiusM;
  const h = Math.max(140, anchor.topY - anchor.baseY);
  const seed = anchor.id * 197 + 31;

  const pushPuff = (
    ox: number, oy: number, oz: number,
    size: number, aspectY: number, i: number, salt: number, lodRank: number,
  ) => {
    puffs.push({
      ox, oy, oz, size, aspectY,
      rot: hash1D(i, seed + salt) * Math.PI * 2,
      tileIdx: Math.floor(hash1D(i, seed + salt + 7) * 4) % 4,
      morphPhase: hash1D(i, seed + salt + 13),
      lodRank: clamp(lodRank, 0, 1),
      overlapRank: hash1D(i, seed + salt + 23),
    });
  };

  if (anchor.kind === 'stratus') {
    const count = 12;
    for (let i = 0; i < count; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.7;
      const d = Math.sqrt((i + 0.25) / count) * r * 0.96;
      pushPuff(
        Math.cos(a) * d,
        h * (0.28 + hash1D(i, seed + 17) * 0.36),
        Math.sin(a) * d * (0.72 + hash1D(i, seed + 23) * 0.36),
        r * (0.36 + hash1D(i, seed + 31) * 0.18),
        0.52 + hash1D(i, seed + 41) * 0.18,
        i, 53, i < 5 ? 0.08 + i * 0.06 : 0.42 + (i - 5) * 0.08,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'altocumulus') {
    const count = 12;
    for (let i = 0; i < count; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 11) - 0.5) * 0.8;
      const d = Math.sqrt((i + 0.2) / count) * r * 0.92;
      pushPuff(
        Math.cos(a) * d,
        h * (0.22 + hash1D(i, seed + 19) * 0.44),
        Math.sin(a) * d * (0.8 + hash1D(i, seed + 29) * 0.3),
        r * (0.28 + hash1D(i, seed + 37) * 0.14),
        0.64 + hash1D(i, seed + 43) * 0.20,
        i, 61, i < 5 ? 0.06 + i * 0.07 : 0.44 + (i - 5) * 0.08,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'stratocumulus') {
    const count = 16;
    for (let i = 0; i < count; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.65;
      const d = Math.sqrt((i + 0.3) / count) * r * 0.95;
      pushPuff(
        Math.cos(a) * d,
        h * (0.16 + hash1D(i, seed + 17) * 0.42),
        Math.sin(a) * d * (0.80 + hash1D(i, seed + 23) * 0.32),
        r * (0.32 + hash1D(i, seed + 31) * 0.16),
        0.68 + hash1D(i, seed + 41) * 0.20,
        i, 71, i < 6 ? 0.05 + i * 0.06 : 0.40 + (i - 6) * 0.06,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'cumulus_tower') {
    // Wide flat base + towering cauliflower column
    for (let i = 0; i < 8; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.6;
      const d = Math.sqrt((i + 0.2) / 8) * r * 0.88;
      pushPuff(
        Math.cos(a) * d, h * (0.08 + hash1D(i, seed + 17) * 0.12), Math.sin(a) * d,
        r * (0.38 + hash1D(i, seed + 31) * 0.16), 0.72 + hash1D(i, seed + 41) * 0.2,
        i, 83, i < 4 ? 0.05 + i * 0.06 : 0.48 + (i - 4) * 0.11,
      );
    }
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const a = i * 2.3999632 + 1.0 + (hash1D(i, seed + 109) - 0.5) * 0.75;
      const d = r * (0.12 + hash1D(i, seed + 127) * (0.48 - t * 0.20));
      pushPuff(
        Math.cos(a) * d, h * (0.24 + t * 0.52), Math.sin(a) * d,
        r * (0.34 - t * 0.06 + hash1D(i, seed + 149) * 0.14), 0.90 + hash1D(i, seed + 157) * 0.22,
        i, 163, i % 2 === 0 ? 0.04 + t * 0.28 : 0.45 + t * 0.45,
      );
    }
    for (let i = 0; i < 8; i++) {
      const a = hash1D(i, seed + 223) * Math.PI * 2;
      const d = hash1D(i, seed + 229) * r * 0.28;
      pushPuff(
        Math.cos(a) * d, h * (0.76 + (i / 8) * 0.20), Math.sin(a) * d,
        r * (0.26 + (1 - i / 8) * 0.14), 0.96 + hash1D(i, seed + 281) * 0.18,
        i, 293, i < 3 ? 0.06 + i * 0.08 : 0.42 + (i - 3) * 0.11,
      );
    }
    return puffs;
  }

  if (anchor.kind === 'cumulonimbus') {
    // Broad storm base + rising column + spreading anvil crown
    for (let i = 0; i < 10; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.6;
      const d = Math.sqrt((i + 0.2) / 10) * r * 0.94;
      pushPuff(
        Math.cos(a) * d, h * (0.06 + hash1D(i, seed + 17) * 0.10), Math.sin(a) * d,
        r * (0.42 + hash1D(i, seed + 31) * 0.16), 0.68 + hash1D(i, seed + 41) * 0.16,
        i, 89, i < 4 ? 0.05 + i * 0.06 : 0.46 + (i - 4) * 0.08,
      );
    }
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const a = i * 2.3999632 + 0.8 + (hash1D(i, seed + 109) - 0.5) * 0.7;
      const d = r * (0.08 + hash1D(i, seed + 127) * 0.36);
      pushPuff(
        Math.cos(a) * d, h * (0.20 + t * 0.58), Math.sin(a) * d,
        r * (0.36 + hash1D(i, seed + 149) * 0.14), 0.92 + hash1D(i, seed + 157) * 0.20,
        i, 173, i % 2 === 0 ? 0.05 + t * 0.26 : 0.44 + t * 0.48,
      );
    }
    for (let i = 0; i < 12; i++) {
      const a = i * 2.3999632 + (hash1D(i, seed + 251) - 0.5) * 0.6;
      const d = Math.sqrt((i + 0.25) / 12) * r * 1.18;
      pushPuff(
        Math.cos(a) * d, h * (0.82 + hash1D(i, seed + 263) * 0.14), Math.sin(a) * d,
        r * (0.42 + hash1D(i, seed + 271) * 0.18), 0.52 + hash1D(i, seed + 281) * 0.14,
        i, 307, i < 5 ? 0.05 + i * 0.06 : 0.42 + (i - 5) * 0.08,
      );
    }
    return puffs;
  }

  // Fair-weather cumulus: crisp flat skirt + dense mid billows + asymmetric crowns (22 puffs)
  for (let i = 0; i < 8; i++) {
    const a = i * 2.3999632 + (hash1D(i, seed + 7) - 0.5) * 0.65;
    const d = Math.sqrt((i + 0.25) / 8) * r * 0.90;
    pushPuff(
      Math.cos(a) * d,
      h * (0.10 + hash1D(i, seed + 17) * 0.14),
      Math.sin(a) * d * (0.84 + hash1D(i, seed + 23) * 0.28),
      r * (0.36 + hash1D(i, seed + 31) * 0.16),
      0.72 + hash1D(i, seed + 41) * 0.22,
      i, 53, i < 4 ? 0.05 + i * 0.07 : 0.46 + (i - 4) * 0.12,
    );
  }
  for (let i = 0; i < 8; i++) {
    const a = i * 2.3999632 + 1.15 + (hash1D(i, seed + 109) - 0.5) * 0.7;
    const d = Math.sqrt((i + 0.2) / 8) * r * 0.64;
    pushPuff(
      Math.cos(a) * d,
      h * (0.34 + hash1D(i, seed + 127) * 0.26),
      Math.sin(a) * d * (0.82 + hash1D(i, seed + 137) * 0.26),
      r * (0.38 + hash1D(i, seed + 149) * 0.16),
      0.86 + hash1D(i, seed + 157) * 0.24,
      i, 173, i < 4 ? 0.04 + i * 0.07 : 0.44 + (i - 4) * 0.12,
    );
  }
  for (let i = 0; i < 6; i++) {
    const t = i < 3 ? 0 : 1;
    const ta = t * 2.2 + hash1D(t, seed + 223) * 0.9;
    const td = r * (0.14 + hash1D(t, seed + 229) * 0.26);
    const a = hash1D(i, seed + 251) * Math.PI * 2;
    const d = hash1D(i, seed + 263) * r * 0.22;
    pushPuff(
      Math.cos(ta) * td + Math.cos(a) * d,
      h * (0.62 + (i % 3) * (t === 0 ? 0.14 : 0.10)),
      Math.sin(ta) * td + Math.sin(a) * d,
      r * (0.28 + (1 - (i % 3) / 3) * 0.12 + hash1D(i, seed + 271) * 0.06),
      0.92 + hash1D(i, seed + 281) * 0.22,
      i, 307, i % 3 === 0 ? 0.06 + t * 0.1 : 0.46 + (i - 1) * 0.1,
    );
  }
  return puffs;
}

/** Builds a crossed 2-card impostor geometry (visible from any azimuth without CPU rotation). */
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
  private readonly cirrusLowMesh: THREE.Mesh;
  private readonly cirrusLowMat: THREE.ShaderMaterial;
  private readonly cirrusHighMesh: THREE.Mesh;
  private readonly cirrusHighMat: THREE.ShaderMaterial;

  // Stage 3: cheap radial sun-ray shafts
  private readonly rayGroup = new THREE.Group();
  private readonly rayMat: THREE.ShaderMaterial;
  private readonly rays: SunRayShaft[] = [];

  // Stage 4: close drifting cloud wisps (shown only while inside/skimming a cloud)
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
    this.cirrusTex = buildCirrusStreakTex(128);
    this.deckTex = buildStratocumulusDeckTex(128);
    this.wispTex = buildCloudWispTex(64);

    const layout = buildWorldCloudLayout(4111);
    this.anchors = layout.anchors;
    // Pre-generate PS1 smoke-puff clusters once for every world-anchored cloud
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

    // 1. Near camera-facing PS1 smoke-puff billboards (distance-culled, front-to-back sorted, octagon-trimmed)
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
        uRimStrength: { value: 0.4 },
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

    // 2. Far crossed-card impostors (cheap nearest-filtered cutouts with complementary dither fade)
    const impGeo = buildCrossImpostorGeometry();
    const impShades = new Float32Array(this.anchors.length);
    for (let i = 0; i < this.anchors.length; i++) {
      const k = this.anchors[i].kind;
      impShades[i] = k === 'cumulonimbus' ? -0.08 : k === 'cumulus_tower' ? 0.06 : 0.03;
    }
    impGeo.setAttribute('aShadeBias', new THREE.InstancedBufferAttribute(impShades, 1));

    this.impostorMat = new THREE.ShaderMaterial({
      uniforms: {
        uImpostorTex: { value: this.impostorTex },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x889fb8) },
        uBaseColor: { value: new THREE.Color(0x5b6e87) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uRimStrength: { value: 0.4 },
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

    // 3. World-anchored rolling Stratocumulus / Sea-of-Clouds deck (~1.9 km above local ground)
    const deckGeo = new THREE.PlaneGeometry(58000, 58000);
    deckGeo.rotateX(Math.PI * 0.5);
    this.deckMat = new THREE.ShaderMaterial({
      uniforms: {
        uDeckTex: { value: this.deckTex },
        uWindOffset: { value: new THREE.Vector2(0, 0) },
        uScale: { value: 0.000072 },
        uCoverage: { value: 0.4 },
        uOpacity: { value: 0 },
        uIsAbove: { value: 0 },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x9fb8d4) },
        uBaseColor: { value: new THREE.Color(0x637690) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uRimStrength: { value: 0.4 },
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

    // 4. World-anchored high Cirrus streak layers (6.8 km and 8.8 km above local ground)
    const cirrusGeoA = new THREE.PlaneGeometry(58000, 58000);
    cirrusGeoA.rotateX(Math.PI * 0.5);
    this.cirrusLowMat = this.makeCirrusMat(0.000095, 0.52);
    this.cirrusLowMesh = new THREE.Mesh(cirrusGeoA, this.cirrusLowMat);
    this.cirrusLowMesh.name = 'cloud-cirrus-low';
    this.cirrusLowMesh.renderOrder = -4;

    const cirrusGeoB = new THREE.PlaneGeometry(62000, 62000);
    cirrusGeoB.rotateX(Math.PI * 0.5);
    this.cirrusHighMat = this.makeCirrusMat(0.000062, 0.42);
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

    // 6. Close-range drifting wisps when flying inside/through clouds (never shown in clear air)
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
      this.deckMesh,
      this.impostorMesh,
      this.puffMesh,
      this.rayGroup,
      this.wispGroup,
    );
    this.applyQualityConfig(CLOUD_QUALITY_PRESETS.medium);
  }

  private makeCirrusMat(scale: number, opacity: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uCirrusTex: { value: this.cirrusTex },
        uWindOffset: { value: new THREE.Vector2(0, 0) },
        uScale: { value: scale },
        uCoverage: { value: 0.4 },
        uKeyDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uLitColor: { value: new THREE.Color(0xfff6e8) },
        uShadowColor: { value: new THREE.Color(0x9fb8d4) },
        uRimColor: { value: new THREE.Color(0xfff2d0) },
        uRimStrength: { value: 0.4 },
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
    this.deckMesh.visible = cfg.enabled && (cfg.showStratocumulusDeck || cfg.showSeaOfClouds);
    this.rayGroup.visible = cfg.enabled && cfg.showSunRays;
    if (!cfg.showWisps || !cfg.enabled) this.wispGroup.visible = false;

    this.puffMat.uniforms.uNearEnd.value = cfg.nearEndM;
    this.puffMat.uniforms.uImpostorStart.value = cfg.impostorStartM;
    this.impostorMat.uniforms.uNearEnd.value = cfg.nearEndM;
    this.impostorMat.uniforms.uImpostorStart.value = cfg.impostorStartM;
    this.impostorMat.uniforms.uImpostorEnd.value = cfg.impostorEndM;

    // Force matrix refresh when puffDetailRatio changes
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

      // Update distant crossed-card impostor matrix
      _pos.set(w.x, w.y, w.z);
      _euler.set(0, anchor.yaw, 0);
      _quat.setFromEuler(_euler);
      _scale.set(anchor.radiusM * 1.15 * life.scale, h * 1.08, anchor.radiusM * 1.15 * life.scale);
      _mat4.compose(_pos, _quat, _scale);
      this.impostorMesh.setMatrixAt(i, _mat4);

      // Collect nearby active clouds for front-to-back early-Z puff packing
      if (budget > 0) {
        let dx = w.x - cameraPos.x;
        let dz = w.z - cameraPos.z;
        if (dx > half) dx -= CLOUD_DOMAIN_M;
        else if (dx < -half) dx += CLOUD_DOMAIN_M;
        if (dz > half) dz -= CLOUD_DOMAIN_M;
        else if (dz < -half) dz += CLOUD_DOMAIN_M;
        const limit = nearCutoff + anchor.radiusM;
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

    // Sort only nearby active clouds front-to-back so hardware early-Z rejects hidden puff overdraw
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
      const rad = anchor.radiusM * entry.lifeScale;
      const baseY = baseElevM + anchor.baseY;
      // Rotate offsets slightly per-anchor yaw so no two clusters align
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
        aExt[i3] = Math.max(1, rad);
        aExt[i3 + 1] = cloudH;
        aExt[i3 + 2] = Math.max(1, rad);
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

    // World-anchored deck (~1.9 km) and cirrus layers (6.8 km and 8.8 km above local ground)
    if (Math.abs(baseElevM - this.lastBaseElev) > 1.0) {
      this.deckMesh.position.set(0, baseElevM + 1900, 0);
      this.cirrusLowMesh.position.set(0, baseElevM + 6800, 0);
      this.cirrusHighMesh.position.set(0, baseElevM + 8800, 0);
    }
  }

  private updateSunRays(cameraPos: THREE.Vector3, cel: CelestialState, light: CloudLightingPalette): void {
    const show = this.qualityCfg.enabled && this.qualityCfg.showSunRays && light.sunRayStrength > 0.02 && cel.sunDir.y > 0.02;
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
    // Disabled: camera-locked wisps blinded the viewport when inside a cloud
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

    // Keep shadow offset synced with world-space wind drift & existing shadow system
    this.shadowOffset.set(
      (weather.cloudOffsetX * CLOUD_SHADOW_WORLD_SCALE) % 1,
      (weather.cloudOffsetZ * CLOUD_SHADOW_WORLD_SCALE) % 1,
    );

    // Compute weather / season / time regime
    this.lastRegime = resolveCloudRegime(weather.cloudCoverage, dayOfYear, latDeg, hourLocal);

    // Rebuild active near-cloud list only when camera moves >220m, every ~0.55s, or coverage/elevation shifts.
    // Smooth wind drift runs every frame on the GPU with zero buffer uploads!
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

    // Derive weather cloud mood:
    // - Rain / thunderstorm: full brooding dark slate overcast blanket
    // - Snow: full cool pale blue-grey winter overcast blanket (brighter, never muddy black)
    // - Distant thunder (no rain): keep overhead sky partly open while a dark storm bank forms far away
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

    // Throttled + smoothed Stage 3 lighting updates (zero abrupt snaps & low CPU cost)
    if (this.simTime - this.lastLightUpdateT >= this.qualityCfg.lightUpdateIntervalS) {
      this.targetLight = computeCloudLighting(
        cel,
        horizonHexOverride ?? pal.horizon,
        effectiveStorm,
        weather.cloudCoverage,
        snowShare,
      );
      this.lastLightUpdateT = this.simTime;
    }
    const smoothAlpha = dt > 0 ? clamp(dt * 4.5, 0.04, 1) : 1;
    this.smoothedLight = lerpCloudLighting(this.smoothedLight, this.targetLight, smoothAlpha);
    const L = this.smoothedLight;

    // Stage 4: evaluate flight immersion & sea-of-clouds state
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

    // Sync puff uniforms (pre-normalize key direction on CPU)
    const pu = this.puffMat.uniforms;
    pu.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z).normalize();
    pu.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    pu.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    pu.uBaseColor.value.setRGB(L.base.r, L.base.g, L.base.b);
    pu.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    pu.uRimStrength.value = L.rimStrength;
    pu.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    pu.uCamPos.value.copy(cameraPos);
    pu.uWindOffset.value.set(weather.cloudOffsetX, weather.cloudOffsetZ);
    pu.uTime.value = this.simTime;
    pu.uKeepRatio.value = Math.max(0.35, this.qualityCfg.puffDetailRatio);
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
    iu.uRimStrength.value = L.rimStrength;
    iu.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    iu.uCamPos.value.copy(cameraPos);
    iu.uDistantStormAmt.value = distantBankAmt;
    iu.uDistantStormDir.value.copy(this.distantDir);
    iu.uCloudFlash.value = cloudFlash;
    iu.uLightningIsDistant.value = isDistantFlash;
    iu.uOvercastAmt.value = overcastAmt;

    // Sync rolling stratocumulus / sea-of-clouds / overcast deck
    const deckOpFromAbove = this.qualityCfg.showSeaOfClouds ? this.lastImmersion.seaAboveFactor : 0;
    const deckOpFromBelow =
      this.qualityCfg.showStratocumulusDeck
        ? Math.max(clamp((this.lastRegime.weights.stratocumulus - 0.34) * 1.15, 0, 0.72), smoothstep(0.05, 0.55, overcastAmt) * 0.99)
        : smoothstep(0.08, 0.65, overcastAmt) * 0.95;
    const isAbove = cameraPos.y > baseElevM + 1950 ? 1 : 0;
    const deckOp = Math.max(deckOpFromAbove, deckOpFromBelow * (1 - isAbove * 0.25));
    const du = this.deckMat.uniforms;
    du.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000072 * 0.92) % 1,
      (weather.cloudOffsetZ * 0.000072 * 0.92) % 1,
    );
    du.uCoverage.value = clamp(
      lerp(weather.cloudCoverage * 0.9 + this.lastImmersion.seaAboveFactor * 0.16, 1.0, overcastAmt),
      0,
      1,
    );
    du.uOpacity.value = deckOp;
    du.uIsAbove.value = isAbove;
    du.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    du.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    du.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    du.uBaseColor.value.setRGB(L.base.r, L.base.g, L.base.b);
    du.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    du.uRimStrength.value = L.rimStrength;
    du.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    du.uCamPos.value.copy(cameraPos);
    du.uDistantStormAmt.value = distantBankAmt;
    du.uDistantStormDir.value.copy(this.distantDir);
    du.uCloudFlash.value = cloudFlash;
    du.uLightningIsDistant.value = isDistantFlash;
    du.uOvercastAmt.value = overcastAmt;

    // Sync cirrus streak layers (hide quietly behind solid overcast)
    const cirrusW = this.lastRegime.weights.cirrus;
    const cirrusVis = 1 - smoothstep(0.35, 0.85, overcastAmt);
    const cLow = this.cirrusLowMat.uniforms;
    cLow.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000095 * 1.35) % 1,
      (weather.cloudOffsetZ * 0.000095 * 1.35) % 1,
    );
    cLow.uCoverage.value = Math.min(0.88, cirrusW * 0.95 + 0.08);
    cLow.uOpacity.value = 0.52 * cirrusVis;
    cLow.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    cLow.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    cLow.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    cLow.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    cLow.uRimStrength.value = L.rimStrength;
    cLow.uFogColor.value.setRGB(L.horizon.r, L.horizon.g, L.horizon.b);
    cLow.uCamPos.value.copy(cameraPos);

    const cHigh = this.cirrusHighMat.uniforms;
    cHigh.uWindOffset.value.set(
      (weather.cloudOffsetX * 0.000062 * 1.65 + 0.37) % 1,
      (weather.cloudOffsetZ * 0.000062 * 1.65 + 0.53) % 1,
    );
    cHigh.uCoverage.value = Math.min(0.78, cirrusW * 0.85 + 0.06);
    cHigh.uOpacity.value = 0.42 * cirrusVis;
    cHigh.uKeyDir.value.set(L.keyDir.x, L.keyDir.y, L.keyDir.z);
    cHigh.uLitColor.value.setRGB(L.lit.r, L.lit.g, L.lit.b);
    cHigh.uShadowColor.value.setRGB(L.shadow.r, L.shadow.g, L.shadow.b);
    cHigh.uRimColor.value.setRGB(L.rim.r, L.rim.g, L.rim.b);
    cHigh.uRimStrength.value = L.rimStrength;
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
