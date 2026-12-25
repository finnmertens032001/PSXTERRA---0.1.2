/**
 * Dedicated Three.js instanced renderer for Tropical Palm Paradise (Phases 2, 3 & 4).
 * Authentic PS1 aesthetic matching PSXTERRA's native trees & shrubs:
 *  - ZERO cursed blob/sphere canopies or shrubs — kukui, plumeria, valley canopy, naupaka,
 *    hibiscus, flower clumps, morning glory, moss, and ginger torch ALL use crisp low-res
 *    NearestFilter binary-alpha X-planes / flat cutout mats!
 *  - Coconut palms keep 6 curved ringed 3D trunk variants + 3-tier V-folded pixel fronds + coconuts.
 *  - Banana, giant taro, hala, tree fern, and ti plants use textured bark/stems + pixel leaf cards.
 *  - Preserved upward normals on cutout cards so foliage shades brightly and cleanly.
 *  - Synced wind sway in both visible Lambert pass & shadow DepthMaterial pass.
 *
 * Uses zero extra sampler2D uniforms on biomeTerrainShader (keeps terrain shader at 15 samplers).
 */

import * as THREE from 'three';
import { clamp, lerp } from '../core/math';
import { hash2D } from '../core/noise';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import type { HeightSampler } from '../terrain/heightSampler';
import { sampleHeightfieldWorld } from '../terrain/heightfield';
import type { GeneratedMapData } from '../terrain/mapTypes';
import { createTropicalParadiseTextures } from '../textures/tropicalParadiseTextures';
import {
  classifyTropicalZone,
  computeTropicalSeaEdgeNoiseM,
  sampleSeaOnlyField,
  TROPICAL_BACK_BEACH_MAX_M,
  TROPICAL_COCONUT_MAX_ELEV_M,
  TROPICAL_LOWLAND_MAX_ELEV_M,
  type SeaOnlyDistanceField,
} from './tropicalParadiseBiome';
import {
  COCONUT_PALM_VARIANTS,
  computeSeaFacingYaw,
  pickPalmClumpSize,
  pickTropicalLowlandFloraKind,
  pickTropicalValleyFloraKind,
  selectCoconutPalmPlacement,
  type CoconutPalmVariantSpec,
  type TropicalLowlandFloraKind,
  type TropicalValleyFloraKind,
} from './tropicalParadiseFlora';

export interface TropicalParadiseBuildParams {
  data: GeneratedMapData;
  sampler: HeightSampler;
  seaField: SeaOnlyDistanceField | null;
  tropicalParadiseWeight: number;
  isInWater: (wx: number, wz: number) => boolean;
}

interface MergedGeoParts {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  sways: number[];
  indices: number[];
}

function createEmptyParts(): MergedGeoParts {
  return { positions: [], normals: [], uvs: [], colors: [], sways: [], indices: [] };
}

function pushTri(parts: MergedGeoParts, a: number, b: number, c: number): void {
  parts.indices.push(a, b, c);
}

function pushQuad(parts: MergedGeoParts, a: number, b: number, c: number, d: number): void {
  parts.indices.push(a, b, c, a, c, d);
}

function finalizeParts(parts: MergedGeoParts, recomputeNormals = false): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(parts.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(parts.normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(parts.uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(parts.colors, 3));
  geo.setAttribute('aSway', new THREE.Float32BufferAttribute(parts.sways, 3));
  geo.setIndex(parts.indices);
  if (recomputeNormals) geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function appendTaperedTube(
  parts: MergedGeoParts,
  points: THREE.Vector3[],
  radii: number[],
  sides: number,
  uvRepeatY: number,
  shadeFn: (ringIdx: number, t: number) => readonly [number, number, number],
  swayFn: (ringIdx: number, t: number) => readonly [number, number, number],
  capTop = false,
): void {
  const baseVert = parts.positions.length / 3;
  const up = new THREE.Vector3(0, 1, 0);
  const sideA = new THREE.Vector3();
  const sideB = new THREE.Vector3();
  const tan = new THREE.Vector3();

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const r = radii[i];
    const t = points.length > 1 ? i / (points.length - 1) : 0;
    if (i === 0) tan.subVectors(points[1], points[0]);
    else if (i === points.length - 1) tan.subVectors(points[i], points[i - 1]);
    else tan.subVectors(points[i + 1], points[i - 1]);
    if (tan.lengthSq() < 1e-6) tan.copy(up);
    tan.normalize();

    if (Math.abs(tan.x) < 0.85) sideA.set(1, 0, 0).cross(tan).normalize();
    else sideA.set(0, 0, 1).cross(tan).normalize();
    sideB.crossVectors(tan, sideA).normalize();

    const [cr, cg, cb] = shadeFn(i, t);
    const [sx, sy, sz] = swayFn(i, t);

    for (let s = 0; s <= sides; s++) {
      const ang = (s / sides) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const nx = sideA.x * ca + sideB.x * sa;
      const ny = sideA.y * ca + sideB.y * sa;
      const nz = sideA.z * ca + sideB.z * sa;
      parts.positions.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      parts.normals.push(nx, ny, nz);
      parts.uvs.push(s / sides, t * uvRepeatY);
      parts.colors.push(cr, cg, cb);
      parts.sways.push(sx, sy, sz);
    }
  }

  const stride = sides + 1;
  for (let i = 0; i < points.length - 1; i++) {
    for (let s = 0; s < sides; s++) {
      const a = baseVert + i * stride + s;
      const b = a + 1;
      const c = a + stride + 1;
      const d = a + stride;
      pushQuad(parts, a, d, c, b);
    }
  }

  if (capTop && points.length > 0) {
    const top = points[points.length - 1];
    const [cr, cg, cb] = shadeFn(points.length - 1, 1);
    const [sx, sy, sz] = swayFn(points.length - 1, 1);
    const centerIdx = parts.positions.length / 3;
    parts.positions.push(top.x, top.y + 0.04, top.z);
    parts.normals.push(0, 1, 0);
    parts.uvs.push(0.5, 0.5);
    parts.colors.push(cr, cg, cb);
    parts.sways.push(sx, sy, sz);
    const topRing = baseVert + (points.length - 1) * stride;
    for (let s = 0; s < sides; s++) {
      pushTri(parts, centerIdx, topRing + s + 1, topRing + s);
    }
  }
}

/** Tiny low-poly coconut husk tucked under palm collar (only non-plant round element). */
function appendCoconutHusk(
  parts: MergedGeoParts,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  ry: number,
  color: readonly [number, number, number],
  sway: readonly [number, number, number],
): void {
  const segsW = 4;
  const segsH = 3;
  const baseVert = parts.positions.length / 3;
  for (let iy = 0; iy <= segsH; iy++) {
    const v = iy / segsH;
    const phi = v * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let ix = 0; ix <= segsW; ix++) {
      const u = ix / segsW;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sinP;
      const ny = cosP;
      const nz = Math.sin(theta) * sinP;
      parts.positions.push(cx + nx * r, cy + ny * ry, cz + nz * r);
      parts.normals.push(nx, ny, nz);
      parts.uvs.push(u, v);
      parts.colors.push(color[0], color[1], color[2]);
      parts.sways.push(sway[0], sway[1], sway[2]);
    }
  }
  const stride = segsW + 1;
  for (let iy = 0; iy < segsH; iy++) {
    for (let ix = 0; ix < segsW; ix++) {
      const a = baseVert + iy * stride + ix;
      const b = a + 1;
      const c = a + stride + 1;
      const d = a + stride;
      if (iy > 0) pushTri(parts, a, d, b);
      if (iy < segsH - 1) pushTri(parts, b, d, c);
    }
  }
}

/**
 * Classic PSXTERRA crossed X-plane geometry (2 or 3 intersecting vertical cutout planes)
 * with soft upward normals & gentle top-half wind sway. Base sinks slightly (-0.18 m).
 */
function buildXPlaneGeometry(
  width: number,
  height: number,
  planeCount: 2 | 3,
  sinkM = 0.18,
  topSway = 0.35,
): THREE.BufferGeometry {
  const parts = createEmptyParts();
  for (let i = 0; i < planeCount; i++) {
    const ang = (i / planeCount) * Math.PI;
    const dx = Math.cos(ang) * width * 0.5;
    const dz = Math.sin(ang) * width * 0.5;
    const base = parts.positions.length / 3;
    parts.positions.push(
      -dx, -sinkM, -dz,
      dx, -sinkM, dz,
      dx, height - sinkM, dz,
      -dx, height - sinkM, -dz,
    );
    // Soft upward normals prevent harsh dark black seams where planes intersect
    parts.normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    parts.uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    parts.colors.push(
      0.90, 0.92, 0.88,
      0.90, 0.92, 0.88,
      1.04, 1.05, 1.00,
      1.04, 1.05, 1.00,
    );
    parts.sways.push(
      0, 0, i * 0.33,
      0, 0, i * 0.33,
      topSway, topSway, i * 0.33,
      topSway, topSway, i * 0.33,
    );
    pushQuad(parts, base, base + 1, base + 2, base + 3);
  }
  return finalizeParts(parts, false);
}

/** Flat ground-hugging alpha-cutout mat (replaces morning glory & moss blobs!). */
function buildFlatGroundMatGeometry(size: number, yOffset = 0.05): THREE.BufferGeometry {
  const parts = createEmptyParts();
  const h = size * 0.5;
  parts.positions.push(-h, yOffset, -h, h, yOffset, -h, h, yOffset, h, -h, yOffset, h);
  parts.normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
  parts.uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
  parts.colors.push(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1);
  parts.sways.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  pushQuad(parts, 0, 3, 2, 1);
  return finalizeParts(parts, false);
}

/**
 * Appends a V-folded arched frond or broad leaf ribbon starting at `origin` along `yaw`.
 * - `uvVertical === false` -> horizontal texture (32x16 palm/fern fronds)
 * - `uvVertical === true`  -> vertical texture (16x32 banana/taro/hala/ti leaves)
 */
function appendArchedFrond(
  parts: MergedGeoParts,
  origin: THREE.Vector3,
  yaw: number,
  pitchStartRad: number,
  droopRad: number,
  length: number,
  halfWidth: number,
  segs: number,
  vFoldRad: number,
  trunkBendW: number,
  phase: number,
  shadeBase: readonly [number, number, number],
  shadeTip: readonly [number, number, number],
  uvVertical = false,
  twistRad = 0,
): void {
  const dirX = Math.sin(yaw);
  const dirZ = Math.cos(yaw);
  const sideX = Math.cos(yaw);
  const sideZ = -Math.sin(yaw);

  const spinePts: THREE.Vector3[] = [];
  const cur = origin.clone();
  const segLen = length / segs;

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    spinePts.push(cur.clone());
    const pitch = pitchStartRad - droopRad * Math.pow(t, 1.3);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const tan = new THREE.Vector3(dirX * cp, sp, dirZ * cp).normalize();
    if (i < segs) cur.addScaledVector(tan, segLen);
  }

  const baseVert = parts.positions.length / 3;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = spinePts[i];
    const hw = halfWidth;
    const vDrop = Math.sin(vFoldRad) * hw * (0.55 + 0.45 * t);
    const hOut = Math.cos(vFoldRad) * hw;
    const tw = twistRad * t;
    const twCos = Math.cos(tw);
    const twSin = Math.sin(tw);

    const lx = sideX * hOut * twCos;
    const ly = -vDrop + hOut * twSin;
    const lz = sideZ * hOut * twCos;
    const rx = -sideX * hOut * twCos;
    const ry = -vDrop - hOut * twSin;
    const rz = -sideZ * hOut * twCos;

    const cr = lerp(shadeBase[0], shadeTip[0], t);
    const cg = lerp(shadeBase[1], shadeTip[1], t);
    const cb = lerp(shadeBase[2], shadeTip[2], t);
    const tipSway = Math.pow(t, 1.45);

    const uv0: [number, number] = uvVertical ? [0.0, t] : [t, 0.0];
    const uvM: [number, number] = uvVertical ? [0.5, t] : [t, 0.5];
    const uv1: [number, number] = uvVertical ? [1.0, t] : [t, 1.0];

    parts.positions.push(p.x + lx, p.y + ly, p.z + lz);
    parts.normals.push(sideX * 0.25, 0.94, sideZ * 0.25);
    parts.uvs.push(uv0[0], uv0[1]);
    parts.colors.push(cr * 0.96, cg * 0.96, cb * 0.96);
    parts.sways.push(trunkBendW, tipSway, phase);

    parts.positions.push(p.x, p.y, p.z);
    parts.normals.push(0, 1, 0);
    parts.uvs.push(uvM[0], uvM[1]);
    parts.colors.push(Math.min(1.08, cr * 1.04), Math.min(1.08, cg * 1.04), Math.min(1.08, cb * 1.04));
    parts.sways.push(trunkBendW, tipSway * 0.85, phase);

    parts.positions.push(p.x + rx, p.y + ry, p.z + rz);
    parts.normals.push(-sideX * 0.25, 0.94, -sideZ * 0.25);
    parts.uvs.push(uv1[0], uv1[1]);
    parts.colors.push(cr * 0.96, cg * 0.96, cb * 0.96);
    parts.sways.push(trunkBendW, tipSway, phase);
  }

  for (let i = 0; i < segs; i++) {
    const r0 = baseVert + i * 3;
    const r1 = r0 + 3;
    pushQuad(parts, r0, r1, r1 + 1, r0 + 1);
    pushQuad(parts, r0 + 1, r1 + 1, r1 + 2, r0 + 2);
  }
}

function attachTropicalWindShader(
  mat: THREE.Material,
  shared: PsxSharedUniforms,
  trunkAmp: number,
  rustleAmp: number,
  shaderTag: string,
): void {
  mat.customProgramCacheKey = () => shaderTag;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWeatherTime = shared.uWeatherTime;
    shader.uniforms.uWindDir = shared.uWindDir;
    shader.uniforms.uWindStrength = shared.uWindStrength;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aSway;
uniform float uWeatherTime;
uniform vec2 uWindDir;
uniform float uWindStrength;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float tpStr = clamp(uWindStrength, 0.25, 2.8);
  vec2 tpDir = normalize(uWindDir + vec2(0.0001, 0.0002));
  vec3 tpSeedPos = vec3(0.0);
  #ifdef USE_INSTANCING
    tpSeedPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  #endif
  float tpPhase = tpSeedPos.x * 0.17 + tpSeedPos.z * 0.23;
  float tpGust = sin(uWeatherTime * 1.45 + tpPhase) * 0.65 + sin(uWeatherTime * 0.68 + tpPhase * 0.5) * 0.35;
  float tpTrunk = aSway.x * ${trunkAmp.toFixed(3)} * tpStr * tpGust;
  transformed.x += tpDir.x * tpTrunk;
  transformed.z += tpDir.y * tpTrunk;
  float tpRustle = aSway.y * ${rustleAmp.toFixed(3)} * tpStr;
  float tpWave = sin(uWeatherTime * 2.95 + tpPhase * 1.3 + aSway.z * 6.28318);
  float tpCross = cos(uWeatherTime * 2.15 + tpPhase * 0.9 + aSway.z * 4.7);
  transformed.y += tpWave * tpRustle * 0.85;
  transformed.x += (tpDir.x * tpWave + tpCross * 0.35) * tpRustle * 0.55;
  transformed.z += (tpDir.y * tpWave + tpCross * 0.35) * tpRustle * 0.55;
}`,
      );
  };
}

interface PalmVariantGeos {
  trunkGeo: THREE.BufferGeometry;
  greenCrownGeo: THREE.BufferGeometry;
  deadCrownGeo: THREE.BufferGeometry;
  coconutGeo: THREE.BufferGeometry;
}

function buildCoconutPalmVariantGeometry(spec: CoconutPalmVariantSpec): PalmVariantGeos {
  const refH = (spec.minHeightM + spec.maxHeightM) * 0.5;
  const trunkParts = createEmptyParts();
  const greenParts = createEmptyParts();
  const deadParts = createEmptyParts();
  const cocoParts = createEmptyParts();

  const rings = 11;
  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    pts.push(
      new THREE.Vector3(
        Math.sin(t * Math.PI * 1.35) * spec.sCurveAmp * refH * 0.08,
        lerp(-0.55, refH, t),
        spec.curveStrength * refH * 0.21 * Math.pow(t, 1.48),
      ),
    );
    const flare = i === 0 ? 1.40 : i === 1 ? 1.16 : 1.0;
    const baseTaper = lerp(spec.baseRadiusM, spec.topRadiusM, Math.pow(t, 0.72));
    const ringBump = i > 0 && i < rings ? (i % 2 === 0 ? 1.06 : 0.93) : 1.0;
    radii.push(baseTaper * flare * ringBump);
  }

  appendTaperedTube(
    trunkParts,
    pts,
    radii,
    6,
    refH * 0.42,
    (_ri, t) => { const s = lerp(0.84, 1.04, t); return [s, s, s * 0.98]; },
    (_ri, t) => [Math.pow(clamp(t, 0, 1), 1.9), 0, 0],
    true,
  );

  const crown = pts[pts.length - 1];
  const frondLen = refH * spec.frondLengthRatio;
  const frondHW = clamp(frondLen * 0.18, 0.68, 1.18);
  const n = spec.frondCount;
  for (let i = 0; i < n; i++) {
    const tier = i % 3;
    const baseAz = (i / n) * Math.PI * 2 + (tier - 1) * 0.21;
    const pitchStart = tier === 0 ? 0.80 + ((i * 7) % 5) * 0.04 : tier === 1 ? 0.34 + ((i * 11) % 5) * 0.04 : -0.02 + ((i * 13) % 4) * 0.04;
    const droop = tier === 0 ? 0.90 : tier === 1 ? 1.18 : 1.26;
    const lenMul = tier === 0 ? 0.86 : tier === 1 ? 1.06 : 1.0;
    const sBase: [number, number, number] = tier === 0 ? [1.0, 1.04, 0.96] : tier === 1 ? [0.92, 0.96, 0.90] : [0.80, 0.84, 0.80];
    const sTip: [number, number, number] = tier === 0 ? [1.08, 1.08, 0.98] : tier === 1 ? [1.02, 1.04, 0.94] : [0.92, 0.94, 0.88];
    appendArchedFrond(
      greenParts,
      new THREE.Vector3(crown.x + Math.sin(baseAz) * 0.12, crown.y + (tier === 0 ? 0.22 : tier === 1 ? 0.08 : -0.05), crown.z + Math.cos(baseAz) * 0.12),
      baseAz, pitchStart, droop, frondLen * lenMul, frondHW, 3, 0.38, 1.0, i / n, sBase, sTip, false, (i % 2 === 0 ? 1 : -1) * 0.14,
    );
  }

  for (let i = 0; i < spec.deadFrondCount; i++) {
    const az = (i / Math.max(1, spec.deadFrondCount)) * Math.PI * 2 + 0.45;
    appendArchedFrond(
      deadParts,
      new THREE.Vector3(crown.x + Math.sin(az) * 0.15, crown.y - 0.18, crown.z + Math.cos(az) * 0.15),
      az, -0.38 - (i % 2) * 0.16, 0.92, frondLen * 0.72, frondHW * 0.80, 2, 0.32, 1.0, 0.2 + i * 0.23,
      [0.98, 0.94, 0.90], [0.84, 0.78, 0.72], false, 0.1,
    );
  }

  for (let i = 0; i < spec.coconutCount; i++) {
    const az = (i / spec.coconutCount) * Math.PI * 2 + 0.3;
    const dist = 0.22 + (i % 2) * 0.08;
    const cy = crown.y - 0.28 - (i % 3) * 0.12;
    appendCoconutHusk(
      cocoParts, crown.x + Math.sin(az) * dist, cy, crown.z + Math.cos(az) * dist, 0.15, 0.18,
      i % 3 === 0 ? [0.85, 1.05, 0.65] : [1.0, 0.96, 0.92], [1.0, 0, 0],
    );
  }

  return {
    trunkGeo: finalizeParts(trunkParts, true),
    greenCrownGeo: finalizeParts(greenParts, false),
    deadCrownGeo: finalizeParts(deadParts, false),
    coconutGeo: finalizeParts(cocoParts, true),
  };
}

function buildHalaGeometry(): { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const wood = createEmptyParts();
  const leaves = createEmptyParts();
  appendTaperedTube(
    wood,
    [new THREE.Vector3(0, 0.75, 0), new THREE.Vector3(0.08, 1.85, 0.05), new THREE.Vector3(0.14, 2.85, 0.02)],
    [0.18, 0.14, 0.11], 5, 1.8, () => [1.0, 0.98, 0.94], () => [0, 0, 0],
  );
  for (let i = 0; i < 6; i++) {
    const az = (i / 6) * Math.PI * 2 + 0.18;
    const rOut = 0.85 + (i % 2) * 0.25;
    appendTaperedTube(
      wood,
      [
        new THREE.Vector3(Math.sin(az) * 0.12, 1.15 - (i % 3) * 0.18, Math.cos(az) * 0.12),
        new THREE.Vector3(Math.sin(az) * (rOut * 0.55), 0.42, Math.cos(az) * (rOut * 0.55)),
        new THREE.Vector3(Math.sin(az) * rOut, -0.35, Math.cos(az) * rOut),
      ],
      [0.08, 0.072, 0.065], 4, 1.5, () => [0.95, 0.93, 0.90], () => [0, 0, 0],
    );
  }
  const heads = [
    new THREE.Vector3(0.14, 3.05, 0.02),
    new THREE.Vector3(-0.72, 2.72, 0.36),
    new THREE.Vector3(0.78, 2.65, -0.42),
  ];
  for (let h = 0; h < heads.length; h++) {
    const hd = heads[h];
    if (h > 0) {
      appendTaperedTube(
        wood,
        [new THREE.Vector3(0.08, 1.85, 0.05), hd.clone().add(new THREE.Vector3(0, -0.15, 0))],
        [0.10, 0.08], 4, 1.2, () => [0.98, 0.96, 0.92], () => [0, 0, 0],
      );
    }
    for (let i = 0; i < 8; i++) {
      const az = (i / 8) * Math.PI * 2 + h * 0.4;
      appendArchedFrond(leaves, hd, az, 0.55 - (i % 2) * 0.35, 0.76, 1.42, 0.22, 2, 0.32, 0.15, i / 8 + h * 0.3, [0.95, 1.0, 0.92], [1.04, 1.06, 0.94], true);
    }
  }
  return { wood: finalizeParts(wood, true), leaves: finalizeParts(leaves, false) };
}

function buildBananaGeometry(): { stem: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const stem = createEmptyParts();
  const leaves = createEmptyParts();
  appendTaperedTube(
    stem,
    [new THREE.Vector3(0, -0.25, 0), new THREE.Vector3(0, 1.3, 0), new THREE.Vector3(0.03, 2.55, 0.02)],
    [0.24, 0.19, 0.13], 5, 2.0,
    (_ri, t) => { const s = lerp(0.86, 1.06, t); return [s, s, s]; },
    (_ri, t) => [t * 0.18, 0, 0],
  );
  for (let i = 0; i < 7; i++) {
    const az = (i / 7) * Math.PI * 2 + 0.15;
    appendArchedFrond(
      leaves, new THREE.Vector3(0.03, 2.42 + (i < 3 ? 0.14 : -0.04), 0.02), az,
      i < 3 ? 0.88 : 0.42, 1.02, i < 3 ? 2.15 : 2.55, 0.58, 3, 0.24, 0.20, i / 7,
      [0.94, 0.98, 0.92], [1.04, 1.06, 0.96], true,
    );
  }
  return { stem: finalizeParts(stem, true), leaves: finalizeParts(leaves, false) };
}

function buildGiantTaroGeometry(): { stems: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const stems = createEmptyParts();
  const leaves = createEmptyParts();
  for (let i = 0; i < 4; i++) {
    const az = (i / 4) * Math.PI * 2 + (i % 2) * 0.35;
    const reach = 0.72 + (i % 2) * 0.22;
    const h = 1.45 + (i % 3) * 0.26;
    const tip = new THREE.Vector3(Math.sin(az) * reach, h, Math.cos(az) * reach);
    appendTaperedTube(
      stems,
      [new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(tip.x * 0.5, h * 0.58, tip.z * 0.5), tip],
      [0.09, 0.065, 0.048], 4, 1.5,
      (_ri, t) => { const s = lerp(0.84, 1.06, t); return [s, s, s]; },
      () => [0.10, 0.16, i * 0.25],
    );
    appendArchedFrond(leaves, tip, az, 0.24, 0.56, 1.48, 0.72, 2, 0.20, 0.10, i * 0.24, [0.92, 0.96, 0.90], [1.06, 1.08, 0.94], true);
  }
  return { stems: finalizeParts(stems, true), leaves: finalizeParts(leaves, false) };
}

function buildTreeFernGeometry(): { trunk: THREE.BufferGeometry; fronds: THREE.BufferGeometry } {
  const trunk = createEmptyParts();
  const fronds = createEmptyParts();
  appendTaperedTube(
    trunk,
    [new THREE.Vector3(0, -0.35, 0), new THREE.Vector3(0.08, 2.1, 0.05), new THREE.Vector3(0.14, 4.15, -0.04)],
    [0.24, 0.18, 0.15], 5, 3.0,
    (_ri, t) => { const s = lerp(0.82, 1.0, t); return [s, s * 0.95, s * 0.90]; },
    (_ri, t) => [t * 0.25, 0, 0], true,
  );
  const crown = new THREE.Vector3(0.14, 4.12, -0.04);
  for (let i = 0; i < 9; i++) {
    appendArchedFrond(fronds, crown, (i / 9) * Math.PI * 2, 0.44 + (i % 2) * 0.16, 0.96, 2.85, 0.78, 3, 0.26, 0.25, i / 9, [0.94, 0.98, 0.92], [1.06, 1.08, 0.94], false);
  }
  for (let i = 0; i < 5; i++) {
    appendArchedFrond(fronds, new THREE.Vector3(crown.x, crown.y + 0.14, crown.z), (i / 5) * Math.PI * 2 + 0.35, 0.92, 0.72, 1.65, 0.56, 2, 0.22, 0.25, i / 5 + 0.2, [1.0, 1.06, 0.96], [1.08, 1.10, 0.98], false);
  }
  return { trunk: finalizeParts(trunk, true), fronds: finalizeParts(fronds, false) };
}

function buildRosetteGeometry(leafCount: number, len: number): THREE.BufferGeometry {
  const parts = createEmptyParts();
  for (let i = 0; i < leafCount; i++) {
    appendArchedFrond(
      parts, new THREE.Vector3(0, 0.22, 0), (i / leafCount) * Math.PI * 2,
      0.70 + (i % 2) * 0.22, 0.62, len, 0.24, 2, 0.24, 0.08, i / leafCount,
      [0.92, 0.94, 0.92], [1.06, 1.06, 0.98], true,
    );
  }
  return finalizeParts(parts, false);
}

function buildHangingVineGeometry(): THREE.BufferGeometry {
  const parts = createEmptyParts();
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * 0.48;
    const h = 4.6 - Math.abs(i - 1) * 0.8;
    const ang = (i - 1) * 0.55;
    const dx = Math.cos(ang) * 0.36;
    const dz = Math.sin(ang) * 0.36;
    const base = parts.positions.length / 3;
    parts.positions.push(x - dx, 0.05, -dz, x + dx, 0.05, dz, x + dx, h, dz, x - dx, h, -dz);
    parts.normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    parts.uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    parts.colors.push(0.92, 0.96, 0.90, 0.92, 0.96, 0.90, 1.02, 1.04, 0.96, 1.02, 1.04, 0.96);
    parts.sways.push(0.05, 0.35, i * 0.3, 0.05, 0.35, i * 0.3, 0.05, 0.0, i * 0.3, 0.05, 0.0, i * 0.3);
    pushQuad(parts, base, base + 1, base + 2, base + 3);
  }
  return finalizeParts(parts, false);
}

function buildFallenFrondGeometry(): THREE.BufferGeometry {
  const parts = createEmptyParts();
  appendArchedFrond(parts, new THREE.Vector3(0, 0.09, -1.2), 0, 0.04, 0.08, 2.4, 0.42, 2, 0.16, 0, 0, [0.98, 0.94, 0.88], [0.86, 0.80, 0.72], false);
  return finalizeParts(parts, false);
}

interface PlacedTransform {
  x: number;
  y: number;
  z: number;
  ry: number;
  scale: number;
  shade: number;
}

export class TropicalParadiseRenderer {
  public readonly group = new THREE.Group();
  private readonly shared: PsxSharedUniforms;
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(shared: PsxSharedUniforms) {
    this.shared = shared;
    this.group.name = 'tropicalParadiseFlora';
  }

  private createMat(
    opts: THREE.MeshLambertMaterialParameters,
    trunkAmp: number,
    rustleAmp: number,
    tag: string,
  ): { mat: THREE.MeshLambertMaterial; depthMat: THREE.MeshDepthMaterial | null } {
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, ...opts });
    if (trunkAmp > 0 || rustleAmp > 0) {
      attachTropicalWindShader(mat, this.shared, trunkAmp, rustleAmp, tag);
    }
    this.disposables.push(mat);

    let depthMat: THREE.MeshDepthMaterial | null = null;
    if (trunkAmp > 0 || rustleAmp > 0) {
      depthMat = new THREE.MeshDepthMaterial({
        depthPacking: THREE.RGBADepthPacking,
        map: opts.map ?? null,
        alphaTest: opts.alphaTest ?? 0,
        side: opts.side ?? THREE.FrontSide,
      });
      attachTropicalWindShader(depthMat, this.shared, trunkAmp, rustleAmp, `${tag}-depth`);
      this.disposables.push(depthMat);
    }
    return { mat, depthMat };
  }

  private spawnInstanced(
    geo: THREE.BufferGeometry,
    mat: THREE.MeshLambertMaterial,
    depthMat: THREE.MeshDepthMaterial | null,
    items: PlacedTransform[],
    castShadow: boolean,
  ): void {
    if (items.length === 0) return;
    this.disposables.push(geo);
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    if (depthMat) mesh.customDepthMaterial = depthMat;

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.ry, 0);
      dummy.scale.setScalar(it.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tint.setRGB(it.shade, it.shade, it.shade);
      mesh.setColorAt(i, tint);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
  }

  build(params: TropicalParadiseBuildParams): void {
    this.dispose();
    const { data, sampler, seaField, tropicalParadiseWeight, isInWater } = params;
    if (tropicalParadiseWeight <= 0.25) return;

    const seed =
      ((Math.round(data.params.lat * 1000) * 73856093) ^
        (Math.round(data.params.lon * 1000) * 19349663) ^
        0x5a3c91) >>>
      0;
    const seaLvl =
      data.preview.detectedOceanLevelM ??
      (data.params.seaLevelEnabled ? data.minElev + data.params.seaLevelOffsetM : data.minElev);
    const half = data.halfM;
    const limit = Math.max(40, half - 26);

    const getH = (wx: number, wz: number): number =>
      sampler.heightAt(wx, wz) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx, wz);

    const getSlopeDeg = (wx: number, wz: number): number => {
      const eps = 2.5;
      const hW = getH(wx - eps, wz);
      const hE = getH(wx + eps, wz);
      const hN = getH(wx, wz - eps);
      const hS = getH(wx, wz + eps);
      return (Math.atan(Math.hypot((hE - hW) / (2 * eps), (hS - hN) / (2 * eps))) * 180) / Math.PI;
    };

    const tex = createTropicalParadiseTextures();
    this.disposables.push(tex);

    const palmTrunkMat = this.createMat({ map: tex.palmBark, flatShading: true, fog: true }, 0.36, 0.0, 'tp-palm-trunk-v3');
    const greenFrondMat = this.createMat({ map: tex.palmFrondGreen, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.36, 0.26, 'tp-palm-green-v3');
    const deadFrondMat = this.createMat({ map: tex.palmFrondDead, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.36, 0.20, 'tp-palm-dead-v3');
    const coconutMat = this.createMat({ map: tex.coconutHusk, flatShading: true, fog: true }, 0.36, 0.0, 'tp-palm-coco-v3');

    const woodBarkMat = this.createMat({ map: tex.tropicalBark, flatShading: true, fog: true }, 0.0, 0.0, 'tp-wood-bark-v3');
    const fernTrunkMat = this.createMat({ map: tex.tropicalBark, flatShading: true, fog: true }, 0.14, 0.0, 'tp-fern-trunk-v3');
    const fernFrondMat = this.createMat({ map: tex.fernFrond, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.14, 0.22, 'tp-fern-frond-v3');
    const stemMat = this.createMat({ map: tex.bananaStem, flatShading: true, fog: true }, 0.08, 0.0, 'tp-banana-stem-v3');
    const broadLeafMat = this.createMat({ map: tex.broadLeaf, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.12, 0.22, 'tp-broad-leaf-v3');
    const tiLeafMat = this.createMat({ map: tex.tiLeaf, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.06, 0.14, 'tp-ti-leaf-v3');

    // Authentic PS1 X-plane cutout materials for trees, shrubs, flowers, vines, ginger & flat mats
    const kukuiMat = this.createMat({ map: tex.kukuiCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.12, 0.12, 'tp-kukui-x-v3');
    const plumeriaMat = this.createMat({ map: tex.plumeriaCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.10, 0.10, 'tp-plumeria-x-v3');
    const valleyCanopyMat = this.createMat({ map: tex.valleyCanopyCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.12, 0.12, 'tp-valley-x-v3');
    const naupakaMat = this.createMat({ map: tex.naupakaCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.04, 0.08, 'tp-naupaka-x-v3');
    const hibiscusMat = this.createMat({ map: tex.hibiscusCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.04, 0.08, 'tp-hibiscus-x-v3');
    const flowerMat = this.createMat({ map: tex.flowerCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.0, 0.14, 'tp-flower-x-v3');
    const gingerTorchMat = this.createMat({ map: tex.gingerTorchCard, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.0, 0.10, 'tp-ginger-x-v3');
    const morningGloryMat = this.createMat({ map: tex.morningGloryMat, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.0, 0.0, 'tp-mg-mat-v3');
    const mossMat = this.createMat({ map: tex.mossMat, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.0, 0.0, 'tp-moss-mat-v3');
    const vineMat = this.createMat({ map: tex.vineStrip, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.04, 0.20, 'tp-vine-v3');
    const grassCardMat = this.createMat({ map: tex.grassTuft, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.0, 0.18, 'tp-grass-v3');
    const fallenFrondMat = this.createMat({ map: tex.palmFrondDead, alphaTest: 0.45, side: THREE.DoubleSide, fog: true }, 0.0, 0.0, 'tp-fallen-v3');

    // =========================================================================
    // PHASE 2: CLUMPED COCONUT PALMS (6 curved variants, 2–5 per clump, <=300m)
    // =========================================================================
    const palmPlacements: PlacedTransform[][] = COCONUT_PALM_VARIANTS.map(() => []);
    const placedPalmCoords: Array<{ x: number; z: number }> = [];
    const clumpStepM = 46;
    const MAX_PALMS_TOTAL = 1650;
    let palmTotal = 0;

    for (let cz = -limit; cz <= limit && palmTotal < MAX_PALMS_TOTAL; cz += clumpStepM) {
      for (let cx = -limit; cx <= limit && palmTotal < MAX_PALMS_TOTAL; cx += clumpStepM) {
        const ix = Math.round((cx + limit) / clumpStepM);
        const iz = Math.round((cz + limit) / clumpStepM);
        const gate = hash2D(ix, iz, seed + 101);
        if (gate > 0.56) continue;

        const baseX = cx + (hash2D(ix + 3, iz, seed + 131) - 0.5) * clumpStepM * 0.78;
        const baseZ = cz + (hash2D(ix, iz + 7, seed + 157) - 0.5) * clumpStepM * 0.78;
        if (Math.abs(baseX) > limit || Math.abs(baseZ) > limit) continue;

        const elevCenter = getH(baseX, baseZ) - seaLvl;
        if (elevCenter > TROPICAL_COCONUT_MAX_ELEV_M + 10 || elevCenter < 0.25) continue;
        if (elevCenter > TROPICAL_LOWLAND_MAX_ELEV_M && gate > 0.28) continue;

        const clumpCount = pickPalmClumpSize(hash2D(ix * 2, iz * 3, seed + 179));
        for (let p = 0; p < clumpCount && palmTotal < MAX_PALMS_TOTAL; p++) {
          const ang = (p / clumpCount) * Math.PI * 2 + hash2D(ix + p * 5, iz, seed + 199) * 1.4;
          const dist = p === 0 ? 0 : 2.8 + hash2D(ix, iz + p * 11, seed + 223) * 4.4;
          const wx = baseX + Math.sin(ang) * dist;
          const wz = baseZ + Math.cos(ang) * dist;
          if (Math.abs(wx) > limit || Math.abs(wz) > limit) continue;

          let tooClose = false;
          for (let k = placedPalmCoords.length - 1; k >= Math.max(0, placedPalmCoords.length - 28); k--) {
            if (Math.hypot(wx - placedPalmCoords[k].x, wz - placedPalmCoords[k].z) < 2.15) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;

          const y = getH(wx, wz);
          const elevAboveSeaM = y - seaLvl;
          const sea = sampleSeaOnlyField(seaField, data.sizeM, half, wx, wz);
          const slopeDeg = getSlopeDeg(wx, wz);
          const picked = selectCoconutPalmPlacement({
            seaDistM: sea.distM,
            elevAboveSeaM,
            slopeDeg,
            inWater: isInWater(wx, wz),
            roll01: hash2D(ix * 7 + p, iz * 5, seed + 241),
            heightRoll01: hash2D(ix + p * 13, iz * 3, seed + 263),
          });
          if (!picked) continue;

          const isBeach = Number.isFinite(sea.distM) && sea.distM <= TROPICAL_BACK_BEACH_MAX_M;
          const fallbackYaw = hash2D(ix + p, iz + p * 17, seed + 281) * Math.PI * 2;
          const jitterYaw = (hash2D(ix * 3 + p, iz + 9, seed + 293) - 0.5) * 0.72;
          const yaw = computeSeaFacingYaw(sea.dirX, sea.dirZ, jitterYaw, isBeach, fallbackYaw);
          const refH = (picked.variant.minHeightM + picked.variant.maxHeightM) * 0.5;
          const scale = clamp(picked.heightM / refH, 0.72, 1.32);

          palmPlacements[picked.variant.id].push({
            x: wx, y, z: wz, ry: yaw, scale,
            shade: 0.92 + hash2D(ix + p * 19, iz + 3, seed + 307) * 0.16,
          });
          placedPalmCoords.push({ x: wx, z: wz });
          palmTotal++;
        }
      }
    }

    for (let v = 0; v < COCONUT_PALM_VARIANTS.length; v++) {
      const items = palmPlacements[v];
      if (items.length === 0) continue;
      const geos = buildCoconutPalmVariantGeometry(COCONUT_PALM_VARIANTS[v]);
      this.spawnInstanced(geos.trunkGeo, palmTrunkMat.mat, palmTrunkMat.depthMat, items, true);
      this.spawnInstanced(geos.greenCrownGeo, greenFrondMat.mat, greenFrondMat.depthMat, items, true);
      this.spawnInstanced(geos.deadCrownGeo, deadFrondMat.mat, deadFrondMat.depthMat, items, true);
      this.spawnInstanced(geos.coconutGeo, coconutMat.mat, coconutMat.depthMat, items, false);
    }

    // =========================================================================
    // PHASES 3 & 4: X-PLANE LOWLAND GROVE, BACK-OF-BEACH & WET VALLEYS
    // =========================================================================
    const lowland: Record<TropicalLowlandFloraKind, PlacedTransform[]> = {
      hala: [], naupaka: [], morningGlory: [], banana: [], plumeria: [],
      hibiscus: [], tiPlant: [], kukui: [], grassTuft: [], flowerClump: [], fallenFrond: [],
    };
    const valley: Record<TropicalValleyFloraKind, PlacedTransform[]> = {
      valleyCanopy: [], treeFern: [], giantTaro: [], wildGinger: [],
      hangingVine: [], mossTuft: [], grassTuft: [], fallenFrond: [],
    };

    const floraStepM = 28;
    const MAX_LOWLAND = 3400;
    const MAX_VALLEY = 2400;
    let lowlandCount = 0;
    let valleyCount = 0;

    for (let fz = -limit; fz <= limit; fz += floraStepM) {
      for (let fx = -limit; fx <= limit; fx += floraStepM) {
        const ix = Math.round((fx + limit) / floraStepM);
        const iz = Math.round((fz + limit) / floraStepM);
        const wx = fx + (hash2D(ix + 17, iz, seed + 401) - 0.5) * floraStepM * 0.88;
        const wz = fz + (hash2D(ix, iz + 23, seed + 419) - 0.5) * floraStepM * 0.88;
        if (Math.abs(wx) > limit || Math.abs(wz) > limit) continue;

        if (isInWater(wx, wz)) continue;
        const y = getH(wx, wz);
        const elevAboveSeaM = y - seaLvl;
        if (elevAboveSeaM < 0.35) continue;

        const slopeDeg = getSlopeDeg(wx, wz);
        const sea = sampleSeaOnlyField(seaField, data.sizeM, half, wx, wz);
        const noiseM = computeTropicalSeaEdgeNoiseM(wx, wz, seed);
        const zone = classifyTropicalZone({ seaDistM: sea.distM, elevAboveSeaM, depthM: 0, noiseM });
        const ry = hash2D(ix * 3, iz * 7, seed + 433) * Math.PI * 2;
        const roll = hash2D(ix + 5, iz * 11, seed + 449);
        const scaleRoll = hash2D(ix * 13, iz + 19, seed + 461);
        const shade = 0.90 + hash2D(ix + 29, iz + 31, seed + 479) * 0.18;

        if ((zone === 'backBeach' || zone === 'lowlandGrove') && lowlandCount < MAX_LOWLAND) {
          if (zone === 'backBeach' && hash2D(ix, iz, seed + 491) > 0.62) continue;
          const kind = pickTropicalLowlandFloraKind({ zone, roll01: roll, slopeDeg, inWater: false, elevAboveSeaM });
          if (kind) {
            lowland[kind].push({ x: wx, y, z: wz, ry, scale: lerp(0.82, 1.24, scaleRoll), shade });
            lowlandCount++;
          }
        } else if (zone === 'wetValley' && valleyCount < MAX_VALLEY) {
          const kind = pickTropicalValleyFloraKind({ elevAboveSeaM, roll01: roll, slopeDeg, inWater: false });
          if (kind) {
            valley[kind].push({ x: wx, y, z: wz, ry, scale: lerp(0.86, 1.32, scaleRoll), shade });
            valleyCount++;
          }
        }
      }
    }

    // --- Spawn Phase 3 Lowland & Back-of-Beach (100% X-planes & pixel fronds, zero blobs!) ---
    if (lowland.hala.length > 0) {
      const hala = buildHalaGeometry();
      this.spawnInstanced(hala.wood, woodBarkMat.mat, null, lowland.hala, true);
      this.spawnInstanced(hala.leaves, broadLeafMat.mat, broadLeafMat.depthMat, lowland.hala, true);
    }
    this.spawnInstanced(buildXPlaneGeometry(2.6, 2.2, 3, 0.14, 0.12), naupakaMat.mat, naupakaMat.depthMat, lowland.naupaka, true);
    this.spawnInstanced(buildFlatGroundMatGeometry(2.6, 0.06), morningGloryMat.mat, null, lowland.morningGlory, false);
    if (lowland.banana.length > 0) {
      const banana = buildBananaGeometry();
      this.spawnInstanced(banana.stem, stemMat.mat, null, lowland.banana, true);
      this.spawnInstanced(banana.leaves, broadLeafMat.mat, broadLeafMat.depthMat, lowland.banana, true);
    }
    this.spawnInstanced(buildXPlaneGeometry(6.8, 6.2, 3, 0.25, 0.22), plumeriaMat.mat, plumeriaMat.depthMat, lowland.plumeria, true);
    this.spawnInstanced(buildXPlaneGeometry(2.8, 2.6, 3, 0.14, 0.14), hibiscusMat.mat, hibiscusMat.depthMat, lowland.hibiscus, true);
    this.spawnInstanced(buildRosetteGeometry(7, 1.25), tiLeafMat.mat, tiLeafMat.depthMat, lowland.tiPlant, false);
    this.spawnInstanced(buildXPlaneGeometry(11.4, 10.6, 3, 0.30, 0.28), kukuiMat.mat, kukuiMat.depthMat, lowland.kukui, true);
    this.spawnInstanced(buildXPlaneGeometry(1.18, 0.82, 3, 0.05, 0.38), grassCardMat.mat, null, [...lowland.grassTuft, ...valley.grassTuft], false);
    this.spawnInstanced(buildXPlaneGeometry(1.6, 1.2, 2, 0.06, 0.24), flowerMat.mat, null, lowland.flowerClump, false);
    this.spawnInstanced(buildFallenFrondGeometry(), fallenFrondMat.mat, null, [...lowland.fallenFrond, ...valley.fallenFrond], false);

    // --- Spawn Phase 4 Wet Valleys & Slopes (100% X-planes & pixel fronds, zero blobs!) ---
    this.spawnInstanced(buildXPlaneGeometry(14.5, 14.0, 3, 0.35, 0.30), valleyCanopyMat.mat, valleyCanopyMat.depthMat, valley.valleyCanopy, true);
    if (valley.treeFern.length > 0) {
      const tf = buildTreeFernGeometry();
      this.spawnInstanced(tf.trunk, fernTrunkMat.mat, fernTrunkMat.depthMat, valley.treeFern, true);
      this.spawnInstanced(tf.fronds, fernFrondMat.mat, fernFrondMat.depthMat, valley.treeFern, true);
    }
    if (valley.giantTaro.length > 0) {
      const taro = buildGiantTaroGeometry();
      this.spawnInstanced(taro.stems, stemMat.mat, null, valley.giantTaro, false);
      this.spawnInstanced(taro.leaves, broadLeafMat.mat, broadLeafMat.depthMat, valley.giantTaro, false);
    }
    if (valley.wildGinger.length > 0) {
      this.spawnInstanced(buildRosetteGeometry(7, 1.35), broadLeafMat.mat, broadLeafMat.depthMat, valley.wildGinger, false);
      this.spawnInstanced(buildXPlaneGeometry(0.95, 1.65, 2, 0.05, 0.22), gingerTorchMat.mat, gingerTorchMat.depthMat, valley.wildGinger, false);
    }
    this.spawnInstanced(buildHangingVineGeometry(), vineMat.mat, null, valley.hangingVine, false);
    this.spawnInstanced(buildFlatGroundMatGeometry(2.5, 0.05), mossMat.mat, null, valley.mossTuft, false);
  }

  dispose(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
