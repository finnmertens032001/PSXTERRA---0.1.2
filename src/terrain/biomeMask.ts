/**
 * Pure imagery-only biome mask & natural colour template builder (ZERO OSM).
 * - Never displays satellite imagery; uses it strictly as a colour & ground-type template.
 * - Estimates dominant imagery sun direction from heightmap normals to correct hillshade
 *   darkening & cool blue shadow cast on shaded mountain slopes.
 * - Normalises brightness & colour per loaded area and incorporates local texture/grain
 *   (dark + grainy forest vs lighter + smoother meadow vs pale grey scree/limestone).
 * - Allows forest on slopes up to ~45 deg below the latitude treeline, fading out above that.
 * - Restricts dry ground (soil) to strong non-vegetated reddish-brown evidence, and sand to
 *   very bright, warm, flat ground at low altitude. Never fills unknown cells with sand/beach.
 * ZERO Three.js or DOM imports.
 */

import type { WorldOrigin } from '../core/geo';
import { clamp, lerp, smoothstep } from '../core/math';
import type { RgbaImage } from '../data/types';
import { estimateTreeLineM } from '../world/biomeEcology';
import { applyAltitudeClimateOverride, lookupClimateWeights } from '../world/climate';
import { sampleImageryMosaic } from './heightfield';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_SOIL,
  BIOME_UNKNOWN,
  BIOME_WATER,
  COLOR_TEMPLATE_SIZE,
  type BiomeCode,
} from './mapTypes';

export interface BiomeTemplateResult {
  biomeMask: Uint8Array;      // gridSize x gridSize
  colorTintSize: number;      // COLOR_TEMPLATE_SIZE (256)
  colorTintRgb: Uint8Array;   // 256 x 256 x 3 smoothed natural palette tint
  /** Water detection mask (ocean + coherent inland water) for river-width & water analysis. */
  waterDetectMask: Uint8Array; // 256 x 256 (1 = open water)
  /** Confirmed edge-connected open sea / ocean mask (256 x 256, 1 = ocean/sea). */
  oceanMask: Uint8Array;
  /** Coastal shallow water mask (256 x 256, 1 = ocean pixels near land or turquoise shallows). */
  coastalShallowMask: Uint8Array;
  /** Coherent inland water bodies (lakes/wide rivers) not touching map boundary (256 x 256). */
  inlandWaterMask: Uint8Array;
  /** Real-life satellite-detected sandy, chalky, silty, or muddy flat beach & shallow marsh shores (256 x 256). */
  sandyMudBeachMask: Uint8Array;
}

interface AreaImageStats {
  pLum10: number;
  pLum25: number;
  pLum50: number;
  pLum75: number;
  pLum85: number;
  pLum90: number;
  pLum95: number;
  lumRange: number;
  vegLumMed: number;
  vegLumP68: number;
  medStd: number;
  pStd75: number;
  hasContrast: boolean;
  hasValidData: boolean;
}

interface PixelFeatures {
  rawR: number;
  rawG: number;
  rawB: number;
  rawLum: number;
  r: number;
  g: number;
  b: number;
  lum: number;
  sat: number;
  nExg: number;
  nGR: number;
  nGB: number;
  localStd: number;
  relLum: number;
  slopeDeg: number;
  elevM: number;
  minElev: number;
  maxElev: number;
  treeLineM: number;
  nearOcean?: boolean;
  hotDesert01?: number;
  stats: AreaImageStats;
}

export interface SampleDiagEntry {
  x: number;
  z: number;
  rawRgb: [number, number, number];
  corrRgb: [number, number, number];
  lum: number;
  corrLum: number;
  sat: number;
  nExg: number;
  localStd: number;
  slopeDeg: number;
  elevM: number;
  rule: string;
  biome: BiomeCode;
}

function isRoadLikeLine(
  imgLums: Float32Array,
  imgSats: Float32Array,
  imgNExg: Float32Array,
  slopeDeg: number,
  size: number,
  x: number,
  z: number,
): boolean {
  if (x < 2 || z < 2 || x >= size - 2 || z >= size - 2) return false;
  // Never reject steep mountain ridges or textured cliffs as paved roads
  if (slopeDeg > 20) return false;
  const idx = z * size + x;
  const sat = imgSats[idx];
  const lum = imgLums[idx];
  // Roads/pavements are low-saturation, non-vegetated, and lighter than surrounding ground
  if (sat > 0.16 || lum < 68 || lum > 224 || imgNExg[idx] > 0.055) return false;

  const checkAxis = (dx: number, dz: number): boolean => {
    const a = (z - dz) * size + (x - dx);
    const b = (z + dz) * size + (x + dx);
    const d1 = lum - imgLums[a];
    const d2 = lum - imgLums[b];
    const a2 = (z - dz * 2) * size + (x - dx * 2);
    const b2 = (z + dz * 2) * size + (x + dx * 2);
    const contrast = Math.min(Math.abs(d1), Math.abs(d2));
    const wideContrast = Math.min(Math.abs(lum - imgLums[a2]), Math.abs(lum - imgLums[b2]));
    const sameSign = (d1 > 12 && d2 > 12) || (d1 < -14 && d2 < -14);
    return sameSign && (contrast > 16 || wideContrast > 20);
  };

  return checkAxis(1, 0) || checkAxis(0, 1) || checkAxis(1, 1) || checkAxis(1, -1);
}

function isBuildingLikePatch(
  r: number,
  g: number,
  b: number,
  lum: number,
  sat: number,
  nExg: number,
  slopeDeg: number,
  localVar: number,
  nearOcean = false,
): boolean {
  if (slopeDeg > 17 || nExg > 0.06) return false;
  // Bright gray concrete roofs or stark white flats with crisp local contrast
  // (Skip near ocean so natural fractured white/grey limestone rocky shores aren't erased as buildings.)
  if (!nearOcean && sat < 0.12 && lum > 110 && lum < 235 && localVar > 16) return true;
  // Terracotta / red-tiled urban roofs on flat ground
  if (r > g + 34 && r > b + 42 && lum > 78 && lum < 178 && localVar > 12) return true;
  return false;
}

function percentileSorted(sorted: Float32Array, count: number, p: number): number {
  if (count <= 0) return 0;
  const idx = clamp(Math.floor(p * (count - 1)), 0, count - 1);
  return sorted[idx];
}

function estimateSunDirectionFromHillshade(
  rawLum: Float32Array,
  valid: Uint8Array,
  normX: Float32Array,
  normY: Float32Array,
  normZ: Float32Array,
  size: number,
): { sunX: number; sunY: number; sunZ: number; strength: number } | null {
  const total = size * size;
  let sumL = 0;
  let sumNx = 0;
  let sumNz = 0;
  let cnt = 0;

  for (let i = 0; i < total; i++) {
    if (!valid[i]) continue;
    const lum = rawLum[i];
    // Skip deep shadows & bright clouds/limestone snowfields so slope lighting dominates correlation
    if (lum < 14 || lum > 195) continue;
    // Require meaningful terrain slope so flat noise doesn't steer the sun vector
    if (normY[i] > 0.97) continue;
    sumL += lum;
    sumNx += normX[i];
    sumNz += normZ[i];
    cnt++;
  }
  if (cnt < 256) return null;

  const meanL = sumL / cnt;
  const meanNx = sumNx / cnt;
  const meanNz = sumNz / cnt;
  let covX = 0;
  let covZ = 0;
  let varNx = 0;
  let varNz = 0;

  for (let i = 0; i < total; i++) {
    if (!valid[i]) continue;
    const lum = rawLum[i];
    if (lum < 14 || lum > 195 || normY[i] > 0.97) continue;
    const dl = lum - meanL;
    const dx = normX[i] - meanNx;
    const dz = normZ[i] - meanNz;
    covX += dl * dx;
    covZ += dl * dz;
    varNx += dx * dx;
    varNz += dz * dz;
  }

  const corrX = covX / Math.max(1e-4, Math.sqrt(varNx * cnt));
  const corrZ = covZ / Math.max(1e-4, Math.sqrt(varNz * cnt));
  const corrMag = Math.hypot(corrX, corrZ);
  // Weak correlation implies flat imagery or overcast lighting -> skip hillshade correction
  if (corrMag < 1.2) return null;

  // Typical mid-latitude satellite capture sun elevation (~38 deg)
  const sunElevRad = (38 * Math.PI) / 180;
  const cosE = Math.cos(sunElevRad);
  const sinE = Math.sin(sunElevRad);
  const sunX = (corrX / corrMag) * cosE;
  const sunZ = (corrZ / corrMag) * cosE;
  const sunY = sinE;
  return { sunX, sunY, sunZ, strength: clamp((corrMag - 1.2) / 10.0, 0.25, 1.0) };
}

function computeAreaStats(
  corrLum: Float32Array,
  localStd: Float32Array,
  nExg: Float32Array,
  nGB: Float32Array,
  sat: Float32Array,
  valid: Uint8Array,
  size: number,
): AreaImageStats {
  const total = size * size;
  const lumTmp = new Float32Array(total);
  const stdTmp = new Float32Array(total);
  const vegLumTmp = new Float32Array(total);
  let lumCnt = 0;
  let stdCnt = 0;
  let vegCnt = 0;

  for (let i = 0; i < total; i++) {
    if (!valid[i]) continue;
    const l = corrLum[i];
    if (l <= 4) continue;
    lumTmp[lumCnt++] = l;
    const s = localStd[i];
    if (s >= 0) stdTmp[stdCnt++] = s;
    // Sample clearly vegetated pixels for per-area vegetation brightness anchoring
    if (nExg[i] > 0.05 && nGB[i] > 0.08 && sat[i] > 0.14 && l > 14 && l < 190) {
      vegLumTmp[vegCnt++] = l;
    }
  }

  if (lumCnt < 16) {
    return {
      pLum10: 40,
      pLum25: 60,
      pLum50: 85,
      pLum75: 120,
      pLum85: 145,
      pLum90: 165,
      pLum95: 190,
      lumRange: 125,
      vegLumMed: 85,
      vegLumP68: 105,
      medStd: 8,
      pStd75: 14,
      hasContrast: false,
      hasValidData: false,
    };
  }

  const lums = lumTmp.subarray(0, lumCnt).sort();
  const stds = stdTmp.subarray(0, stdCnt).sort();
  const pLum10 = percentileSorted(lums, lumCnt, 0.10);
  const pLum25 = percentileSorted(lums, lumCnt, 0.25);
  const pLum50 = percentileSorted(lums, lumCnt, 0.50);
  const pLum75 = percentileSorted(lums, lumCnt, 0.75);
  const pLum85 = percentileSorted(lums, lumCnt, 0.85);
  const pLum90 = percentileSorted(lums, lumCnt, 0.90);
  const pLum95 = percentileSorted(lums, lumCnt, 0.95);
  const lumRange = Math.max(1, pLum90 - pLum10);
  const hasContrast = lumRange >= 24;

  let vegLumMed = pLum50;
  let vegLumP68 = lerp(pLum50, pLum75, 0.7);
  if (vegCnt >= 24) {
    const vLums = vegLumTmp.subarray(0, vegCnt).sort();
    vegLumMed = percentileSorted(vLums, vegCnt, 0.50);
    vegLumP68 = percentileSorted(vLums, vegCnt, 0.68);
  }

  const medStd = Math.max(1.5, percentileSorted(stds, stdCnt, 0.50));
  const pStd75 = Math.max(medStd + 1, percentileSorted(stds, stdCnt, 0.75));

  return {
    pLum10,
    pLum25,
    pLum50,
    pLum75,
    pLum85,
    pLum90,
    pLum95,
    lumRange,
    vegLumMed,
    vegLumP68,
    medStd,
    pStd75,
    hasContrast,
    hasValidData: true,
  };
}

function classifyLandPixelWithRule(p: PixelFeatures): { code: BiomeCode; rule: string } {
  const { rawR, rawG, rawB, rawLum, r, g, b, lum, sat, nExg, nGR, nGB, localStd, relLum, slopeDeg, elevM, minElev, maxElev, treeLineM, stats } = p;

  const elevSpan = Math.max(1, maxElev - minElev);
  const altRatio = elevM / Math.max(120, treeLineM);
  const belowTreeLine = altRatio < 1.0;
  const isHotDesert = (p.hotDesert01 ?? 0) > 0.35 && altRatio < 0.84;

  // Deterministic pixel-independent slope fade above 45 deg below treeline (45..52 deg)
  const forestAllowedBySlope = slopeDeg <= 45;
  const inSlopeFadeBand = slopeDeg > 45 && slopeDeg <= 52;

  // 1. Extreme sheer cliffs are always rock
  if (slopeDeg > 52) {
    return { code: BIOME_ROCK, rule: 'sheer_cliff_rock' };
  }

  // 2. High-altitude pale limestone / neutral grey scree (before cloud reject so peaks stay rock!)
  const isNeutralGrey = sat < 0.16 && nExg < 0.04;
  const isVeryPaleGrey = sat < 0.14 && nExg < 0.025 && rawLum > 175;
  if (altRatio >= 0.88 && (isVeryPaleGrey || (isNeutralGrey && (relLum > 0.42 || rawLum > 118)))) {
    return { code: BIOME_ROCK, rule: 'alpine_limestone_scree' };
  }
  // Steep bare grey scree/rock chutes even slightly below the alpine zone
  if (isNeutralGrey && slopeDeg > 28 && (rawLum > 82 || relLum > 0.32)) {
    return { code: BIOME_ROCK, rule: 'steep_scree_rock' };
  }
  // Coastal cliffs & wide stony/rocky limestone shores meeting open sea remain rock (never forest or mud)
  if (p.nearOcean) {
    if (slopeDeg >= 12 && nExg < 0.045 && sat < 0.28) {
      return { code: BIOME_ROCK, rule: 'coastal_cliff_rock' };
    }
    const isWarmCoastalSand =
      slopeDeg < 9 &&
      rawLum > 145 &&
      rawR > rawG + 10 &&
      rawG > rawB + 16 &&
      sat > 0.16 &&
      nExg < 0.055;
    const lowCoastalBand = elevM <= minElev + 52 || altRatio < 0.22;
    const maxLimestoneLum = Math.min(212, Math.max(195, stats.pLum95 - 8));
    if (
      !isWarmCoastalSand &&
      lowCoastalBand &&
      nExg < 0.042 &&
      nGB < 0.09 &&
      sat < 0.24 &&
      rawLum <= maxLimestoneLum &&
      (rawLum > 105 || relLum > 0.45 || slopeDeg >= 9)
    ) {
      return { code: BIOME_ROCK, rule: 'coastal_stony_shore' };
    }
  }

  // 3. Clouds on lower / moderate terrain (filled later from nearby terrain)
  //    In hot deserts, avoid rejecting bright warm sand/salt flats as clouds.
  const cloudLumCut = isHotDesert ? 226 : Math.max(195, stats.pLum95 - 8);
  const cloudSatCut = isHotDesert ? 0.08 : 0.18;
  if (rawLum > cloudLumCut && sat < cloudSatCut && altRatio < 0.90 && slopeDeg < 26) {
    return { code: BIOME_UNKNOWN, rule: 'cloud_reject' };
  }

  // 4. Strong water-blue pixels (water comes strictly from heightmap hydrology, never imagery)
  if (rawB > rawG + 10 && rawB > rawR + 18 && rawLum < 145) {
    // On steep shaded mountain flanks below treeline this is bluish forest shadow, never water
    if (slopeDeg >= 12 && belowTreeLine) {
      return { code: BIOME_UNKNOWN, rule: 'shaded_blue_slope' };
    }
    return { code: BIOME_UNKNOWN, rule: 'blue_water_reject' };
  }

  // 5. Above treeline: rock/scree vs alpine meadow (no tall forest above timberline)
  if (altRatio >= 1.02) {
    if (slopeDeg > 33) {
      return { code: BIOME_ROCK, rule: 'above_tl_steep_rock' };
    }
    if (nExg >= 0.055 && nGB > 0.07) {
      return { code: BIOME_GRASS, rule: 'alpine_meadow' };
    }
    if (sat < 0.18 && nExg < 0.05) {
      return { code: BIOME_ROCK, rule: 'above_tl_scree' };
    }
    return { code: BIOME_UNKNOWN, rule: 'above_tl_unknown' };
  }

  // 6. Very dark deep shadows — protect dark grainy evergreens below treeline first!
  const grainRatio = localStd / Math.max(2, stats.medStd);
  const isDarkConiferSignal =
    belowTreeLine &&
    nGB > 0.04 &&
    nGR > -0.15 &&
    (nExg > 0.025 || (grainRatio >= 0.72 && relLum < 0.55));
  const darkShadowFloor = Math.max(12, Math.min(28, stats.pLum10 * 0.58));
  if (lum < darkShadowFloor && !isDarkConiferSignal) {
    return { code: BIOME_UNKNOWN, rule: 'deep_shadow_reject' };
  }

  // 7. Vegetation (green, warm/autumn-tinted, hillshade-recovered forest, and arid oasis palms!)
  //    nExg = (2g - r - b)/(r+g+b) is invariant to brightness & catches warm Esri Austrian imagery
  //    where forest has r slightly above g (e.g. rgb 79,66,33 -> nExg=+0.11, nGB=+0.33).
  const isChlorophyllVeg = nExg > 0.05 && nGB > 0.07;
  const isHotDesertOasisVeg =
    isHotDesert &&
    belowTreeLine &&
    nExg > 0.028 &&
    nGB > 0.048 &&
    g >= r * 0.90 &&
    g >= b + 2 &&
    lum < Math.max(152, stats.pLum75 - 8);
  const isShadedHazyVeg =
    !isHotDesert &&
    belowTreeLine &&
    nExg > 0.015 &&
    g >= r * 0.88 &&
    g >= b * 0.94 &&
    (relLum < 0.58 || lum < 105) &&
    grainRatio >= 0.58;
  const isDarkGrainyForest =
    !isHotDesert &&
    belowTreeLine &&
    nGB > 0.04 &&
    nGR > -0.16 &&
    sat > 0.10 &&
    relLum < 0.44 &&
    grainRatio >= 0.85 &&
    lum < 104;

  if (isChlorophyllVeg || isHotDesertOasisVeg || isShadedHazyVeg || isDarkGrainyForest) {
    // Above 45 deg fade band: keep rock only where slope becomes precipitous & smoother/brighter
    if (inSlopeFadeBand) {
      const fadeT = (slopeDeg - 45) / 7; // 0..1 across 45..52 deg
      const holdForest = (relLum < 0.42 - fadeT * 0.30 || (grainRatio > 0.9 + fadeT * 0.55 && nExg > 0.07));
      if (!holdForest) {
        return { code: BIOME_ROCK, rule: 'veg_slope_fade_rock' };
      }
      return { code: BIOME_FOREST, rule: 'veg_slope_fade_forest' };
    }

    // Separate forest (dark & grainy) from meadow (lighter & smoother) using area-normalized metrics
    let isForest: boolean;
    if (!stats.hasContrast) {
      // Uniform / synthetic low-contrast test fixture fallback
      isForest = lum < 96;
    } else if (isHotDesert) {
      // In bright desert imagery, palm canopy stands out darker/grainier than irrigated alfalfa plots
      isForest =
        forestAllowedBySlope &&
        (lum < Math.max(114, stats.pLum50 * 0.74) || (grainRatio >= 0.72 && nExg > 0.04));
    } else {
      // Anchor vegetation luminance per area so dark scenes (Ceahlau, med=44) and bright scenes
      // (Hinterstoder, med=80) both separate dark canopy from lighter meadows consistently.
      const forestAnchor = clamp(lerp(stats.vegLumMed, stats.vegLumP68, 0.48), 52, 128);
      const brightClear = Math.max(forestAnchor + 14, stats.vegLumP68 + 16);
      const lumDarkScore = clamp((brightClear - lum) / Math.max(20, brightClear - stats.pLum10 * 0.85), -0.8, 1.0);
      const textureScore = clamp((grainRatio - 0.82) * 0.55, -0.35, 0.48);
      // Warm-tinted dark dense spruce/beech canopy (low blue, moderate green) biases toward forest
      const canopyHueBonus = nExg > 0.06 && lum < Math.max(108, forestAnchor + 12) ? 0.16 : 0;
      const forestScore = lumDarkScore * 0.72 + textureScore * 0.42 + canopyHueBonus;

      // Light, smooth, bright-green valley/alpine meadows cleanly fall below threshold
      const isClearlyLightSmoothMeadow =
        lum > Math.max(114, stats.vegLumP68 + 14) &&
        grainRatio < 0.95 &&
        relLum > 0.50;

      if (isClearlyLightSmoothMeadow) {
        isForest = false;
      } else if (altRatio >= 0.92 && altRatio < 1.02) {
        // Near treeline transition (92%..100%): only darker/grainier pockets stay forest
        isForest = forestScore > 0.46;
      } else {
        isForest = forestScore > 0.24 || (lum < Math.min(92, stats.vegLumMed + 8) && grainRatio > 0.65);
      }
    }

    if (isForest && (forestAllowedBySlope || inSlopeFadeBand)) {
      return {
        code: BIOME_FOREST,
        rule: isDarkGrainyForest && !isChlorophyllVeg ? 'dark_grainy_forest' : isShadedHazyVeg && !isChlorophyllVeg ? 'shaded_veg_forest' : 'veg_forest',
      };
    }
    return { code: BIOME_GRASS, rule: 'veg_meadow' };
  }

  // 7b. Hot-desert non-vegetated terrain (works at any desert plateau altitude, e.g. Skoura 1180 m, Sahara 700 m)
  if (isHotDesert) {
    if ((slopeDeg >= 18 && sat < 0.16 && nExg < 0.035) || (slopeDeg > 34 && nExg < 0.04)) {
      return { code: BIOME_ROCK, rule: 'desert_cliff_rock' };
    }
    if (
      slopeDeg < 28 &&
      nExg < 0.035 &&
      rawR >= rawG - 2 &&
      rawG >= rawB - 2 &&
      rawLum >= 82 &&
      (rawR - rawB >= 8 || sat >= 0.11)
    ) {
      return { code: BIOME_SAND, rule: 'hot_desert_sand' };
    }
    if (slopeDeg < 34 && nExg < 0.025 && rawR > rawG && rawG >= rawB) {
      return { code: BIOME_SOIL, rule: 'hot_desert_soil' };
    }
    if (slopeDeg < 24 && nExg < 0.03) {
      return { code: rawLum >= 118 ? BIOME_SAND : BIOME_SOIL, rule: 'hot_desert_regolith' };
    }
    return { code: BIOME_ROCK, rule: 'desert_slope_rock' };
  }

  // 8. Sand: STRICT — very bright, warm, flat ground at low altitude only!
  const lowAltLimit = minElev + Math.min(260, elevSpan * 0.22);
  if (
    slopeDeg < 9 &&
    elevM < lowAltLimit &&
    altRatio < 0.35 &&
    rawLum > Math.max(158, Math.min(182, stats.pLum85)) &&
    lum > 152 &&
    rawR > rawG + 10 &&
    rawG > rawB + 16 &&
    sat > 0.16 &&
    nExg < 0.055
  ) {
    return { code: BIOME_SAND, rule: 'low_flat_bright_sand' };
  }

  // 9. Dry ground / soil: STRICT — strong reddish-brown non-vegetated evidence only,
  //    never because of autumn or hazy imagery.
  if (
    nExg < -0.015 &&
    r > g * 1.12 &&
    g > b * 1.06 &&
    sat > 0.20 &&
    lum >= Math.max(42, pLum15Fallback(stats)) &&
    slopeDeg < 38
  ) {
    return { code: BIOME_SOIL, rule: 'strong_brown_soil' };
  }

  // 10. Steep non-vegetated slopes (e.g. rocky gullies & talus faces) -> rock
  if (slopeDeg > 34 && nExg < 0.04) {
    return { code: BIOME_ROCK, rule: 'steep_bare_rock' };
  }

  // 11. Pale/grey flat ground below treeline -> unknown (fills from vegetation, favoring forest)
  return { code: BIOME_UNKNOWN, rule: 'fallback_unknown' };
}

// Helper avoiding adding an extra field to the serialized stats struct
function pLum15Fallback(stats: AreaImageStats): number {
  return lerp(stats.pLum10, stats.pLum25, 0.33);
}

// Bind helper cleanly on lookup via direct call instead of prototype mutation
function classifyLandPixel(p: PixelFeatures): { code: BiomeCode; rule: string } {
  // Attach safe inline access without modifying interface
  return classifyLandPixelWithRule(p);
}

/** O(N) BFS frontier fill for UNKNOWN biome & smoothed RGB tint.
 *  Below treeline: favors BIOME_FOREST and NEVER fills with BIOME_SAND.
 *  Above treeline: allows rock/scree & alpine meadow, NEVER fills with BIOME_SAND.
 */
function fillUnknownBiomeAndTint(
  biome: Uint8Array,
  tintRgb: Uint8Array,
  heights: Float32Array,
  size: number,
  spacingM: number,
  treeLineM: number,
  hotDesertMask?: Uint8Array,
): void {
  const total = size * size;
  const counts = new Int32Array(7);
  const queued = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  for (let z = 0; z < size; z++) {
    const row = z * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      if (biome[idx] !== BIOME_UNKNOWN) continue;
      if (
        (x > 0 && biome[idx - 1] !== BIOME_UNKNOWN) ||
        (x + 1 < size && biome[idx + 1] !== BIOME_UNKNOWN) ||
        (z > 0 && biome[idx - size] !== BIOME_UNKNOWN) ||
        (z + 1 < size && biome[idx + size] !== BIOME_UNKNOWN)
      ) {
        queued[idx] = 1;
        queue[tail++] = idx;
      }
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    if (biome[idx] !== BIOME_UNKNOWN) continue;
    const x = idx % size;
    const z = (idx / size) | 0;
    const elevM = heights[idx];
    const belowTl = elevM < treeLineM * 0.98;
    const isDes = hotDesertMask ? hotDesertMask[idx] === 1 : false;
    const xw = Math.max(0, x - 1);
    const xe = Math.min(size - 1, x + 1);
    const zn = Math.max(0, z - 1);
    const zs = Math.min(size - 1, z + 1);
    const dhdx = (heights[z * size + xe] - heights[z * size + xw]) / Math.max(1, (xe - xw) * spacingM);
    const dhdz = (heights[zs * size + x] - heights[zn * size + x]) / Math.max(1, (zs - zn) * spacingM);
    const slopeDeg = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;

    counts.fill(0);
    let found = 0;
    let sr = 0;
    let sg = 0;
    let sb = 0;

    for (let dz = -1; dz <= 1; dz++) {
      const nz = z + dz;
      if (nz < 0 || nz >= size) continue;
      const nRow = nz * size;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= size) continue;
        const ni = nRow + nx;
        const c = biome[ni];
        if (c !== BIOME_UNKNOWN && c !== BIOME_WATER) {
          counts[c]++;
          sr += tintRgb[ni * 3];
          sg += tintRgb[ni * 3 + 1];
          sb += tintRgb[ni * 3 + 2];
          found++;
        } else if (c === BIOME_WATER) {
          counts[BIOME_WATER]++;
        }
      }
    }

    if (found > 0) {
      let bestCode: BiomeCode;
      if (isDes) {
        // Hot desert: preserve sand/soil/rock without inflating neighboring oasis trees across desert plateaus
        const sandScore = counts[BIOME_SAND] * 1.15;
        const soilScore = counts[BIOME_SOIL] * 1.05;
        const rockScore = counts[BIOME_ROCK] * (slopeDeg > 30 ? 1.25 : 0.90);
        const forestScore = counts[BIOME_FOREST] * 0.95;
        const grassScore = counts[BIOME_GRASS] * 0.95;
        if (sandScore === 0 && soilScore === 0 && rockScore === 0 && forestScore === 0 && grassScore === 0) {
          bestCode = slopeDeg > 34 ? BIOME_ROCK : BIOME_SAND;
        } else if (sandScore >= soilScore && sandScore >= rockScore && sandScore >= forestScore && sandScore >= grassScore) {
          bestCode = BIOME_SAND;
        } else if (soilScore >= rockScore && soilScore >= forestScore && soilScore >= grassScore) {
          bestCode = BIOME_SOIL;
        } else if (rockScore >= forestScore && rockScore >= grassScore) {
          bestCode = BIOME_ROCK;
        } else if (forestScore >= grassScore) {
          bestCode = BIOME_FOREST;
        } else {
          bestCode = BIOME_GRASS;
        }
      } else if (belowTl) {
        // Below treeline: NEVER fill unknown cells with sand/beach; favour vegetation (especially forest)
        const forestScore = counts[BIOME_FOREST] * 1.45;
        const grassScore = counts[BIOME_GRASS] * 1.0;
        const rockScore = counts[BIOME_ROCK] * (slopeDeg > 42 ? 1.15 : 0.72);
        const soilScore = counts[BIOME_SOIL] * 0.75;
        if (forestScore === 0 && grassScore === 0 && rockScore === 0 && soilScore === 0) {
          bestCode = slopeDeg > 46 ? BIOME_ROCK : BIOME_FOREST;
        } else if (forestScore >= grassScore && forestScore >= rockScore && forestScore >= soilScore) {
          bestCode = BIOME_FOREST;
        } else if (grassScore >= rockScore && grassScore >= soilScore) {
          bestCode = BIOME_GRASS;
        } else if (rockScore >= soilScore) {
          bestCode = BIOME_ROCK;
        } else {
          bestCode = BIOME_SOIL;
        }
      } else {
        // Above treeline: NEVER fill with sand; favour rock on slopes/peaks or grass in alpine meadows
        const rockScore = counts[BIOME_ROCK] * 1.2;
        const grassScore = counts[BIOME_GRASS] * 1.0;
        const soilScore = counts[BIOME_SOIL] * 0.7;
        if (rockScore === 0 && grassScore === 0 && soilScore === 0) {
          bestCode = slopeDeg > 28 ? BIOME_ROCK : BIOME_GRASS;
        } else if (rockScore >= grassScore && rockScore >= soilScore) {
          bestCode = BIOME_ROCK;
        } else if (grassScore >= soilScore) {
          bestCode = BIOME_GRASS;
        } else {
          bestCode = BIOME_SOIL;
        }
      }

      biome[idx] = bestCode;
      tintRgb[idx * 3] = Math.round(sr / found);
      tintRgb[idx * 3 + 1] = Math.round(sg / found);
      tintRgb[idx * 3 + 2] = Math.round(sb / found);

      if (x > 0 && biome[idx - 1] === BIOME_UNKNOWN && !queued[idx - 1]) { queued[idx - 1] = 1; queue[tail++] = idx - 1; }
      if (x + 1 < size && biome[idx + 1] === BIOME_UNKNOWN && !queued[idx + 1]) { queued[idx + 1] = 1; queue[tail++] = idx + 1; }
      if (z > 0 && biome[idx - size] === BIOME_UNKNOWN && !queued[idx - size]) { queued[idx - size] = 1; queue[tail++] = idx - size; }
      if (z + 1 < size && biome[idx + size] === BIOME_UNKNOWN && !queued[idx + size]) { queued[idx + size] = 1; queue[tail++] = idx + size; }
    } else if (counts[BIOME_WATER] >= 4) {
      // Interior glint/boat speckle completely surrounded by confirmed ocean stays water
      biome[idx] = BIOME_WATER;
      if (x > 0 && biome[idx - 1] === BIOME_UNKNOWN && !queued[idx - 1]) { queued[idx - 1] = 1; queue[tail++] = idx - 1; }
      if (x + 1 < size && biome[idx + 1] === BIOME_UNKNOWN && !queued[idx + 1]) { queued[idx + 1] = 1; queue[tail++] = idx + 1; }
      if (z > 0 && biome[idx - size] === BIOME_UNKNOWN && !queued[idx - size]) { queued[idx - size] = 1; queue[tail++] = idx - size; }
      if (z + 1 < size && biome[idx + size] === BIOME_UNKNOWN && !queued[idx + size]) { queued[idx + size] = 1; queue[tail++] = idx + size; }
    }
  }

  // Fallback for any huge cloud-covered/missing area using elevation & slope (never sand outside desert, never overwriting water)
  for (let z = 0; z < size; z++) {
    const row = z * size;
    const zn = Math.max(0, z - 1);
    const zs = Math.min(size - 1, z + 1);
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      if (biome[idx] !== BIOME_UNKNOWN) continue;
      const xw = Math.max(0, x - 1);
      const xe = Math.min(size - 1, x + 1);
      const dhdx = (heights[row + xe] - heights[row + xw]) / Math.max(1, (xe - xw) * spacingM);
      const dhdz = (heights[zs * size + x] - heights[zn * size + x]) / Math.max(1, (zs - zn) * spacingM);
      const slopeDeg = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;
      const isDes = hotDesertMask ? hotDesertMask[idx] === 1 : false;
      const belowTl = heights[idx] < treeLineM * 0.98;
      if (isDes) {
        if (slopeDeg > 34) {
          biome[idx] = BIOME_ROCK;
          tintRgb[idx * 3] = 128; tintRgb[idx * 3 + 1] = 114; tintRgb[idx * 3 + 2] = 98;
        } else {
          biome[idx] = BIOME_SAND;
          tintRgb[idx * 3] = 194; tintRgb[idx * 3 + 1] = 166; tintRgb[idx * 3 + 2] = 124;
        }
      } else if (belowTl) {
        if (slopeDeg > 46) {
          biome[idx] = BIOME_ROCK;
          tintRgb[idx * 3] = 124; tintRgb[idx * 3 + 1] = 118; tintRgb[idx * 3 + 2] = 110;
        } else {
          biome[idx] = BIOME_FOREST;
          tintRgb[idx * 3] = 66; tintRgb[idx * 3 + 1] = 88; tintRgb[idx * 3 + 2] = 48;
        }
      } else {
        if (slopeDeg > 28) {
          biome[idx] = BIOME_ROCK;
          tintRgb[idx * 3] = 136; tintRgb[idx * 3 + 1] = 134; tintRgb[idx * 3 + 2] = 128;
        } else {
          biome[idx] = BIOME_GRASS;
          tintRgb[idx * 3] = 102; tintRgb[idx * 3 + 1] = 118; tintRgb[idx * 3 + 2] = 68;
        }
      }
    }
  }
}

/** 3-pass box blur on the colour tint template so satellite details are completely erased. */
function blurTintRgb(rgb: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  let src: Uint8Array<ArrayBuffer> = new Uint8Array(rgb);
  let dst: Uint8Array<ArrayBuffer> = new Uint8Array(rgb.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let z = 0; z < size; z++) {
      const z0 = Math.max(0, z - 2);
      const z1 = Math.min(size - 1, z + 2);
      for (let x = 0; x < size; x++) {
        const x0 = Math.max(0, x - 2);
        const x1 = Math.min(size - 1, x + 2);
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        for (let nz = z0; nz <= z1; nz++) {
          const row = nz * size;
          for (let nx = x0; nx <= x1; nx++) {
            const o = (row + nx) * 3;
            sr += src[o];
            sg += src[o + 1];
            sb += src[o + 2];
            cnt++;
          }
        }
        const di = (z * size + x) * 3;
        dst[di] = Math.round(sr / cnt);
        dst[di + 1] = Math.round(sg / cnt);
        dst[di + 2] = Math.round(sb / cnt);
      }
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  return src;
}

/**
 * Builds the filtered biome mask (upsampled to gridSize) and smoothed regional RGB tint
 * template (256x256) strictly from satellite imagery + heightmap slope/hillshade (zero OSM).
 */
export function buildBiomeAndColorTemplate(
  imageryTiles: Map<string, RgbaImage>,
  heights: Float32Array,
  gridSize: number,
  sizeM: number,
  minElev: number,
  maxElev: number,
  origin: WorldOrigin,
  onProgress?: (frac: number) => void,
): BiomeTemplateResult {
  const tplSize = COLOR_TEMPLATE_SIZE;
  const tplTotal = tplSize * tplSize;
  const tplSpacingM = sizeM / (tplSize - 1);
  const half = sizeM * 0.5;
  const treeLineM = estimateTreeLineM(origin.lat);
  const baseClimate = lookupClimateWeights(origin.lat, origin.lon);
  const hotDesertMask = baseClimate.hotDesert > 0.35 ? new Uint8Array(tplTotal) : undefined;

  const tplHeights = new Float32Array(tplTotal);
  const tplValid = new Uint8Array(tplTotal);
  const tplRawRgb = new Uint8Array(tplTotal * 3);
  const tplRawLum = new Float32Array(tplTotal);
  const tplCorrRgb = new Float32Array(tplTotal * 3);
  const tplCorrLum = new Float32Array(tplTotal);
  const tplSat = new Float32Array(tplTotal);
  const tplNExg = new Float32Array(tplTotal);
  const tplNGR = new Float32Array(tplTotal);
  const tplNGB = new Float32Array(tplTotal);
  const tplSlope = new Float32Array(tplTotal);
  const tplNormX = new Float32Array(tplTotal);
  const tplNormY = new Float32Array(tplTotal);
  const tplNormZ = new Float32Array(tplTotal);
  const tplLocalStd = new Float32Array(tplTotal);
  const tplBiome = new Uint8Array(tplTotal);
  const rgb: [number, number, number] = [0, 0, 0];

  // 1. Sample imagery & elevation (bilinear) onto the 256x256 template grid
  for (let z = 0; z < tplSize; z++) {
    const wz = -half + (z / (tplSize - 1)) * sizeM;
    const fz = (z / (tplSize - 1)) * (gridSize - 1);
    const z0 = Math.min(gridSize - 1, Math.floor(fz));
    const z1 = Math.min(gridSize - 1, z0 + 1);
    const az = fz - z0;
    const r0 = z0 * gridSize;
    const r1 = z1 * gridSize;
    for (let x = 0; x < tplSize; x++) {
      const wx = -half + (x / (tplSize - 1)) * sizeM;
      const fx = (x / (tplSize - 1)) * (gridSize - 1);
      const x0 = Math.min(gridSize - 1, Math.floor(fx));
      const x1 = Math.min(gridSize - 1, x0 + 1);
      const ax = fx - x0;
      const idx = z * tplSize + x;
      const h0 = heights[r0 + x0] * (1 - ax) + heights[r0 + x1] * ax;
      const h1 = heights[r1 + x0] * (1 - ax) + heights[r1 + x1] * ax;
      tplHeights[idx] = h0 * (1 - az) + h1 * az;
      if (sampleImageryMosaic(imageryTiles, origin, wx, wz, rgb)) {
        const r = rgb[0];
        const g = rgb[1];
        const b = rgb[2];
        tplValid[idx] = 1;
        tplRawRgb[idx * 3] = r;
        tplRawRgb[idx * 3 + 1] = g;
        tplRawRgb[idx * 3 + 2] = b;
        tplRawLum[idx] = r * 0.299 + g * 0.587 + b * 0.114;
      } else {
        tplBiome[idx] = BIOME_UNKNOWN;
      }
    }
  }

  // 2. Compute terrain normals & slopes from heightmap
  for (let z = 0; z < tplSize; z++) {
    const row = z * tplSize;
    const zn = Math.max(0, z - 1);
    const zs = Math.min(tplSize - 1, z + 1);
    for (let x = 0; x < tplSize; x++) {
      const idx = row + x;
      const xw = Math.max(0, x - 1);
      const xe = Math.min(tplSize - 1, x + 1);
      const dhdx = (tplHeights[row + xe] - tplHeights[row + xw]) / Math.max(1, (xe - xw) * tplSpacingM);
      const dhdz = (tplHeights[zs * tplSize + x] - tplHeights[zn * tplSize + x]) / Math.max(1, (zs - zn) * tplSpacingM);
      const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);
      tplNormX[idx] = -dhdx * invLen;
      tplNormY[idx] = invLen;
      tplNormZ[idx] = -dhdz * invLen;
      tplSlope[idx] = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;
    }
  }

  // 3. Estimate dominant imagery sun vector & correct hillshade darkening + blue shadow cast
  const sun = estimateSunDirectionFromHillshade(tplRawLum, tplValid, tplNormX, tplNormY, tplNormZ, tplSize);
  const ambient = 0.36;
  const flatIllum = sun ? ambient + (1 - ambient) * sun.sunY : 1;

  for (let i = 0; i < tplTotal; i++) {
    if (!tplValid[i]) continue;
    let r = tplRawRgb[i * 3];
    let g = tplRawRgb[i * 3 + 1];
    let b = tplRawRgb[i * 3 + 2];

    if (sun) {
      const cosTheta = tplNormX[i] * sun.sunX + tplNormY[i] * sun.sunY + tplNormZ[i] * sun.sunZ;
      const illum = clamp(ambient + (1 - ambient) * Math.max(0, cosTheta), 0.24, 1.35);
      const rawGain = clamp(flatIllum / illum, 0.72, 2.25);
      const gain = lerp(1.0, rawGain, sun.strength * 0.82);
      r = clamp(r * gain, 0, 255);
      g = clamp(g * gain, 0, 255);
      b = clamp(b * gain, 0, 255);

      // Neutralize cool sky-blue cast on deeply shaded slopes so bluish forest stays recognizable
      if (cosTheta < sun.sunY - 0.08) {
        const shadeDepth = clamp((sun.sunY - cosTheta) * sun.strength, 0, 1);
        const deBlue = 1.0 - shadeDepth * 0.16;
        b *= deBlue;
        g = clamp(g * (1.0 + shadeDepth * 0.03), 0, 255);
      }
    }

    tplCorrRgb[i * 3] = r;
    tplCorrRgb[i * 3 + 1] = g;
    tplCorrRgb[i * 3 + 2] = b;
    tplCorrLum[i] = r * 0.299 + g * 0.587 + b * 0.114;

    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    tplSat[i] = maxC > 0 ? (maxC - minC) / maxC : 0;
    const sumRgb = Math.max(1, r + g + b);
    tplNExg[i] = (2 * g - r - b) / sumRgb;
    tplNGR[i] = (g - r) / Math.max(1, g + r);
    tplNGB[i] = (g - b) / Math.max(1, g + b);
  }

  // 4. Local 3x3 luminance std-dev (texture/grain feature: forest is grainy, meadow is smoother)
  for (let z = 0; z < tplSize; z++) {
    const z0 = Math.max(0, z - 1);
    const z1 = Math.min(tplSize - 1, z + 1);
    for (let x = 0; x < tplSize; x++) {
      const idx = z * tplSize + x;
      if (!tplValid[idx]) {
        tplLocalStd[idx] = -1;
        continue;
      }
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(tplSize - 1, x + 1);
      let s1 = 0;
      let s2 = 0;
      let cnt = 0;
      for (let nz = z0; nz <= z1; nz++) {
        const row = nz * tplSize;
        for (let nx = x0; nx <= x1; nx++) {
          const ni = row + nx;
          if (!tplValid[ni]) continue;
          const v = tplCorrLum[ni];
          s1 += v;
          s2 += v * v;
          cnt++;
        }
      }
      if (cnt > 1) {
        const mean = s1 / cnt;
        tplLocalStd[idx] = Math.sqrt(Math.max(0, s2 / cnt - mean * mean));
      } else {
        tplLocalStd[idx] = 0;
      }
    }
  }

  // 4b. Compute raw luminance 3x3 std-dev (un-amplified texture for separating smooth deep sea vs grainy forest shadows)
  const tplRawStd = new Float32Array(tplTotal);
  for (let z = 0; z < tplSize; z++) {
    const z0 = Math.max(0, z - 1);
    const z1 = Math.min(tplSize - 1, z + 1);
    for (let x = 0; x < tplSize; x++) {
      const idx = z * tplSize + x;
      if (!tplValid[idx]) continue;
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(tplSize - 1, x + 1);
      let s1 = 0;
      let s2 = 0;
      let cnt = 0;
      for (let nz = z0; nz <= z1; nz++) {
        const row = nz * tplSize;
        for (let nx = x0; nx <= x1; nx++) {
          const ni = row + nx;
          if (!tplValid[ni]) continue;
          const v = tplRawLum[ni];
          s1 += v;
          s2 += v * v;
          cnt++;
        }
      }
      if (cnt > 1) {
        const mean = s1 / cnt;
        tplRawStd[idx] = Math.sqrt(Math.max(0, s2 / cnt - mean * mean));
      }
    }
  }

  const stats = computeAreaStats(tplCorrLum, tplLocalStd, tplNExg, tplNGB, tplSat, tplValid, tplSize);
  onProgress?.(0.35);

  // 5a. Multi-feature water candidate detection (RGB + blue/cyan dominance + smooth texture + low slope)
  const rawWaterCand = new Uint8Array(tplTotal);
  const rawTurquoiseFlag = new Uint8Array(tplTotal);
  const rawDemFlatSeaFlag = new Uint8Array(tplTotal);
  const rawBlueDom = new Float32Array(tplTotal);
  const rawCyanDom = new Float32Array(tplTotal);

  for (let z = 0; z < tplSize; z++) {
    const row = z * tplSize;
    const zn = Math.max(0, z - 1);
    const zs = Math.min(tplSize - 1, z + 1);
    for (let x = 0; x < tplSize; x++) {
      const idx = row + x;
      if (!tplValid[idx]) continue;
      const xw = Math.max(0, x - 1);
      const xe = Math.min(tplSize - 1, x + 1);
      const slopeDeg = tplSlope[idx];
      const rawLum = tplRawLum[idx];
      const rawR = tplRawRgb[idx * 3];
      const rawG = tplRawRgb[idx * 3 + 1];
      const rawB = tplRawRgb[idx * 3 + 2];
      const rawMax = rawR > rawG ? (rawR > rawB ? rawR : rawB) : (rawG > rawB ? rawG : rawB);
      const rawMin = rawR < rawG ? (rawR < rawB ? rawR : rawB) : (rawG < rawB ? rawG : rawB);
      const rawSat = rawMax > 0 ? (rawMax - rawMin) / rawMax : 0;
      const rawSum = Math.max(1, rawR + rawG + rawB);
      const blueDom = (rawB - rawR) / rawSum;
      const cyanDom = ((rawG + rawB) * 0.5 - rawR) / rawSum;
      const rawExg = (2 * rawG - rawR - rawB) / rawSum;
      const rawStd = tplRawStd[idx];
      rawBlueDom[idx] = blueDom;
      rawCyanDom[idx] = cyanDom;

      const localVar =
        Math.abs(rawLum - tplRawLum[row + xw]) +
        Math.abs(rawLum - tplRawLum[row + xe]) +
        Math.abs(rawLum - tplRawLum[zn * tplSize + x]) +
        Math.abs(rawLum - tplRawLum[zs * tplSize + x]);

      // Reject steep terrain immediately
      if (slopeDeg >= 9.5) continue;

      // 4b) Shallow olive-green/silty inland lakes (e.g. Lake Balaton / Tihany Inner Lake: very smooth, flat, muted green-olive)
      const isOliveLakeWater =
        rawLum > 58 &&
        rawLum < 168 &&
        rawStd < 5.5 &&
        localVar * 0.5 < 8.5 &&
        slopeDeg < 2.2 &&
        rawG >= rawR + 4 &&
        rawG >= rawB * 0.92 &&
        rawSat < 0.46 &&
        rawExg > 0.01 &&
        rawExg < 0.24;

      // Reject obvious chlorophyll-dominant forest/meadow shadows (unless strictly flat, ultra-smooth olive lake water)
      const isChlorophyllShadow = !isOliveLakeWater && rawExg > 0.08 && rawB < rawG * 0.90;
      if (isChlorophyllShadow) continue;

      // 1) Deep navy / dark Mediterranean sea (very smooth, blue >= red, low slope)
      const isDeepSea =
        rawLum >= 1 &&
        rawLum <= 52 &&
        rawB >= rawR + 3 &&
        rawB >= rawG * 0.92 &&
        rawStd < 8.0 &&
        slopeDeg < 7.0;

      // 2) Standard blue ocean, sea, lake, or river
      const isBlueWater =
        rawLum > 10 &&
        rawLum < 176 &&
        ((rawB > rawR + 10 && rawB >= rawG * 0.90) || (blueDom > 0.09 && rawB >= rawG * 0.90)) &&
        rawStd < 16.0 &&
        slopeDeg < 9.0;

      // 3) Turquoise / aquamarine Mediterranean coastal shallows (green & blue both high and close together)
      const isTurquoiseWater =
        rawLum > 22 &&
        rawLum < 218 &&
        rawG > rawR + 16 &&
        rawB > rawR + 16 &&
        rawB >= rawG * 0.72 &&
        rawG >= rawB * 0.72 &&
        cyanDom > 0.095 &&
        rawStd < 18.0 &&
        slopeDeg < 8.0;

      // 4) Slate / overcast / murky flat water
      const isMurkyRiver =
        rawLum > 10 &&
        rawLum < 96 &&
        rawSat < 0.34 &&
        rawG >= rawR * 0.86 &&
        rawB >= rawR * 0.78 &&
        rawExg < 0.05 &&
        blueDom > -0.02 &&
        localVar * 0.5 < 16 &&
        rawStd < 10.0 &&
        slopeDeg < 7.0;
      const isSlateWater =
        rawLum > 10 &&
        rawLum < 138 &&
        rawB > rawR + 4 &&
        rawSat < 0.28 &&
        rawExg < 0.05 &&
        slopeDeg < 6.0 &&
        rawStd < 10.0;

      // 5) Flat sea-level DEM fallback for cloudy/grey/overcast/fallback-imagery seas & oceans
      //    (real AWS Terrarium oceans sit flat at ~0 m with near-zero slope and are not bright green grass)
      const isFlatSeaDem =
        Math.abs(tplHeights[idx]) <= 1.2 &&
        slopeDeg < 0.35 &&
        rawStd < 16.0 &&
        !(rawExg > 0.08 && rawLum >= 36);

      if (isTurquoiseWater) {
        rawTurquoiseFlag[idx] = 1;
      }
      if (isFlatSeaDem) {
        rawDemFlatSeaFlag[idx] = 1;
      }
      if (isDeepSea || isBlueWater || isTurquoiseWater || isMurkyRiver || isSlateWater || isOliveLakeWater || isFlatSeaDem) {
        rawWaterCand[idx] = 1;
      }
    }
  }

  // Remove isolated 1-pixel candidate speckles (keep continuous rivers, lakes & seas)
  const cleanCand = new Uint8Array(rawWaterCand);
  for (let z = 1; z < tplSize - 1; z++) {
    const row = z * tplSize;
    for (let x = 1; x < tplSize - 1; x++) {
      const idx = row + x;
      if (rawWaterCand[idx] !== 1) continue;
      const nb =
        rawWaterCand[idx - 1] +
        rawWaterCand[idx + 1] +
        rawWaterCand[idx - tplSize] +
        rawWaterCand[idx + tplSize];
      if (nb < 2) cleanCand[idx] = 0;
    }
  }
  rawWaterCand.set(cleanCand);

  // 5b. Connected-component analysis to separate open ocean/sea (edge-connected, low & flat)
  //     from inland lakes/rivers and reject stray shadows (mountain/forest).
  const oceanMask = new Uint8Array(tplTotal);
  const inlandWaterMask = new Uint8Array(tplTotal);
  const coastalShallowMask = new Uint8Array(tplTotal);
  const waterDetectMask = new Uint8Array(tplTotal);

  const visited = new Uint8Array(tplTotal);
  const compQueue = new Int32Array(tplTotal);
  const minOceanCells = Math.max(256, Math.round(tplTotal * 0.015));
  const minOceanBorderPx = Math.max(12, Math.round(tplSize * 0.06));

  for (let start = 0; start < tplTotal; start++) {
    if (visited[start] || rawWaterCand[start] !== 1) continue;
    let head = 0;
    let tail = 0;
    let borderPx = 0;
    let elevSum = 0;
    let slopeSum = 0;
    let stdSum = 0;
    let lumSum = 0;
    let blueCyanSum = 0;
    let turqCnt = 0;
    let demSeaCnt = 0;
    const compElevs: number[] = [];

    visited[start] = 1;
    compQueue[tail++] = start;

    while (head < tail) {
      const idx = compQueue[head++];
      const x = idx % tplSize;
      const z = (idx / tplSize) | 0;
      if (x === 0 || x === tplSize - 1 || z === 0 || z === tplSize - 1) borderPx++;
      const el = tplHeights[idx];
      elevSum += el;
      compElevs.push(el);
      slopeSum += tplSlope[idx];
      stdSum += tplRawStd[idx];
      lumSum += tplRawLum[idx];
      blueCyanSum += Math.max(rawBlueDom[idx], rawCyanDom[idx]);
      if (rawTurquoiseFlag[idx]) turqCnt++;
      if (rawDemFlatSeaFlag[idx]) demSeaCnt++;

      if (x > 0 && rawWaterCand[idx - 1] === 1 && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        compQueue[tail++] = idx - 1;
      }
      if (x + 1 < tplSize && rawWaterCand[idx + 1] === 1 && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        compQueue[tail++] = idx + 1;
      }
      if (z > 0 && rawWaterCand[idx - tplSize] === 1 && !visited[idx - tplSize]) {
        visited[idx - tplSize] = 1;
        compQueue[tail++] = idx - tplSize;
      }
      if (z + 1 < tplSize && rawWaterCand[idx + tplSize] === 1 && !visited[idx + tplSize]) {
        visited[idx + tplSize] = 1;
        compQueue[tail++] = idx + tplSize;
      }
    }

    const count = tail;
    if (count < 4) continue;
    const meanSlope = slopeSum / count;
    const meanStd = stdSum / count;
    const meanLum = lumSum / count;
    const meanBlueCyan = blueCyanSum / count;
    const meanElev = elevSum / count;

    // Sample median elevation cleanly without sorting huge arrays excessively
    const stride = Math.max(1, Math.floor(compElevs.length / 512));
    const sampled: number[] = [];
    for (let k = 0; k < compElevs.length; k += stride) sampled.push(compElevs[k]);
    sampled.sort((a, b) => a - b);
    const medElev = sampled[sampled.length >> 1] ?? meanElev;

    const isDemFlatSeaComp =
      demSeaCnt >= count * 0.65 &&
      Math.abs(medElev) <= 1.5 &&
      meanSlope < 0.65;

    // Reject steep mountain shadow pockets or noisy forest shadows
    const isLikelyShadow =
      !isDemFlatSeaComp &&
      (meanSlope >= 7.5 ||
        meanStd >= 13.0 ||
        (meanLum < 16 && meanBlueCyan < 0.08) ||
        (meanBlueCyan < 0.015 && meanLum < 45));
    if (isLikelyShadow) continue;

    // Open ocean / sea: touches map boundary, substantial coherent area, low flat elevation near sea floor
    const nearSeaLevel =
      medElev <= Math.max(25, minElev + 20) &&
      medElev < Math.max(80, treeLineM * 0.25) &&
      minElev <= 35;
    const isOpenOcean =
      borderPx >= minOceanBorderPx &&
      count >= minOceanCells &&
      nearSeaLevel &&
      (isDemFlatSeaComp ||
        (meanSlope < 6.5 &&
          meanStd < 11.5 &&
          (meanBlueCyan > 0.055 || turqCnt >= count * 0.25)));

    if (isOpenOcean) {
      for (let k = 0; k < count; k++) {
        const ci = compQueue[k];
        oceanMask[ci] = 1;
        waterDetectMask[ci] = 1;
      }
    } else if (meanSlope < 7.5 && (meanBlueCyan > 0.025 || meanLum > 18)) {
      for (let k = 0; k < count; k++) {
        const ci = compQueue[k];
        inlandWaterMask[ci] = 1;
        waterDetectMask[ci] = 1;
      }
    }
  }

  // 5c. Gently expand confirmed ocean into immediately adjacent turquoise/cyan coastal shallows
  //     (surf/clear shallow water over sand that may have slightly higher luminance or wave variance)
  let oceanElevSum = 0;
  let oceanCount = 0;
  for (let i = 0; i < tplTotal; i++) {
    if (oceanMask[i] === 1) {
      oceanElevSum += tplHeights[i];
      oceanCount++;
    }
  }
  if (oceanCount > 0) {
    const oceanMeanElev = oceanElevSum / oceanCount;
    const expandQ = new Int32Array(tplTotal);
    let eHead = 0;
    let eTail = 0;
    for (let z = 0; z < tplSize; z++) {
      const row = z * tplSize;
      for (let x = 0; x < tplSize; x++) {
        const idx = row + x;
        if (oceanMask[idx] === 1) continue;
        if (
          (x > 0 && oceanMask[idx - 1] === 1) ||
          (x + 1 < tplSize && oceanMask[idx + 1] === 1) ||
          (z > 0 && oceanMask[idx - tplSize] === 1) ||
          (z + 1 < tplSize && oceanMask[idx + tplSize] === 1)
        ) {
          expandQ[eTail++] = idx;
        }
      }
    }
    const maxExpand = tplTotal;
    while (eHead < eTail && eHead < maxExpand) {
      const idx = expandQ[eHead++];
      if (oceanMask[idx] === 1 || !tplValid[idx]) continue;
      const r = tplRawRgb[idx * 3];
      const g = tplRawRgb[idx * 3 + 1];
      const b = tplRawRgb[idx * 3 + 2];
      const lum = tplRawLum[idx];
      const isShallowEdge =
        tplSlope[idx] < 8.5 &&
        tplHeights[idx] <= oceanMeanElev + 10 &&
        lum > 18 &&
        lum < 228 &&
        rawCyanDom[idx] > 0.085 &&
        b > r + 12 &&
        g > r + 10 &&
        b >= g * 0.68;
      if (!isShallowEdge) continue;
      oceanMask[idx] = 1;
      inlandWaterMask[idx] = 0;
      waterDetectMask[idx] = 1;
      const x = idx % tplSize;
      const z = (idx / tplSize) | 0;
      if (x > 0 && oceanMask[idx - 1] === 0) expandQ[eTail++] = idx - 1;
      if (x + 1 < tplSize && oceanMask[idx + 1] === 0) expandQ[eTail++] = idx + 1;
      if (z > 0 && oceanMask[idx - tplSize] === 0) expandQ[eTail++] = idx - tplSize;
      if (z + 1 < tplSize && oceanMask[idx + tplSize] === 0) expandQ[eTail++] = idx + tplSize;
    }
  }

  // 5d. Compute coastal proximity bands:
  //     - landDistToOcean (~110 m, clamped 5..10 cells) to detect wide coastal stony/rocky shores & cliffs
  //     - oceanDistToLand (<= 4 cells) + turquoise/cyan signature -> coastalShallowMask
  const maxLandCoastalCells = Math.max(5, Math.min(24, Math.round(110 / Math.max(1, tplSpacingM))));
  const nearOceanLand = new Uint8Array(tplTotal);
  if (oceanCount > 0) {
    const landDist = new Uint8Array(tplTotal);
    const oceanDist = new Uint8Array(tplTotal);
    landDist.fill(255);
    oceanDist.fill(255);
    const lq = new Int32Array(tplTotal);
    const oq = new Int32Array(tplTotal);
    let lh = 0;
    let lt = 0;
    let oh = 0;
    let ot = 0;

    for (let z = 0; z < tplSize; z++) {
      const row = z * tplSize;
      for (let x = 0; x < tplSize; x++) {
        const idx = row + x;
        if (oceanMask[idx] === 1) {
          landDist[idx] = 0;
          lq[lt++] = idx;
        } else {
          oceanDist[idx] = 0;
          oq[ot++] = idx;
        }
      }
    }
    while (lh < lt) {
      const idx = lq[lh++];
      const d = landDist[idx];
      if (d >= maxLandCoastalCells) continue;
      const x = idx % tplSize;
      const z = (idx / tplSize) | 0;
      const nd = d + 1;
      if (x > 0 && landDist[idx - 1] > nd) { landDist[idx - 1] = nd; lq[lt++] = idx - 1; }
      if (x + 1 < tplSize && landDist[idx + 1] > nd) { landDist[idx + 1] = nd; lq[lt++] = idx + 1; }
      if (z > 0 && landDist[idx - tplSize] > nd) { landDist[idx - tplSize] = nd; lq[lt++] = idx - tplSize; }
      if (z + 1 < tplSize && landDist[idx + tplSize] > nd) { landDist[idx + tplSize] = nd; lq[lt++] = idx + tplSize; }
    }
    while (oh < ot) {
      const idx = oq[oh++];
      const d = oceanDist[idx];
      if (d >= 4) continue;
      const x = idx % tplSize;
      const z = (idx / tplSize) | 0;
      const nd = d + 1;
      if (x > 0 && oceanDist[idx - 1] > nd) { oceanDist[idx - 1] = nd; oq[ot++] = idx - 1; }
      if (x + 1 < tplSize && oceanDist[idx + 1] > nd) { oceanDist[idx + 1] = nd; oq[ot++] = idx + 1; }
      if (z > 0 && oceanDist[idx - tplSize] > nd) { oceanDist[idx - tplSize] = nd; oq[ot++] = idx - tplSize; }
      if (z + 1 < tplSize && oceanDist[idx + tplSize] > nd) { oceanDist[idx + tplSize] = nd; oq[ot++] = idx + tplSize; }
    }

    for (let i = 0; i < tplTotal; i++) {
      if (oceanMask[i] === 0 && landDist[i] <= maxLandCoastalCells) {
        nearOceanLand[i] = 1;
      }
      if (oceanMask[i] === 1) {
        const isShallowColor =
          rawTurquoiseFlag[i] === 1 ||
          (tplRawLum[i] > 44 &&
            rawCyanDom[i] > 0.08 &&
            tplRawRgb[i * 3 + 1] > tplRawRgb[i * 3] + 12 &&
            tplRawRgb[i * 3 + 1] >= tplRawRgb[i * 3 + 2] * 0.70);
        if (oceanDist[i] <= 4 || isShallowColor) {
          coastalShallowMask[i] = 1;
        }
      }
    }
  }

  // 5d-2. Real-life sandy / chalky / silty / muddy beach & shallow marsh shore detection
  //       around BOTH open ocean AND inland water bodies (e.g. Lake Balaton, Tihany Inner Lake).
  //       Strictly distinguishes smooth sandy/muddy/silty shores from crisp fractured rocky limestone coasts.
  const sandyMudBeachMask = new Uint8Array(tplTotal);
  const maxSandyReachCells = Math.max(6, Math.min(28, Math.round(190 / Math.max(1, tplSpacingM))));
  {
    const anyDist = new Uint8Array(tplTotal);
    const inDist = new Uint8Array(tplTotal);
    anyDist.fill(255);
    inDist.fill(255);
    const aq = new Int32Array(tplTotal);
    const iq = new Int32Array(tplTotal);
    let ah = 0;
    let at = 0;
    let ih = 0;
    let it = 0;
    for (let i = 0; i < tplTotal; i++) {
      if (oceanMask[i] === 1 || inlandWaterMask[i] === 1) {
        anyDist[i] = 0;
        aq[at++] = i;
      }
      if (inlandWaterMask[i] === 1) {
        inDist[i] = 0;
        iq[it++] = i;
      }
    }
    while (ah < at) {
      const idx = aq[ah++];
      const d = anyDist[idx];
      if (d >= maxSandyReachCells) continue;
      const x = idx % tplSize;
      const z = (idx / tplSize) | 0;
      const nd = d + 1;
      if (x > 0 && anyDist[idx - 1] > nd) { anyDist[idx - 1] = nd; aq[at++] = idx - 1; }
      if (x + 1 < tplSize && anyDist[idx + 1] > nd) { anyDist[idx + 1] = nd; aq[at++] = idx + 1; }
      if (z > 0 && anyDist[idx - tplSize] > nd) { anyDist[idx - tplSize] = nd; aq[at++] = idx - tplSize; }
      if (z + 1 < tplSize && anyDist[idx + tplSize] > nd) { anyDist[idx + tplSize] = nd; aq[at++] = idx + tplSize; }
    }
    while (ih < it) {
      const idx = iq[ih++];
      const d = inDist[idx];
      if (d >= maxSandyReachCells) continue;
      const x = idx % tplSize;
      const z = (idx / tplSize) | 0;
      const nd = d + 1;
      if (x > 0 && inDist[idx - 1] > nd) { inDist[idx - 1] = nd; iq[it++] = idx - 1; }
      if (x + 1 < tplSize && inDist[idx + 1] > nd) { inDist[idx + 1] = nd; iq[it++] = idx + 1; }
      if (z > 0 && inDist[idx - tplSize] > nd) { inDist[idx - tplSize] = nd; iq[it++] = idx - tplSize; }
      if (z + 1 < tplSize && inDist[idx + tplSize] > nd) { inDist[idx + tplSize] = nd; iq[it++] = idx + tplSize; }
    }

    const isWarmLat = Math.abs(origin.lat) <= 50;
    for (let z = 0; z < tplSize; z++) {
      const row = z * tplSize;
      const zn = Math.max(0, z - 1);
      const zs = Math.min(tplSize - 1, z + 1);
      for (let x = 0; x < tplSize; x++) {
        const idx = row + x;
        if (!tplValid[idx]) continue;
        if (oceanMask[idx] === 1 || inlandWaterMask[idx] === 1) continue;
        const dAny = anyDist[idx];
        if (dAny > maxSandyReachCells) continue;
        const nearInland = inDist[idx] <= maxSandyReachCells;

        const slopeDeg = tplSlope[idx];
        if (slopeDeg >= 8.5) continue;
        const rawLum = tplRawLum[idx];
        const rawR = tplRawRgb[idx * 3];
        const rawG = tplRawRgb[idx * 3 + 1];
        const rawB = tplRawRgb[idx * 3 + 2];
        const sat = tplSat[idx];
        const nExg = tplNExg[idx];
        const nGB = tplNGB[idx];
        const rawStd = tplRawStd[idx];
        const xw = Math.max(0, x - 1);
        const xe = Math.min(tplSize - 1, x + 1);
        const localVar =
          Math.abs(rawLum - tplRawLum[row + xw]) +
          Math.abs(rawLum - tplRawLum[row + xe]) +
          Math.abs(rawLum - tplRawLum[zn * tplSize + x]) +
          Math.abs(rawLum - tplRawLum[zs * tplSize + x]);

        // 1) Warm golden/tan sandy beach (relaxed slightly vs desert rule so real coastal beaches match)
        const isWarmSand =
          rawLum > 128 &&
          rawR > rawG + 5 &&
          rawG > rawB + 9 &&
          sat > 0.12 &&
          nExg < 0.055 &&
          slopeDeg < 8.0;

        // 2) Smooth pale chalky/beige sand or dried lakebed mudflat (NOT fractured high-contrast limestone)
        const xw2 = Math.max(0, x - 2);
        const xe2 = Math.min(tplSize - 1, x + 2);
        const zn2 = Math.max(0, z - 2);
        const zs2 = Math.min(tplSize - 1, z + 2);
        const localVar2 = Math.max(
          Math.abs(rawLum - tplRawLum[row + xw2]),
          Math.abs(rawLum - tplRawLum[row + xe2]),
          Math.abs(rawLum - tplRawLum[zn2 * tplSize + x]),
          Math.abs(rawLum - tplRawLum[zs2 * tplSize + x]),
        );
        const isSmoothChalkySandOrSilt =
          slopeDeg < 7.0 &&
          nExg < 0.05 &&
          nGB < 0.095 &&
          sat < 0.25 &&
          rawLum >= 108 &&
          rawLum <= 228 &&
          rawR >= rawB - 4 &&
          rawG >= rawB - 2 &&
          rawStd < 8.5 &&
          localVar * 0.5 < 10.5 &&
          localVar2 < 18;

        // 3) Inland warm-lake wet silt / dark dried mudflat / shallow shoreline sandbar
        const isInlandLakeSilt =
          nearInland &&
          isWarmLat &&
          slopeDeg < 6.5 &&
          nExg >= -0.05 &&
          nExg < 0.075 &&
          rawLum >= 64 &&
          rawLum <= 226 &&
          sat < 0.30 &&
          rawStd < 14.5;

        // 4) Real-life marsh/reed fringe hugging a flat warm lake or lagoon shoreline
        const adjTurquoise =
          rawTurquoiseFlag[row + xw] === 1 ||
          rawTurquoiseFlag[row + xe] === 1 ||
          rawTurquoiseFlag[zn * tplSize + x] === 1 ||
          rawTurquoiseFlag[zs * tplSize + x] === 1;
        const isWarmMarshEdge =
          isWarmLat &&
          dAny <= 4 &&
          slopeDeg < 5.0 &&
          nExg > 0.055 &&
          rawLum >= 52 &&
          rawLum <= 134 &&
          rawStd < 12.0 &&
          (nearInland || adjTurquoise);

        if (isWarmSand || isSmoothChalkySandOrSilt || isInlandLakeSilt || isWarmMarshEdge) {
          sandyMudBeachMask[idx] = 1;
        }
      }
    }
  }

  // 5e. Classify pixels: confirmed ocean -> BIOME_WATER, isolated inland water -> UNKNOWN
  //     (matching existing hydrology-owned inland water contract), roads/buildings -> UNKNOWN, else land.
  for (let z = 0; z < tplSize; z++) {
    const row = z * tplSize;
    const zn = Math.max(0, z - 1);
    const zs = Math.min(tplSize - 1, z + 1);
    for (let x = 0; x < tplSize; x++) {
      const idx = row + x;
      if (!tplValid[idx]) {
        tplBiome[idx] = BIOME_UNKNOWN;
        continue;
      }
      if (oceanMask[idx] === 1) {
        tplBiome[idx] = BIOME_WATER;
        continue;
      }

      const xw = Math.max(0, x - 1);
      const xe = Math.min(tplSize - 1, x + 1);
      const slopeDeg = tplSlope[idx];
      const rawLum = tplRawLum[idx];
      const rawR = tplRawRgb[idx * 3];
      const rawG = tplRawRgb[idx * 3 + 1];
      const rawB = tplRawRgb[idx * 3 + 2];
      const r = tplCorrRgb[idx * 3];
      const g = tplCorrRgb[idx * 3 + 1];
      const b = tplCorrRgb[idx * 3 + 2];
      const lum = tplCorrLum[idx];
      const sat = tplSat[idx];
      const nExg = tplNExg[idx];

      const localVar =
        Math.abs(rawLum - tplRawLum[row + xw]) +
        Math.abs(rawLum - tplRawLum[row + xe]) +
        Math.abs(rawLum - tplRawLum[zn * tplSize + x]) +
        Math.abs(rawLum - tplRawLum[zs * tplSize + x]);

      if (
        inlandWaterMask[idx] === 1 ||
        isRoadLikeLine(tplRawLum, tplSat, tplNExg, slopeDeg, tplSize, x, z) ||
        isBuildingLikePatch(
          rawR,
          rawG,
          rawB,
          rawLum,
          sat,
          nExg,
          slopeDeg,
          localVar * 0.5,
          nearOceanLand[idx] === 1,
        )
      ) {
        tplBiome[idx] = BIOME_UNKNOWN;
      } else {
        const relLum = (lum - stats.pLum10) / stats.lumRange;
        const altRatioPx = tplHeights[idx] / Math.max(120, treeLineM);
        const desPx =
          baseClimate.hotDesert > 0.35
            ? applyAltitudeClimateOverride(baseClimate, altRatioPx).hotDesert
            : 0;
        if (hotDesertMask && desPx > 0.35 && altRatioPx < 0.84) {
          hotDesertMask[idx] = 1;
        }
        tplBiome[idx] = classifyLandPixel({
          rawR,
          rawG,
          rawB,
          rawLum,
          r,
          g,
          b,
          lum,
          sat,
          nExg,
          nGR: tplNGR[idx],
          nGB: tplNGB[idx],
          localStd: tplLocalStd[idx],
          relLum,
          slopeDeg,
          elevM: tplHeights[idx],
          minElev,
          maxElev,
          treeLineM,
          nearOcean: nearOceanLand[idx] === 1,
          hotDesert01: desPx,
          stats,
        }).code;
      }
    }
  }
  onProgress?.(0.6);

  // 6. Dilate UNKNOWN mask by 1 cell around detected roads/buildings so edges fade cleanly
  //    (NEVER erase confirmed ocean BIOME_WATER, coastal cliffs, or high-altitude limestone/scree peaks!)
  const dil = new Uint8Array(tplBiome);
  for (let z = 1; z < tplSize - 1; z++) {
    const row = z * tplSize;
    for (let x = 1; x < tplSize - 1; x++) {
      const idx = row + x;
      if (tplBiome[idx] === BIOME_UNKNOWN) {
        const keepProtected = (ni: number) =>
          oceanMask[ni] === 1 ||
          tplBiome[ni] === BIOME_WATER ||
          (tplBiome[ni] === BIOME_ROCK && (nearOceanLand[ni] === 1 || tplHeights[ni] >= treeLineM * 0.88));
        if (!keepProtected(idx - 1)) dil[idx - 1] = BIOME_UNKNOWN;
        if (!keepProtected(idx + 1)) dil[idx + 1] = BIOME_UNKNOWN;
        if (!keepProtected(idx - tplSize)) dil[idx - tplSize] = BIOME_UNKNOWN;
        if (!keepProtected(idx + tplSize)) dil[idx + tplSize] = BIOME_UNKNOWN;
      }
    }
  }
  tplBiome.set(dil);

  // 7. Fill UNKNOWN biome & colour template cells (favouring forest below treeline outside hot deserts, never overwriting confirmed ocean)
  fillUnknownBiomeAndTint(tplBiome, tplRawRgb, tplHeights, tplSize, tplSpacingM, treeLineM, hotDesertMask);
  // Keep oceanMask in sync if isolated interior speckles inside ocean were filled as BIOME_WATER
  for (let i = 0; i < tplTotal; i++) {
    if (tplBiome[i] === BIOME_WATER) {
      oceanMask[i] = 1;
      waterDetectMask[i] = 1;
    }
  }
  onProgress?.(0.8);

  // 8. Heavily blur RGB tint so NO imagery shapes/lines ever survive — only regional colour palette
  const colorTintRgb = blurTintRgb(tplRawRgb, tplSize);

  // Slightly normalize saturation/brightness so procedural PS1 textures stay crisp & gritty
  for (let i = 0; i < tplTotal; i++) {
    const o = i * 3;
    const avg = (colorTintRgb[o] + colorTintRgb[o + 1] + colorTintRgb[o + 2]) / 3;
    colorTintRgb[o] = clamp(Math.round(avg + (colorTintRgb[o] - avg) * 0.85), 42, 235);
    colorTintRgb[o + 1] = clamp(Math.round(avg + (colorTintRgb[o + 1] - avg) * 0.85), 42, 235);
    colorTintRgb[o + 2] = clamp(Math.round(avg + (colorTintRgb[o + 2] - avg) * 0.85), 42, 235);
  }

  // 9. Nearest-upsample 256x256 biome mask to full gridSize
  const biomeMask = new Uint8Array(gridSize * gridSize);
  for (let z = 0; z < gridSize; z++) {
    const sz = Math.min(tplSize - 1, Math.round((z / (gridSize - 1)) * (tplSize - 1))) * tplSize;
    const row = z * gridSize;
    for (let x = 0; x < gridSize; x++) {
      const sx = Math.min(tplSize - 1, Math.round((x / (gridSize - 1)) * (tplSize - 1)));
      biomeMask[row + x] = tplBiome[sz + sx];
    }
  }

  onProgress?.(1.0);
  return {
    biomeMask,
    colorTintSize: tplSize,
    colorTintRgb,
    waterDetectMask,
    oceanMask,
    coastalShallowMask,
    inlandWaterMask,
    sandyMudBeachMask,
  };
}
