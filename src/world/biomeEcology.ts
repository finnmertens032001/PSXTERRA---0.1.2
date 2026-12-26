/**
 * Pure biome, temperature/moisture, forest-type, edge-to-core distance transform,
 * and safe player spawn helpers. ZERO Three.js or DOM imports.
 */

import { clamp, lerp, smoothstep } from '../core/math';
import { fbm2D, hash1D } from '../core/noise';
import {
  computeAlpineZoneWeights,
  computeLocalTreeLineM,
  sampleKrummholzPatchNoise,
} from './alpineZones';
import { estimateClimateWeights, lookupClimateWeights } from './climate';
import { computeRegionalEcologyProfile } from './regionalEcology';
import {
  computeOasisWeightFromWaterDist,
  OASIS_OUTER_MARGIN_MAX_M,
} from './oasisBiome';
import {
  FOREST_TYPE_MEDITERRANEAN,
  MEDITERRANEAN_GROUND_TINT,
  MEDITERRANEAN_MAP_COLOR,
} from './mediterraneanData';
import {
  estimateOrchardFromGroundColor,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_RAINFOREST,
  FOREST_TYPE_SAVANNA,
  HOT_DESERT_GROUND_TINT,
  HOT_DESERT_MAP_COLOR,
  OLIVE_GROVE_GROUND_TINT,
  OLIVE_GROVE_MAP_COLOR,
  ORANGE_GROVE_GROUND_TINT,
  ORANGE_GROVE_MAP_COLOR,
  PALM_COAST_GROUND_TINT,
  PALM_COAST_MAP_COLOR,
  RAINFOREST_GROUND_TINT,
  RAINFOREST_MAP_COLOR,
  SAVANNA_GROUND_TINT,
  SAVANNA_MAP_COLOR,
} from './warmBiomeData';
export {
  FOREST_TYPE_MEDITERRANEAN,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_SAVANNA,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_RAINFOREST,
};
import {
  BANK_GRAVEL,
  BANK_MUD,
  BANK_REEDS,
  BANK_ROCK,
  BANK_SAND,
  BANK_SANDY_MUD,
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_SOIL,
  BIOME_WATER,
  type BakedSunnyGladeSite,
  type BankCode,
  type BiomeCode,
  type MapEcologySnapshot,
} from '../terrain/mapTypes';

export const FOREST_TYPE_NONE = 0;
export const FOREST_TYPE_BOREAL = 1;
export const FOREST_TYPE_PINE_HEATH = 2;
export const FOREST_TYPE_MIXED = 3;
export const FOREST_TYPE_BROADLEAF = 4;
export const FOREST_TYPE_ALPINE = 5;
export const FOREST_TYPE_RIPARIAN = 6;
export const FOREST_TYPE_SUNNY_GLADE = 7;
export const FOREST_TYPE_MOUNTAIN_CONIFER = 8;
export const FOREST_TYPE_WETLAND = 9;

export type ForestTypeCode =
  | typeof FOREST_TYPE_NONE
  | typeof FOREST_TYPE_BOREAL
  | typeof FOREST_TYPE_PINE_HEATH
  | typeof FOREST_TYPE_MIXED
  | typeof FOREST_TYPE_BROADLEAF
  | typeof FOREST_TYPE_ALPINE
  | typeof FOREST_TYPE_RIPARIAN
  | typeof FOREST_TYPE_SUNNY_GLADE
  | typeof FOREST_TYPE_MOUNTAIN_CONIFER
  | typeof FOREST_TYPE_WETLAND
  | typeof FOREST_TYPE_MEDITERRANEAN
  | typeof FOREST_TYPE_OLIVE_GROVE
  | typeof FOREST_TYPE_ORANGE_GROVE
  | typeof FOREST_TYPE_PALM_COAST
  | typeof FOREST_TYPE_SAVANNA
  | typeof FOREST_TYPE_HOT_DESERT
  | typeof FOREST_TYPE_RAINFOREST;

export interface ForestTypeMeta {
  code: ForestTypeCode;
  label: string;
  /** RGB for mid-density Biome View */
  rgb: readonly [number, number, number];
  /** RGB for sparse outer edge */
  edgeRgb: readonly [number, number, number];
  /** RGB for dense interior core */
  coreRgb: readonly [number, number, number];
}

export const FOREST_TYPE_META: Record<ForestTypeCode, ForestTypeMeta> = {
  [FOREST_TYPE_NONE]: {
    code: FOREST_TYPE_NONE,
    label: 'Open Ground',
    rgb: [102, 146, 72],
    edgeRgb: [102, 146, 72],
    coreRgb: [102, 146, 72],
  },
  [FOREST_TYPE_BOREAL]: {
    code: FOREST_TYPE_BOREAL,
    label: 'Boreal Taiga',
    rgb: [46, 84, 58],
    edgeRgb: [94, 128, 86],
    coreRgb: [22, 52, 34],
  },
  [FOREST_TYPE_PINE_HEATH]: {
    code: FOREST_TYPE_PINE_HEATH,
    label: 'Dry Pine Heath',
    rgb: [76, 102, 56],
    edgeRgb: [122, 138, 82],
    coreRgb: [46, 70, 34],
  },
  [FOREST_TYPE_MIXED]: {
    code: FOREST_TYPE_MIXED,
    label: 'Mixed Woods',
    rgb: [64, 106, 52],
    edgeRgb: [112, 144, 82],
    coreRgb: [34, 68, 28],
  },
  [FOREST_TYPE_BROADLEAF]: {
    code: FOREST_TYPE_BROADLEAF,
    label: 'Broadleaf Forest',
    rgb: [96, 118, 46],
    edgeRgb: [142, 152, 82],
    coreRgb: [58, 76, 24],
  },
  [FOREST_TYPE_ALPINE]: {
    code: FOREST_TYPE_ALPINE,
    label: 'Alpine Krummholz',
    rgb: [72, 104, 88],
    edgeRgb: [112, 134, 114],
    coreRgb: [44, 72, 60],
  },
  [FOREST_TYPE_RIPARIAN]: {
    code: FOREST_TYPE_RIPARIAN,
    label: 'Riparian Fringe',
    rgb: [88, 126, 76],
    edgeRgb: [124, 150, 100],
    coreRgb: [58, 92, 50],
  },
  [FOREST_TYPE_SUNNY_GLADE]: {
    code: FOREST_TYPE_SUNNY_GLADE,
    label: 'Sunny Glade',
    rgb: [198, 212, 86],
    edgeRgb: [148, 174, 72],
    coreRgb: [224, 228, 108],
  },
  [FOREST_TYPE_MOUNTAIN_CONIFER]: {
    code: FOREST_TYPE_MOUNTAIN_CONIFER,
    label: 'Mountain Conifer Forest',
    rgb: [36, 78, 48],
    edgeRgb: [74, 116, 68],
    coreRgb: [18, 46, 28],
  },
  [FOREST_TYPE_WETLAND]: {
    code: FOREST_TYPE_WETLAND,
    label: 'Wetland / Marsh',
    rgb: [66, 98, 68],
    edgeRgb: [96, 122, 80],
    coreRgb: [42, 72, 50],
  },
  [FOREST_TYPE_MEDITERRANEAN]: {
    code: FOREST_TYPE_MEDITERRANEAN,
    label: 'Mediterranean Scrub',
    rgb: MEDITERRANEAN_MAP_COLOR,
    edgeRgb: [164, 162, 114],
    coreRgb: [86, 102, 58],
  },
  [FOREST_TYPE_OLIVE_GROVE]: {
    code: FOREST_TYPE_OLIVE_GROVE,
    label: 'Olive Grove',
    rgb: OLIVE_GROVE_MAP_COLOR,
    edgeRgb: [166, 152, 108],
    coreRgb: [112, 114, 70],
  },
  [FOREST_TYPE_ORANGE_GROVE]: {
    code: FOREST_TYPE_ORANGE_GROVE,
    label: 'Orange Grove',
    rgb: ORANGE_GROVE_MAP_COLOR,
    edgeRgb: [134, 156, 78],
    coreRgb: [78, 108, 42],
  },
  [FOREST_TYPE_PALM_COAST]: {
    code: FOREST_TYPE_PALM_COAST,
    label: 'Palm Coast & Oasis',
    rgb: PALM_COAST_MAP_COLOR,
    edgeRgb: [198, 184, 126],
    coreRgb: [122, 134, 72],
  },
  [FOREST_TYPE_SAVANNA]: {
    code: FOREST_TYPE_SAVANNA,
    label: 'African Savanna',
    rgb: SAVANNA_MAP_COLOR,
    edgeRgb: [196, 168, 92],
    coreRgb: [148, 116, 52],
  },
  [FOREST_TYPE_HOT_DESERT]: {
    code: FOREST_TYPE_HOT_DESERT,
    label: 'Hot Desert',
    rgb: HOT_DESERT_MAP_COLOR,
    edgeRgb: [222, 198, 144],
    coreRgb: [184, 156, 104],
  },
  [FOREST_TYPE_RAINFOREST]: {
    code: FOREST_TYPE_RAINFOREST,
    label: 'Tropical Rainforest',
    rgb: RAINFOREST_MAP_COLOR,
    edgeRgb: [56, 112, 58],
    coreRgb: [18, 56, 26],
  },
};

export interface BiomeLegendItem {
  label: string;
  rgb: readonly [number, number, number];
}

export const BIOME_VIEW_LEGEND: readonly BiomeLegendItem[] = [
  { label: 'Water', rgb: [44, 98, 156] },
  { label: 'Beach / Shore', rgb: [198, 178, 126] },
  { label: 'Reeds / Mud', rgb: [118, 128, 74] },
  { label: 'Wetland / Marsh', rgb: FOREST_TYPE_META[FOREST_TYPE_WETLAND].rgb },
  { label: 'Meadow / Clearing', rgb: [102, 148, 72] },
  { label: 'Dry Grassland', rgb: [132, 142, 78] },
  { label: 'Heath / Shrubland', rgb: [106, 108, 72] },
  { label: 'Mountain Meadow', rgb: [98, 142, 92] },
  { label: 'Sunny Glade (Rare)', rgb: FOREST_TYPE_META[FOREST_TYPE_SUNNY_GLADE].rgb },
  { label: 'Riparian Fringe', rgb: FOREST_TYPE_META[FOREST_TYPE_RIPARIAN].rgb },
  { label: 'Broadleaf', rgb: FOREST_TYPE_META[FOREST_TYPE_BROADLEAF].rgb },
  { label: 'Mixed Woods', rgb: FOREST_TYPE_META[FOREST_TYPE_MIXED].rgb },
  { label: 'Pine Heath', rgb: FOREST_TYPE_META[FOREST_TYPE_PINE_HEATH].rgb },
  { label: 'Mountain Conifer', rgb: FOREST_TYPE_META[FOREST_TYPE_MOUNTAIN_CONIFER].rgb },
  { label: 'Boreal Taiga', rgb: FOREST_TYPE_META[FOREST_TYPE_BOREAL].rgb },
  { label: 'Alpine Pine', rgb: FOREST_TYPE_META[FOREST_TYPE_ALPINE].rgb },
  { label: 'Mediterranean Scrub', rgb: FOREST_TYPE_META[FOREST_TYPE_MEDITERRANEAN].rgb },
  { label: 'Olive Grove', rgb: FOREST_TYPE_META[FOREST_TYPE_OLIVE_GROVE].rgb },
  { label: 'Orange Grove', rgb: FOREST_TYPE_META[FOREST_TYPE_ORANGE_GROVE].rgb },
  { label: 'Palm Coast & Oasis', rgb: FOREST_TYPE_META[FOREST_TYPE_PALM_COAST].rgb },
  { label: 'African Savanna', rgb: FOREST_TYPE_META[FOREST_TYPE_SAVANNA].rgb },
  { label: 'Hot Desert', rgb: FOREST_TYPE_META[FOREST_TYPE_HOT_DESERT].rgb },
  { label: 'Tropical Rainforest', rgb: FOREST_TYPE_META[FOREST_TYPE_RAINFOREST].rgb },
  { label: 'Paradise Beach', rgb: [232, 214, 162] },
  { label: 'Paradise Grove', rgb: [56, 160, 72] },
  { label: 'Rainforest Valley', rgb: [30, 100, 56] },
  { label: 'Rock / Scree', rgb: [128, 134, 140] },
  { label: 'Sand / Dry Ground', rgb: [188, 176, 134] },
];

/** Ordered list of forest types encoded inside the 15-channel typeWeights array (indices 0..8 preserved). */
export const FOREST_WEIGHT_TYPES: readonly ForestTypeCode[] = [
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_ALPINE,
  FOREST_TYPE_RIPARIAN,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_TYPE_WETLAND,
  FOREST_TYPE_MEDITERRANEAN,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_SAVANNA,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_RAINFOREST,
];
export const FOREST_WEIGHT_COUNT = 15;

/**
 * Normalized ground-floor tint RGB (centered near 1.0) per forest type so ground colours
 * and undergrowth blend over the exact same 100-200 m zones as the trees.
 */
export const FOREST_TYPE_GROUND_TINTS: Readonly<Record<ForestTypeCode, readonly [number, number, number]>> = {
  [FOREST_TYPE_NONE]: [1.0, 1.0, 1.0],
  [FOREST_TYPE_BOREAL]: [0.72, 0.90, 0.78],           // cool mossy spruce floor
  [FOREST_TYPE_PINE_HEATH]: [0.84, 0.92, 0.70],       // dry pine-needle & heather floor
  [FOREST_TYPE_MIXED]: [0.84, 0.98, 0.78],            // mossy mixed humus
  [FOREST_TYPE_BROADLEAF]: [0.92, 0.96, 0.70],        // warm olive leaf-litter floor
  [FOREST_TYPE_ALPINE]: [0.78, 0.92, 0.84],           // pale lichen & alpine moss
  [FOREST_TYPE_RIPARIAN]: [0.78, 1.06, 0.74],         // lush damp riverbank greens
  [FOREST_TYPE_SUNNY_GLADE]: [1.08, 1.18, 0.78],
  [FOREST_TYPE_MOUNTAIN_CONIFER]: [0.70, 0.88, 0.74], // deep mossy spruce-pine floor
  [FOREST_TYPE_WETLAND]: [0.68, 0.84, 0.64],          // dark peaty damp olive bog floor
  [FOREST_TYPE_MEDITERRANEAN]: MEDITERRANEAN_GROUND_TINT, // pale rocky limestone soil
  [FOREST_TYPE_OLIVE_GROVE]: OLIVE_GROVE_GROUND_TINT,     // bare red-tan soil
  [FOREST_TYPE_ORANGE_GROVE]: ORANGE_GROVE_GROUND_TINT,   // rich irrigated soil
  [FOREST_TYPE_PALM_COAST]: PALM_COAST_GROUND_TINT,       // warm sand
  [FOREST_TYPE_SAVANNA]: SAVANNA_GROUND_TINT,             // red earth & golden grass
  [FOREST_TYPE_HOT_DESERT]: HOT_DESERT_GROUND_TINT,       // dunes & gravel plain
  [FOREST_TYPE_RAINFOREST]: RAINFOREST_GROUND_TINT,       // dark wet jungle floor
};

/** Deterministic integer seed derived from map coordinates. */
export function computeBiomeSeed(lat: number, lon: number): number {
  const a = Math.round(lat * 10000) | 0;
  const b = Math.round(lon * 10000) | 0;
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Smooth spatial scale factor for biome sizing:
 * - 1.0 on 4-7 km maps (regions 400-1500 m, meadows 150-600 m, edges 60-180 m, glades 80-220 m)
 * - Scales down gracefully on 1-2 km maps (~0.38 at 1 km, ~0.56 at 2 km).
 */
export function computeBiomeScaleFactor(sizeM: number): number {
  return clamp(sizeM / 3600, 0.36, 1.0);
}

/** Two-stage domain-warped FBM in [0, 1] for organic bays, fingers, and non-linear borders. */
export function domainWarpedFbm(
  x: number,
  z: number,
  freq: number,
  warpAmpM: number,
  seed: number,
  octaves = 3,
): number {
  const wf = freq * 1.15;
  const wx = x + (fbm2D(x * wf, z * wf, 2, seed + 17) - 0.5) * 2.0 * warpAmpM;
  const wz = z + (fbm2D(x * wf + 19.3, z * wf - 11.7, 2, seed + 53) - 0.5) * 2.0 * warpAmpM;
  return fbm2D(wx * freq, wz * freq, octaves, seed);
}

/**
 * Irregular domain-warped normalized distance for a Sunny Glade site.
 * < 1.0 inside clearing, ~1.0..1.45 framing rim.
 */
export function computeIrregularGladeNormDist(
  wx: number,
  wz: number,
  site: BakedSunnyGladeSite,
): number {
  const dx = wx - site.cx;
  const dz = wz - site.cz;
  const ca = Math.cos(site.angle);
  const sa = Math.sin(site.angle);
  const lx = dx * ca + dz * sa;
  const lz = (-dx * sa + dz * ca) / Math.max(0.65, site.aspect);
  const r = Math.hypot(lx, lz);
  if (r < 1e-4) return 0;

  // Domain-warped polar/cartesian modulation gives coves, bays, and tongues with zero circular stamp feel
  const seed = 9500 + (site.id * 97) | 0;
  const theta = Math.atan2(lz, lx);
  const warpX = lx * 0.0085 + site.id * 3.1;
  const warpZ = lz * 0.0085 - site.id * 2.3;
  const nWarp = fbm2D(warpX, warpZ, 2, seed);
  const lobe =
    0.10 * Math.sin(theta * 3.0 + site.id * 1.7) +
    0.07 * Math.cos(theta * 5.0 - site.id * 2.9) +
    0.04 * Math.sin(theta * 7.0 + site.id * 0.9);
  const wobble = clamp(1.0 + lobe + (nWarp - 0.5) * 0.34, 0.72, 1.32);
  return r / Math.max(12, site.radiusM * wobble);
}

/**
 * Variable forest-edge transition width (60-180 m at full scale, scaled for 1-2 km maps),
 * varying smoothly along the forest perimeter from domain-warped seed noise.
 */
export function computeVariableEdgeWidthM(
  wx: number,
  wz: number,
  scale = 1.0,
  seed = 4109,
): number {
  const n = domainWarpedFbm(wx, wz, 0.0018 / Math.max(0.35, scale), 95 * scale, seed + 311, 2);
  // Gently expand variance across [0..1] so real borders sweep between 60 m and 180 m
  const t = clamp(smoothstep(0.22, 0.78, n), 0, 1);
  return lerp(60, 180, t) * scale;
}

/**
 * Smooth edge-to-core multiplier for forest canopy density.
 * Outer forest edge sits sparse (~0.16) so players can weave through openings,
 * deepening smoothly toward full density (1.0) well inside the stand.
 */
export function computeEdgeDensityFactor(distToEdgeM: number, fullCoreDistM = 68): number {
  if (distToEdgeM <= 0) return 0;
  const t = clamp(distToEdgeM / Math.max(8, fullCoreDistM), 0, 1);
  // Smoothstep blend + gentle sparse floor so immediate edge cells still spawn scattered trees
  const s = t * t * (3 - 2 * t);
  return lerp(0.16, 1.0, s);
}

export interface ForestEdgeProfile {
  /** 0..1 canopy density multiplier (fades inside forest and trails into lone/grouped meadow trees). */
  densityFactor: number;
  /** 0..1 tree height/age multiplier (1.0 mature core -> short saplings at edge & apron). */
  heightFactor: number;
  /** 0..1 shrub & undergrowth intensity (peaks along edge skirt & sapling belt). */
  shrubFactor: number;
  /** True when outside the core forest boundary (outer sapling/shrub/lone-tree apron). */
  isApron: boolean;
}

/**
 * Computes paired density, tree height/age, and shrub factors from a SIGNED distance
 * to the forest edge (>0 inside forest core, <0 outside in the meadow apron).
 */
export function computeForestEdgeProfile(
  signedDistM: number,
  edgeWidthM: number,
  groupNoise01 = 0.5,
  scale = 1.0,
): ForestEdgeProfile {
  const w = Math.max(14, edgeWidthM);

  if (signedDistM >= w) {
    // Mature deep core
    return { densityFactor: 1.0, heightFactor: 1.0, shrubFactor: 0.72, isApron: false };
  }

  if (signedDistM >= 0) {
    // Inner transition zone (60-180 m wide at full scale):
    // density drops smoothly, spacing grows, trees become shorter & younger, shrubs thicken outward.
    const t = clamp(signedDistM / w, 0, 1);
    const s = t * t * (3 - 2 * t);
    const densityFactor = lerp(0.14, 1.0, Math.pow(s, 1.15));
    const heightFactor = lerp(0.28, 1.0, smoothstep(0.0, 0.90, t));
    const shrubFactor = lerp(0.88, 0.60, t);
    return { densityFactor, heightFactor, shrubFactor, isApron: false };
  }

  // Outer apron beyond the core forest edge: saplings & shrubs fading into lone trees & small groups
  const distOut = -signedDistM;
  const apronMaxM = Math.max(22 * scale, w * 0.62);
  if (distOut >= apronMaxM) {
    // Far open meadow: rare lone tree or small seed-driven copse
    if (groupNoise01 > 0.74) {
      const gT = smoothstep(0.74, 0.92, groupNoise01);
      return {
        densityFactor: lerp(0.03, 0.14, gT),
        heightFactor: lerp(0.42, 0.74, gT),
        shrubFactor: lerp(0.32, 0.58, gT),
        isApron: true,
      };
    }
    return { densityFactor: 0, heightFactor: 0.25, shrubFactor: 0.24, isApron: true };
  }

  const a = 1.0 - distOut / apronMaxM; // 1 at edge, 0 at end of apron
  if (a > 0.48) {
    // Saplings & dense shrubs hugging the warped forest edge
    const st = (a - 0.48) / 0.52;
    return {
      densityFactor: lerp(0.032, 0.13, st * st),
      heightFactor: lerp(0.16, 0.30, st),
      shrubFactor: lerp(0.46, 0.84, st),
      isApron: true,
    };
  }

  // Outer scattered lone trees and small groups in the grass
  const ot = a / 0.48;
  const copseBoost = smoothstep(0.58, 0.84, groupNoise01);
  const loneBase = 0.008 + 0.024 * ot * ot;
  return {
    densityFactor: clamp(loneBase + copseBoost * 0.13 * (0.45 + 0.55 * ot), 0, 0.18),
    heightFactor: lerp(0.24, 0.54, copseBoost * 0.65 + (1 - ot) * 0.25),
    shrubFactor: lerp(0.24, 0.52, ot * 0.6 + copseBoost * 0.4),
    isApron: true,
  };
}

/**
 * Two-pass chamfer distance transform on a square grid.
 * Returns distance in meters from each forest cell (mask[i] > 0) to the nearest non-forest cell.
 * O(N^2), ~1 ms for 128x128 in V8.
 */
export function computeForestEdgeDistanceM(
  isForest: Uint8Array,
  size: number,
  cellM: number,
): Float32Array {
  const total = size * size;
  const dist = new Float32Array(total);
  const INF = 1e6;
  const ortho = cellM;
  const diag = cellM * 1.41421356;

  // Treat map borders as slightly open forest edge only when non-forest is adjacent;
  // interior non-forest cells start at 0 distance.
  for (let i = 0; i < total; i++) {
    dist[i] = isForest[i] > 0 ? INF : 0;
  }

  // Forward pass (top-left -> bottom-right)
  for (let z = 0; z < size; z++) {
    const row = z * size;
    for (let x = 0; x < size; x++) {
      const i = row + x;
      let d = dist[i];
      if (d === 0) continue;
      if (x > 0) {
        const c = dist[i - 1] + ortho;
        if (c < d) d = c;
      }
      if (z > 0) {
        const c = dist[i - size] + ortho;
        if (c < d) d = c;
        if (x > 0) {
          const cd = dist[i - size - 1] + diag;
          if (cd < d) d = cd;
        }
        if (x + 1 < size) {
          const cd = dist[i - size + 1] + diag;
          if (cd < d) d = cd;
        }
      }
      dist[i] = d;
    }
  }

  // Backward pass (bottom-right -> top-left)
  for (let z = size - 1; z >= 0; z--) {
    const row = z * size;
    for (let x = size - 1; x >= 0; x--) {
      const i = row + x;
      let d = dist[i];
      if (d === 0) continue;
      if (x + 1 < size) {
        const c = dist[i + 1] + ortho;
        if (c < d) d = c;
      }
      if (z + 1 < size) {
        const c = dist[i + size] + ortho;
        if (c < d) d = c;
        if (x + 1 < size) {
          const cd = dist[i + size + 1] + diag;
          if (cd < d) d = cd;
        }
        if (x > 0) {
          const cd = dist[i + size - 1] + diag;
          if (cd < d) d = cd;
        }
      }
      dist[i] = d;
    }
  }

  // Clamp maps that are 100% forest with no clearing cells so they don't stay at INF
  const maxReasonable = size * cellM * 0.5;
  for (let i = 0; i < total; i++) {
    if (dist[i] > maxReasonable) dist[i] = maxReasonable;
  }
  return dist;
}

/**
 * Signed chamfer distance in metres to the forest edge:
 * > 0 inside forest cells, < 0 outside in open ground/meadow apron.
 */
export function computeSignedForestEdgeDistanceM(
  isForest: Uint8Array,
  size: number,
  cellM: number,
): Float32Array {
  const inside = computeForestEdgeDistanceM(isForest, size, cellM);
  const invMask = new Uint8Array(isForest.length);
  for (let i = 0; i < isForest.length; i++) {
    invMask[i] = isForest[i] > 0 ? 0 : 1;
  }
  const outside = computeForestEdgeDistanceM(invMask, size, cellM);
  const signed = new Float32Array(isForest.length);
  for (let i = 0; i < isForest.length; i++) {
    signed[i] = isForest[i] > 0 ? inside[i] : -outside[i];
  }
  return signed;
}

/**
 * Removes tiny non-water biome patches smaller than minPatchAreaM2 (default ~150 m diameter)
 * by merging each into its most frequent touching non-water biome neighbour.
 * Protected cells (e.g. narrow riverbank/shore strips) are never merged away.
 */
export function removeSmallBiomePatches(
  biomeMask: Uint8Array,
  size: number,
  cellM: number,
  minPatchAreaM2: number,
  protectedMask?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const total = size * size;
  const out = new Uint8Array(biomeMask);
  const minCells = Math.max(2, Math.round(minPatchAreaM2 / Math.max(1, cellM * cellM)));
  if (minCells <= 2) return out;

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const neighborCounts = new Int32Array(8);
  const component: number[] = [];

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    const code = out[start];
    if (code === BIOME_WATER) {
      visited[start] = 1;
      continue;
    }

    let head = 0;
    let tail = 0;
    let touchesProtected = false;
    component.length = 0;
    neighborCounts.fill(0);

    visited[start] = 1;
    queue[tail++] = start;

    while (head < tail) {
      const idx = queue[head++];
      component.push(idx);
      if (protectedMask && protectedMask[idx]) touchesProtected = true;

      const x = idx % size;
      const z = (idx / size) | 0;

      const tryNb = (ni: number) => {
        const nc = out[ni];
        if (nc === code) {
          if (!visited[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        } else if (nc !== BIOME_WATER && nc > 0) {
          neighborCounts[nc]++;
        }
      };

      if (x > 0) tryNb(idx - 1);
      if (x + 1 < size) tryNb(idx + 1);
      if (z > 0) tryNb(idx - size);
      if (z + 1 < size) tryNb(idx + size);
    }

    if (component.length < minCells && !touchesProtected) {
      let bestCode = 0;
      let bestCnt = 0;
      for (let c = 1; c <= 5; c++) {
        if (neighborCounts[c] > bestCnt) {
          bestCnt = neighborCounts[c];
          bestCode = c;
        }
      }
      if (bestCode > 0) {
        for (let k = 0; k < component.length; k++) {
          out[component[k]] = bestCode;
        }
      }
    }
  }

  return out;
}

/**
 * Gently bends biome borders using 2-octave domain-warped noise so satellite-derived outlines
 * form organic bays and fingers with no straight grid steps, while keeping macro shapes recognisable
 * and NEVER moving water or protected riverbank pixels.
 */
export function warpBiomeMaskBorders(
  biomeMask: Uint8Array,
  size: number,
  sizeM: number,
  scale: number,
  seed: number,
  protectedMask?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const total = size * size;
  const out = new Uint8Array(total);
  const cellM = sizeM / Math.max(1, size - 1);
  // Subtle warp amplitude: strong enough to eliminate grid stairsteps & add bays/fingers
  // even on coarser grids while keeping real satellite forest silhouettes clearly recognisable.
  const warpAmpM = Math.min(72, Math.max(36 * scale, cellM * 1.35));
  const warpFreq = 0.0028 / Math.max(0.35, scale);
  const half = sizeM * 0.5;

  for (let z = 0; z < size; z++) {
    const wz = -half + (z / Math.max(1, size - 1)) * sizeM;
    const row = z * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      const cur = biomeMask[idx];
      if (cur === BIOME_WATER || (protectedMask && protectedMask[idx])) {
        out[idx] = cur;
        continue;
      }

      const wx = -half + (x / Math.max(1, size - 1)) * sizeM;
      const dxM = (domainWarpedFbm(wx, wz, warpFreq, 42 * scale, seed + 701, 2) - 0.5) * 2.0 * warpAmpM;
      const dzM = (domainWarpedFbm(wx + 211.7, wz - 149.3, warpFreq, 42 * scale, seed + 739, 2) - 0.5) * 2.0 * warpAmpM;

      const sx = clamp(Math.round(x + dxM / cellM), 0, size - 1);
      const sz = clamp(Math.round(z + dzM / cellM), 0, size - 1);
      const sIdx = sz * size + sx;
      const sampled = biomeMask[sIdx];
      if (sampled === BIOME_WATER || (protectedMask && protectedMask[sIdx])) {
        out[idx] = cur;
      } else {
        out[idx] = sampled;
      }
    }
  }

  return out;
}

export interface ClimateEstimateInput {
  absLat: number; // 0..90 degrees
  altRatio: number; // elev / treeLineM
  northFacing?: number; // -1..1 (1 = shaded pole-facing)
  waterDistM?: number; // meters to nearest water
  valley?: number; // -0.5..1.0 concavity
  slopeDeg?: number;
  noise?: number; // 0..1 regional variation
  /** Optional regional moisture offset (e.g. oceanic PNW rain belt). Defaults to 0. */
  regionalMoistureBias?: number;
}

export interface ClimateEstimate {
  /** 0 = freezing cold, 1 = warm temperate/subtropical */
  tempNorm: number;
  /** 0 = arid/dry ridge, 1 = wet/riparian valley */
  moistureNorm: number;
}

export function estimateTemperatureAndMoisture(input: ClimateEstimateInput): ClimateEstimate {
  const latCool = clamp((input.absLat - 18) / 52, 0, 1);
  const altCool = clamp(input.altRatio * 0.85, 0, 1);
  const shadeCool = clamp((input.northFacing ?? 0) * 0.14, -0.1, 0.14);
  const n = input.noise ?? 0.5;
  const tempNorm = clamp(1.0 - latCool * 0.58 - altCool * 0.62 - shadeCool + (n - 0.5) * 0.14, 0, 1);

  const wDist = input.waterDistM ?? 999;
  const waterWet = wDist < 90 ? clamp(1 - wDist / 90, 0, 1) * 0.55 : 0;
  const valleyWet = clamp((input.valley ?? 0) * 0.25, -0.12, 0.25);
  const slopeDry = clamp(Math.max(0, (input.slopeDeg ?? 0) - 14) / 30, 0, 0.35);
  const regWet = input.regionalMoistureBias ?? 0;
  const moistureNorm = clamp(0.42 + regWet + waterWet + valleyWet - slopeDry + (n - 0.5) * 0.26, 0, 1);

  return { tempNorm, moistureNorm };
}

const TREELINE_CURVE: ReadonlyArray<readonly [number, number]> = [
  [0, 3900],
  [24, 3750],
  [35, 3400],
  [38, 3150],
  [42, 2550],
  [46.6, 1920],
  [55, 1300],
  [65, 800],
  [75, 350],
  [90, 150],
];

/**
 * Estimates real alpine timberline elevation (m) from latitude.
 * Keeps Sierra Nevada (~37.7°N) around ~3170 m while preserving ~1920 m in the Carpathians (~46.6°N).
 */
export function estimateTreeLineM(latDeg: number): number {
  const absLat = clamp(Math.abs(latDeg), 0, 90);
  for (let i = 1; i < TREELINE_CURVE.length; i++) {
    const [lat0, el0] = TREELINE_CURVE[i - 1];
    const [lat1, el1] = TREELINE_CURVE[i];
    if (absLat <= lat1) {
      const t = (absLat - lat0) / Math.max(1e-4, lat1 - lat0);
      return Math.round(lerp(el0, el1, t));
    }
  }
  return 150;
}

export interface ClassifyForestInput {
  tempNorm: number;
  moistureNorm: number;
  altRatio: number;
  waterDistM?: number;
  noise: number;
  bankType?: BankCode;
  /** Smooth 0..1 mountain-terrain mask (high relief / mountain massif) with 100-200 m foot blend. */
  mountainTerrain01?: number;
  /** Local terrain slope in degrees (flat basins favor wetlands). */
  slopeDeg?: number;
  /** Local valley concavity (-0.5 ridge .. +1.0 concave basin). */
  valley?: number;
  /** Optional 0..1 Mediterranean climate weight from offline Köppen lookup (0 preserves exact temperate output). */
  mediterranean01?: number;
  /** Optional 0..1 warm-belt biome overrides (all default 0 for strict temperate parity). */
  oliveGrove01?: number;
  orangeGrove01?: number;
  palmCoast01?: number;
  savanna01?: number;
  hotDesert01?: number;
  rainforest01?: number;
}

export function classifyForestType(input: ClassifyForestInput): ForestTypeCode {
  const { tempNorm, moistureNorm, altRatio, noise, bankType, mountainTerrain01 } = input;
  const wDist = input.waterDistM ?? 999;
  const slopeDeg = input.slopeDeg ?? 6;
  const valley = input.valley ?? 0;
  const med01 = input.mediterranean01 ?? 0;
  const olive01 = input.oliveGrove01 ?? 0;
  const orange01 = input.orangeGrove01 ?? 0;
  const palm01 = input.palmCoast01 ?? 0;
  const sav01 = input.savanna01 ?? 0;
  const des01 = input.hotDesert01 ?? 0;
  const trf01 = input.rainforest01 ?? 0;
  const warmMax = Math.max(med01, olive01, orange01, palm01, sav01, des01, trf01);

  if (altRatio >= 0.88) return FOREST_TYPE_ALPINE;
  // Large continuous mountain forest areas become pure Mountain Conifer Forest up to the treeline
  const mtnMask = mountainTerrain01 ?? (altRatio >= 0.44 && tempNorm >= 0.30 ? 1.0 : 0.0);
  if (mtnMask >= 0.5 && altRatio >= 0.32 && altRatio < 0.92 && warmMax < 0.55) {
    return FOREST_TYPE_MOUNTAIN_CONIFER;
  }
  // Specific warm-belt overrides (only active when corresponding weight > 0)
  if (altRatio < 0.76) {
    if (olive01 >= 0.5 && slopeDeg <= 14 && wDist >= 8) return FOREST_TYPE_OLIVE_GROVE;
    if (orange01 >= 0.5 && slopeDeg <= 14 && wDist >= 8) return FOREST_TYPE_ORANGE_GROVE;
    if (palm01 >= 0.5) return FOREST_TYPE_PALM_COAST;
    if (trf01 >= 0.45) return FOREST_TYPE_RAINFOREST;
    if (des01 >= 0.48) return FOREST_TYPE_HOT_DESERT;
    if (sav01 >= 0.45) return FOREST_TYPE_SAVANNA;
  }
  // Close to rivers/lakes (outside water margin) favors riparian willow/alder fringe
  if (wDist <= 22 && altRatio < 0.72 && (bankType === BANK_MUD || bankType === BANK_REEDS || moistureNorm > 0.56)) {
    return FOREST_TYPE_RIPARIAN;
  }
  // Mediterranean scrub/woodland overrides warm lowland/hill zones while altitude still reverts high peaks to alpine/conifer
  if (med01 >= 0.45 && altRatio < 0.76) {
    return FOREST_TYPE_MEDITERRANEAN;
  }
  // Low-slope waterlogged basins & damp flats form wetland/marsh woods & bogs
  if (
    altRatio < 0.62 &&
    slopeDeg <= 11 &&
    (moistureNorm >= 0.72 || (valley >= 0.28 && moistureNorm >= 0.64))
  ) {
    return FOREST_TYPE_WETLAND;
  }
  if (altRatio >= 0.60 || tempNorm < 0.32) {
    return FOREST_TYPE_BOREAL;
  }
  if (moistureNorm < 0.34 && tempNorm >= 0.32) {
    return FOREST_TYPE_PINE_HEATH;
  }
  if (tempNorm >= 0.52 && moistureNorm >= 0.44 && noise > 0.38) {
    return FOREST_TYPE_BROADLEAF;
  }
  return FOREST_TYPE_MIXED;
}

/**
 * Computes continuous normalized weights across the 15 forest types:
 * [BOREAL, PINE_HEATH, MIXED, BROADLEAF, ALPINE, RIPARIAN, MOUNTAIN_CONIFER, WETLAND,
 *  MEDITERRANEAN, OLIVE_GROVE, ORANGE_GROVE, PALM_COAST, SAVANNA, HOT_DESERT, RAINFOREST]
 * Strictly leaves w[8..14] = 0 when warm weights are 0/undefined for exact temperate parity.
 */
export function computeForestTypeWeights(
  input: ClassifyForestInput,
  outWeights?: Float32Array,
): Float32Array {
  const w = outWeights ?? new Float32Array(FOREST_WEIGHT_COUNT);
  const { tempNorm, moistureNorm, altRatio, noise, bankType, mountainTerrain01 } = input;
  const wDist = input.waterDistM ?? 999;
  const slopeDeg = input.slopeDeg ?? 6;
  const valley = input.valley ?? 0;
  const med01 = clamp(input.mediterranean01 ?? 0, 0, 1);
  const olive01 = clamp(input.oliveGrove01 ?? 0, 0, 1);
  const orange01 = clamp(input.orangeGrove01 ?? 0, 0, 1);
  const palm01 = clamp(input.palmCoast01 ?? 0, 0, 1);
  const sav01 = clamp(input.savanna01 ?? 0, 0, 1);
  const des01 = clamp(input.hotDesert01 ?? 0, 0, 1);
  const trf01 = clamp(input.rainforest01 ?? 0, 0, 1);

  // Smooth overlapping climate/altitude envelopes (~100-200 m wide in world space)
  const wAlpine = smoothstep(0.82, 0.95, altRatio);
  const wBorealAlt = smoothstep(0.50, 0.68, altRatio);
  const wBorealTemp = 1.0 - smoothstep(0.24, 0.44, tempNorm);
  const wBoreal = Math.max(wBorealAlt, wBorealTemp) * (1.0 - wAlpine * 0.82);

  const dryMask = 1.0 - smoothstep(0.24, 0.46, moistureNorm);
  const warmEnoughForHeath = smoothstep(0.26, 0.44, tempNorm);
  const wPineHeath = dryMask * warmEnoughForHeath * (1.0 - wAlpine * 0.9);

  const broadTemp = smoothstep(0.42, 0.62, tempNorm);
  const broadMoist = smoothstep(0.36, 0.56, moistureNorm);
  const broadMacro = smoothstep(0.30, 0.60, noise);
  const wBroadleaf = broadTemp * broadMoist * (0.45 + 0.55 * broadMacro) * (1.0 - wAlpine) * (1.0 - wBorealAlt * 0.85);

  const bankWetBonus = bankType === BANK_MUD || bankType === BANK_REEDS ? 1.0 : moistureNorm > 0.52 ? 0.72 : 0.35;
  const wRiparian =
    altRatio < 0.74
      ? (1.0 - smoothstep(6, 38, wDist)) * bankWetBonus * (1.0 - wAlpine)
      : 0;

  // Wetland / marsh envelope: flat concave hollows & high-moisture lowlands (never on steep slopes or alpine peaks)
  const flatWetMask = 1.0 - smoothstep(4.0, 15.0, slopeDeg);
  const wetElevMask = (1.0 - wAlpine) * (1.0 - smoothstep(0.46, 0.70, altRatio));
  const wetMoistMask = smoothstep(0.58, 0.80, moistureNorm);
  const basinBoost = 0.62 + 0.58 * smoothstep(-0.04, 0.42, valley);
  const awayFromBank = valley >= 0.25 ? 1.0 : smoothstep(8, 28, wDist);
  const wWetland = flatWetMask * wetElevMask * wetMoistMask * basinBoost * awayFromBank;

  // Mixed forest fills the broad natural bridge between conifers & broadleaf
  const midTemp = smoothstep(0.26, 0.46, tempNorm) * (1.0 - smoothstep(0.68, 0.90, tempNorm));
  const midMoist = smoothstep(0.26, 0.46, moistureNorm);
  const wMixed = Math.max(0.08, midTemp * midMoist * (1.0 - Math.max(wAlpine, wBorealAlt * 0.75)) * 0.95);

  const mtnRaw =
    mountainTerrain01 !== undefined
      ? clamp(mountainTerrain01, 0, 1)
      : smoothstep(0.40, 0.56, altRatio) * smoothstep(0.26, 0.40, tempNorm);
  const mtnDominance = smoothstep(0.10, 0.86, mtnRaw);
  const lowlandKeep = 1.0 - mtnDominance;

  // Warm-belt envelopes smoothly fade out at high altitudes so cold peaks stay alpine/temperate.
  // Desert & oasis plateau basins (e.g. Ouarzazate / Skoura / Draa Valley ~1000-1450 m) keep a slightly
  // higher keep threshold so warm desert oases never bleed into boreal spruce.
  const warmAltKeep = 1.0 - smoothstep(0.56, 0.84, altRatio);
  const desAltKeep = 1.0 - smoothstep(0.66, 0.90, altRatio);
  const slopeGroveKeep = (1.0 - smoothstep(10, 15, slopeDeg)) * smoothstep(6, 14, wDist);
  const wOlive = olive01 * warmAltKeep * slopeGroveKeep * 2.2;
  const wOrange = orange01 * warmAltKeep * slopeGroveKeep * 2.2;
  const palmAltKeep = des01 > 0.35 ? desAltKeep : warmAltKeep;
  const wPalm = palm01 * palmAltKeep * 2.8;
  const wSav = sav01 * warmAltKeep * (1.0 - wRiparian * 0.55) * 1.8;
  const wDes = des01 * desAltKeep * (1.0 - clamp(palm01 * 1.5, 0, 1)) * 2.0;
  const wTrf = trf01 * warmAltKeep * 2.1;
  const wMedRaw = med01 > 0
    ? med01 * warmAltKeep * (1.0 - wRiparian * 0.75) * (1.0 - wWetland * 0.65) * (1.0 - clamp(olive01 + orange01 + palm01, 0, 1) * 0.85)
    : 0;
  const warmActivity = clamp(Math.max(wMedRaw, wOlive * 0.5, wOrange * 0.5, wPalm * 0.65, wSav * 0.65, wDes * 0.65, wTrf * 0.65), 0, 1);
  const warmLowlandEnvelope = Math.max(med01, olive01, orange01, palm01, sav01, des01, trf01);
  const warmKeepMax = Math.max(warmAltKeep, des01 > 0.25 ? desAltKeep : 0);
  const isWarmLowlandPure = warmLowlandEnvelope >= 0.28 && warmKeepMax > 0.25;
  const pureDesertOrOasis = (des01 >= 0.28 || (des01 > 0.15 && palm01 >= 0.22)) && desAltKeep > 0.20;
  const nonWarmScale = isWarmLowlandPure
    ? 0
    : warmActivity > 0
      ? 1.0 - smoothstep(0.0, 0.72, warmActivity) * 0.94
      : 1.0;

  w[0] = Math.max(0, wBoreal * lowlandKeep * nonWarmScale);
  w[1] = Math.max(0, wPineHeath * lowlandKeep * nonWarmScale);
  w[2] = Math.max(0, wMixed * lowlandKeep * nonWarmScale);
  w[3] = Math.max(0, wBroadleaf * lowlandKeep * nonWarmScale);
  w[4] = Math.max(0, wAlpine * (isWarmLowlandPure || pureDesertOrOasis ? 0 : 1));
  w[5] = Math.max(
    0,
    wRiparian *
      (1.0 - smoothstep(0.35, 0.85, mtnRaw)) *
      (pureDesertOrOasis ? 0 : isWarmLowlandPure ? 0.18 : wDes > 0.4 ? 0.25 : 1.0),
  );
  w[6] = Math.max(0, mtnDominance * (1.0 - wAlpine) * nonWarmScale);
  w[7] = Math.max(
    0,
    wWetland *
      lowlandKeep *
      (isWarmLowlandPure || pureDesertOrOasis ? 0 : warmActivity > 0 ? 1.0 - warmActivity * 0.6 : 1.0),
  );
  w[8] = Math.max(0, wMedRaw * 1.4);
  w[9] = Math.max(0, wOlive);
  w[10] = Math.max(0, wOrange);
  w[11] = Math.max(0, wPalm);
  w[12] = Math.max(0, wSav);
  w[13] = Math.max(0, wDes);
  w[14] = Math.max(0, wTrf);

  let sum = 0;
  for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) sum += w[i];
  if (sum > 1e-5) {
    const inv = 1 / sum;
    for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) w[i] *= inv;
  } else {
    w[2] = 1.0; // default mixed
  }
  return w;
}

/** Returns the dominant ForestTypeCode from a 6-channel weight vector. */
export function getDominantForestType(weights: ArrayLike<number>): ForestTypeCode {
  let bestIdx = 2;
  let bestW = -1;
  for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) {
    if (weights[i] > bestW) {
      bestW = weights[i];
      bestIdx = i;
    }
  }
  return FOREST_WEIGHT_TYPES[bestIdx] ?? FOREST_TYPE_MIXED;
}

/** Deterministically samples a ForestTypeCode from normalized 6-channel weights using roll01 in [0, 1). */
export function pickWeightedForestType(weights: ArrayLike<number>, roll01: number): ForestTypeCode {
  let total = 0;
  for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) total += weights[i];
  if (total <= 1e-5) return FOREST_TYPE_MIXED;
  let target = clamp(roll01, 0, 0.999999) * total;
  for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) {
    target -= weights[i];
    if (target <= 0) return FOREST_WEIGHT_TYPES[i];
  }
  return FOREST_TYPE_MIXED;
}

/** Computes blended RGB ground-floor tint [0..1] from normalized 6-channel forest-type weights. */
export function computeBlendedForestGroundTint(
  weights: ArrayLike<number>,
  out?: [number, number, number],
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let sum = 0;
  for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) {
    const wi = weights[i];
    if (wi <= 0) continue;
    const t = FOREST_TYPE_GROUND_TINTS[FOREST_WEIGHT_TYPES[i]];
    r += t[0] * wi;
    g += t[1] * wi;
    b += t[2] * wi;
    sum += wi;
  }
  const res = out ?? [1, 1, 1];
  if (sum > 1e-5) {
    const inv = 1 / sum;
    res[0] = r * inv;
    res[1] = g * inv;
    res[2] = b * inv;
  } else {
    res[0] = 1;
    res[1] = 1;
    res[2] = 1;
  }
  return res;
}

/** Computes blended preview RGB color from normalized 6-channel forest-type weights & edge factor. */
export function computeBlendedForestViewRgb(
  weights: ArrayLike<number>,
  edgeFactor01: number,
): [number, number, number] {
  const t = clamp(edgeFactor01, 0, 1);
  let r = 0;
  let g = 0;
  let b = 0;
  let sum = 0;
  for (let i = 0; i < FOREST_WEIGHT_COUNT; i++) {
    const wi = weights[i];
    if (wi <= 0.001) continue;
    const meta = FOREST_TYPE_META[FOREST_WEIGHT_TYPES[i]];
    let mr: number;
    let mg: number;
    let mb: number;
    if (t < 0.5) {
      const k = t * 2;
      mr = lerp(meta.edgeRgb[0], meta.rgb[0], k);
      mg = lerp(meta.edgeRgb[1], meta.rgb[1], k);
      mb = lerp(meta.edgeRgb[2], meta.rgb[2], k);
    } else {
      const k = (t - 0.5) * 2;
      mr = lerp(meta.rgb[0], meta.coreRgb[0], k);
      mg = lerp(meta.rgb[1], meta.coreRgb[1], k);
      mb = lerp(meta.rgb[2], meta.coreRgb[2], k);
    }
    r += mr * wi;
    g += mg * wi;
    b += mb * wi;
    sum += wi;
  }
  if (sum > 1e-5) {
    const inv = 1 / sum;
    return [Math.round(r * inv), Math.round(g * inv), Math.round(b * inv)];
  }
  const m = FOREST_TYPE_META[FOREST_TYPE_MIXED];
  return [m.rgb[0], m.rgb[1], m.rgb[2]];
}

/**
 * Computes the Biome View RGB color for a single cell (shared between 2D editor and 3D preview).
 */
/**
 * Returns distinct PSX Biome View RGB colors for water categories:
 * - coastal shallows: turquoise-blue
 * - open ocean / deep sea: deep marine blue
 * - inland lake / river: standard PSX water blue
 */
export function getBiomeViewWaterColor(
  isOcean: boolean,
  isShallow = false,
): readonly [number, number, number] {
  if (isOcean && isShallow) return [56, 138, 162];
  if (isOcean) return [28, 72, 126];
  return [44, 98, 156];
}

export function getBiomeViewColor(
  biome: BiomeCode,
  bank: BankCode,
  bankWeight01: number,
  forestType: ForestTypeCode,
  edgeFactor01: number,
  isWater: boolean,
): readonly [number, number, number] {
  if (isWater) {
    return [44, 98, 156];
  }
  if (biome === BIOME_WATER) {
    return [102, 148, 72];
  }
  if (bankWeight01 > 0.34) {
    if (bank === BANK_SAND) return [192, 178, 132];
    if (bank === BANK_SANDY_MUD) return [196, 190, 168];
    if (bank === BANK_ROCK) return [178, 178, 170];
    if (bank === BANK_GRAVEL) return [158, 160, 154];
    if (bank === BANK_MUD) return [96, 92, 72];
    if (bank === BANK_REEDS) return [92, 132, 66];
  }
  if (biome === BIOME_SAND) return [188, 176, 134];
  if (biome === BIOME_ROCK) {
    if (forestType !== FOREST_TYPE_NONE) {
      const meta = FOREST_TYPE_META[forestType] ?? FOREST_TYPE_META[FOREST_TYPE_PINE_HEATH];
      const t = clamp(edgeFactor01, 0, 0.75);
      return [
        Math.round(lerp(128, meta.edgeRgb[0], t * 0.85)),
        Math.round(lerp(134, meta.edgeRgb[1], t * 0.85)),
        Math.round(lerp(140, meta.edgeRgb[2], t * 0.85)),
      ];
    }
    return [128, 134, 140];
  }
  if (biome === BIOME_SOIL) return [114, 112, 82];
  if (biome === BIOME_FOREST) {
    const meta = FOREST_TYPE_META[forestType] ?? FOREST_TYPE_META[FOREST_TYPE_MIXED];
    // Blend from sparse outer edge RGB -> deep dense core RGB so players read forest density at a glance
    const t = clamp(edgeFactor01, 0, 1);
    if (t < 0.5) {
      const k = t * 2;
      return [
        Math.round(lerp(meta.edgeRgb[0], meta.rgb[0], k)),
        Math.round(lerp(meta.edgeRgb[1], meta.rgb[1], k)),
        Math.round(lerp(meta.edgeRgb[2], meta.rgb[2], k)),
      ];
    }
    const k = (t - 0.5) * 2;
    return [
      Math.round(lerp(meta.rgb[0], meta.coreRgb[0], k)),
      Math.round(lerp(meta.rgb[1], meta.coreRgb[1], k)),
      Math.round(lerp(meta.rgb[2], meta.coreRgb[2], k)),
    ];
  }
  if (biome === BIOME_GRASS) {
    if (forestType === FOREST_TYPE_SUNNY_GLADE) {
      return FOREST_TYPE_META[FOREST_TYPE_SUNNY_GLADE].rgb;
    }
    if (forestType === FOREST_TYPE_WETLAND) {
      return [76, 110, 72];
    }
    if (forestType === FOREST_TYPE_MEDITERRANEAN) {
      return [154, 152, 102];
    }
    if (forestType === FOREST_TYPE_OLIVE_GROVE) {
      return OLIVE_GROVE_MAP_COLOR;
    }
    if (forestType === FOREST_TYPE_ORANGE_GROVE) {
      return ORANGE_GROVE_MAP_COLOR;
    }
    if (forestType === FOREST_TYPE_PALM_COAST) {
      return PALM_COAST_MAP_COLOR;
    }
    if (forestType === FOREST_TYPE_SAVANNA) {
      return SAVANNA_MAP_COLOR;
    }
    if (forestType === FOREST_TYPE_HOT_DESERT) {
      return HOT_DESERT_MAP_COLOR;
    }
    if (forestType === FOREST_TYPE_RAINFOREST) {
      return RAINFOREST_MAP_COLOR;
    }
    return [102, 148, 72];
  }
  return [102, 146, 72];
}

export interface PreviewEcologyResult extends MapEcologySnapshot {}

/**
 * Single unified biome & ecology builder shared by 2D Biome View, 3D Preview,
 * ground terrain shader, undergrowth, and deterministic tree baking.
 * - Cleans tiny patches < ~150 m (narrow riverbank strips excepted)
 * - Bends borders gently with domain-warped noise (water & banks never move)
 * - Macro forest-type regions ~400-1500 m, meadows ~150-600 m, seed-varied
 * - Continuous 6-type forest weights overlapping over ~100-200 m
 * - Signed edge distance + variable 60-180 m edge width -> paired density, height/sapling & shrub factors
 */
/** Fast separable [1, 2, 1]/4 isotropic smoothing pass for square Float32 grids. */
function smoothFloatGrid(src: Float32Array, size: number, passes = 2): Float32Array {
  let cur = new Float32Array(src);
  const tmp = new Float32Array(src.length);
  let dst = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let z = 0; z < size; z++) {
      const row = z * size;
      for (let x = 0; x < size; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x + 1 < size ? x + 1 : size - 1;
        tmp[row + x] = (cur[row + xm] + cur[row + x] * 2 + cur[row + xp]) * 0.25;
      }
    }
    for (let z = 0; z < size; z++) {
      const zm = (z > 0 ? z - 1 : 0) * size;
      const z0 = z * size;
      const zp = (z + 1 < size ? z + 1 : size - 1) * size;
      for (let x = 0; x < size; x++) {
        dst[z0 + x] = (tmp[zm + x] + tmp[z0 + x] * 2 + tmp[zp + x]) * 0.25;
      }
    }
    const swap = cur;
    cur = dst;
    dst = swap;
  }
  return cur;
}

export function computeMapEcology(opts: {
  heights: Float32Array;
  gridSize: number;
  sizeM: number;
  biomeMask: Uint8Array;
  bankMask: Uint8Array;
  bankWeight: Uint8Array;
  activeWaterSurface?: Float32Array;
  waterSdf?: Float32Array;
  waterSdfSize?: number;
  oceanMask?: Uint8Array;
  oceanMaskSize?: number;
  coastalShallowMask?: Uint8Array;
  coastalShallowMaskSize?: number;
  lat: number;
  lon?: number;
  treeLineM: number;
  outSize?: number;
  sunnyGlades?: ReadonlyArray<BakedSunnyGladeSite>;
  mountainConiferGlades?: ReadonlyArray<BakedSunnyGladeSite>;
  /** Optional rasterized OSM `landuse=orchard` mask (0=none, 1=olive, 2=orange). */
  orchardMask?: Uint8Array;
  orchardMaskSize?: number;
}): PreviewEcologyResult {
  const { heights, gridSize, sizeM, biomeMask, bankMask, bankWeight, activeWaterSurface, lat, treeLineM } = opts;
  const n = opts.outSize ?? Math.min(128, gridSize);
  const total = n * n;
  const cellM = sizeM / Math.max(1, n - 1);
  const half = sizeM * 0.5;
  const absLat = Math.abs(lat);
  const seed = computeBiomeSeed(lat, opts.lon ?? 0);
  const scale = computeBiomeScaleFactor(sizeM);
  const regionalProfile = computeRegionalEcologyProfile(lat, opts.lon ?? 0);

  // Seed-varied macro region wavelengths (400-1500 m at full scale, scaled down for 1-2 km maps)
  const regionWaveM = lerp(520, 1380, hash1D(seed, 5101)) * scale;
  const subRegionWaveM = lerp(380, 760, hash1D(seed, 5113)) * scale;
  const regionFreq = 1.0 / Math.max(120, regionWaveM);
  const subRegionFreq = 1.0 / Math.max(100, subRegionWaveM);
  const regionWarpAmpM = lerp(110, 260, hash1D(seed, 5129)) * scale;

  // Seed-varied meadow/clearing wavelength (150-600 m at full scale)
  const meadowWaveM = lerp(210, 540, hash1D(seed, 5201)) * scale;
  const meadowFreq = 1.0 / Math.max(60, meadowWaveM);

  // Small-patch merge threshold (~150 m diameter at full scale, scaled down on 1-2 km maps)
  const minPatchDiameterM = 150 * scale;
  const minPatchAreaM2 = Math.PI * (minPatchDiameterM * 0.5) * (minPatchDiameterM * 0.5);

  const elevArr = new Float32Array(total);
  const bankArr = new Uint8Array(total);
  const bankWArr = new Uint8Array(total);
  const isWaterArr = new Uint8Array(total);
  const rawBiome = new Uint8Array(total);
  const protectedMask = new Uint8Array(total);

  const hasOceanMask =
    !!opts.oceanMask &&
    (opts.oceanMaskSize ?? 0) >= 2 &&
    opts.oceanMask.length >= (opts.oceanMaskSize ?? 0) * (opts.oceanMaskSize ?? 0);
  const oceanN = hasOceanMask ? (opts.oceanMaskSize as number) : 0;
  const srcOcean = hasOceanMask ? (opts.oceanMask as Uint8Array) : null;
  const hasShallowMask =
    hasOceanMask &&
    !!opts.coastalShallowMask &&
    (opts.coastalShallowMaskSize ?? oceanN) >= 2 &&
    opts.coastalShallowMask.length >= (opts.coastalShallowMaskSize ?? oceanN) * (opts.coastalShallowMaskSize ?? oceanN);
  const shallowN = hasShallowMask ? (opts.coastalShallowMaskSize ?? oceanN) : 0;
  const srcShallow = hasShallowMask ? (opts.coastalShallowMask as Uint8Array) : null;
  const ecoOcean = hasOceanMask ? new Uint8Array(total) : undefined;
  const ecoShallow = hasOceanMask ? new Uint8Array(total) : undefined;

  for (let z = 0; z < n; z++) {
    const sz = Math.min(gridSize - 1, Math.round((z / Math.max(1, n - 1)) * (gridSize - 1)));
    const rowS = sz * gridSize;
    const oz = hasOceanMask ? Math.min(oceanN - 1, Math.round((z / Math.max(1, n - 1)) * (oceanN - 1))) : 0;
    const shz = hasShallowMask ? Math.min(shallowN - 1, Math.round((z / Math.max(1, n - 1)) * (shallowN - 1))) : 0;
    for (let x = 0; x < n; x++) {
      const sx = Math.min(gridSize - 1, Math.round((x / Math.max(1, n - 1)) * (gridSize - 1)));
      const si = rowS + sx;
      const i = z * n + x;
      const b = biomeMask[si];
      const wSurf = activeWaterSurface ? activeWaterSurface[si] : NaN;
      let isOcean = false;
      if (srcOcean && ecoOcean) {
        const ox = Math.min(oceanN - 1, Math.round((x / Math.max(1, n - 1)) * (oceanN - 1)));
        isOcean = srcOcean[oz * oceanN + ox] === 1;
        ecoOcean[i] = isOcean ? 1 : 0;
        if (srcShallow && ecoShallow && isOcean) {
          const shx = Math.min(shallowN - 1, Math.round((x / Math.max(1, n - 1)) * (shallowN - 1)));
          ecoShallow[i] = srcShallow[shz * shallowN + shx] === 1 ? 1 : 0;
        }
      }
      const isWater = Number.isFinite(wSurf) || isOcean;
      elevArr[i] = heights[si];
      bankArr[i] = bankMask[si];
      bankWArr[i] = bankWeight[si];
      isWaterArr[i] = isWater ? 1 : 0;
      rawBiome[i] = isWater ? BIOME_WATER : (b === BIOME_WATER ? BIOME_GRASS : b);
      if (isWater || bankWeight[si] > 165) {
        protectedMask[i] = 1;
      }
    }
  }

  // Approximate distance to nearest water cell in metres (never modifies water).
  // Seed from opts.waterSdf when available so narrow 8–12 m streams passing between
  // coarse ecology grid samples still drive riparian, wet-meadow, and wetland transitions.
  const wDist = new Float32Array(total);
  const INF = 1e6;
  const diag = cellM * 1.41421356;
  const hasSdf = !!opts.waterSdf && (opts.waterSdfSize ?? 0) >= 8 && opts.waterSdf.length >= (opts.waterSdfSize ?? 0) * (opts.waterSdfSize ?? 0);
  const sdfN = hasSdf ? (opts.waterSdfSize as number) : 0;
  const sdfArr = hasSdf ? (opts.waterSdf as Float32Array) : null;
  for (let z = 0; z < n; z++) {
    const row = z * n;
    const sz = hasSdf ? Math.min(sdfN - 1, Math.round((z / Math.max(1, n - 1)) * (sdfN - 1))) : 0;
    for (let x = 0; x < n; x++) {
      const i = row + x;
      let d = isWaterArr[i] ? 0 : INF;
      if (d > 0 && sdfArr) {
        const sx = Math.min(sdfN - 1, Math.round((x / Math.max(1, n - 1)) * (sdfN - 1)));
        const sd = sdfArr[sz * sdfN + sx];
        if (Number.isFinite(sd) && sd < d) {
          d = sd > 0 ? sd : 0;
        }
      }
      wDist[i] = d;
    }
  }
  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const i = row + x;
      let d = wDist[i];
      if (d === 0) continue;
      if (x > 0 && wDist[i - 1] + cellM < d) d = wDist[i - 1] + cellM;
      if (z > 0) {
        if (wDist[i - n] + cellM < d) d = wDist[i - n] + cellM;
        if (x > 0 && wDist[i - n - 1] + diag < d) d = wDist[i - n - 1] + diag;
        if (x + 1 < n && wDist[i - n + 1] + diag < d) d = wDist[i - n + 1] + diag;
      }
      wDist[i] = d;
    }
  }
  for (let z = n - 1; z >= 0; z--) {
    const row = z * n;
    for (let x = n - 1; x >= 0; x--) {
      const i = row + x;
      let d = wDist[i];
      if (d === 0) continue;
      if (x + 1 < n && wDist[i + 1] + cellM < d) d = wDist[i + 1] + cellM;
      if (z + 1 < n) {
        if (wDist[i + n] + cellM < d) d = wDist[i + n] + cellM;
        if (x + 1 < n && wDist[i + n + 1] + diag < d) d = wDist[i + n + 1] + diag;
        if (x > 0 && wDist[i + n - 1] + diag < d) d = wDist[i + n - 1] + diag;
      }
      wDist[i] = d;
    }
  }

  // Only hard-protect actual water & immediate shoreline edge so forest edges around
  // ponds, lakes, and rivers smooth organically instead of freezing into sharp grid walls.
  const riverProtectDist = 4 * scale;
  for (let i = 0; i < total; i++) {
    if (wDist[i] <= riverProtectDist) protectedMask[i] = 1;
  }

  // Optional OSM oasis & desert orchard stamp (code 3 = explicit oasis/date-palm, code 4 = desert orchard)
  const mapDesert01 = lookupClimateWeights(lat, opts.lon ?? 0).hotDesert;
  const osmOasisArr = new Uint8Array(total);
  if (opts.orchardMask && (opts.orchardMaskSize ?? 0) >= 2) {
    const os = opts.orchardMaskSize as number;
    for (let z = 0; z < n; z++) {
      const oz = Math.min(os - 1, Math.round((z / Math.max(1, n - 1)) * (os - 1)));
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        if (isWaterArr[i] || bankWArr[i] > 155) continue;
        const ox = Math.min(os - 1, Math.round((x / Math.max(1, n - 1)) * (os - 1)));
        const code = opts.orchardMask[oz * os + ox];
        if (code === 3 || (code === 4 && mapDesert01 > 0.35)) {
          osmOasisArr[i] = 1;
          if (rawBiome[i] !== BIOME_ROCK) {
            rawBiome[i] = BIOME_FOREST;
          }
          protectedMask[i] = 1;
        }
      }
    }
  }

  // 1. Merge tiny biome speckles (<~150 m across, or <~45 m inside hot deserts so narrow wadi oases survive)
  const effectiveMinPatchAreaM2 =
    mapDesert01 > 0.35
      ? Math.min(minPatchAreaM2, Math.max(cellM * cellM * 3.1, 2200))
      : minPatchAreaM2;
  const cleanedBiome = removeSmallBiomePatches(rawBiome, n, cellM, effectiveMinPatchAreaM2, protectedMask);
  // 2. Domain-warp borders for organic bays & fingers without straight grid steps
  const warpedBiomeMask = warpBiomeMaskBorders(cleanedBiome, n, sizeM, scale, seed, protectedMask);

  const slopeArr = new Float32Array(total);
  const northArr = new Float32Array(total);
  const rawValleyArr = new Float32Array(total);
  const isForest = new Uint8Array(total);
  // Filter out any glade sitting inside desert, savanna, rainforest, or low Mediterranean climate
  // (protects against stale cached glades as well as fresh generation)
  const isGladeClimateAllowed = (gxM: number, gzM: number): boolean => {
    const ux = clamp((gxM + half) / Math.max(1, sizeM), 0, 1);
    const uz = clamp((gzM + half) / Math.max(1, sizeM), 0, 1);
    const xi = Math.min(n - 1, Math.round(ux * (n - 1)));
    const zi = Math.min(n - 1, Math.round(uz * (n - 1)));
    const altR = clamp(elevArr[zi * n + xi] / Math.max(120, treeLineM), 0, 1.2);
    const cwG = estimateClimateWeights(lat, opts.lon ?? 0, altR);
    return cwG.hotDesert <= 0.15 && cwG.savanna <= 0.20 && cwG.tropicalRainforest <= 0.20 && cwG.mediterranean <= 0.45;
  };
  const glades = (opts.sunnyGlades ?? []).filter((g) => isGladeClimateAllowed(g.cx, g.cz));
  const mtnGlades = (opts.mountainConiferGlades ?? []).filter((g) => isGladeClimateAllowed(g.cx, g.cz));
  const valStep = Math.max(2, Math.min(4, Math.round(n / 48)));

  for (let z = 0; z < n; z++) {
    const pzN = Math.max(0, z - 1);
    const pzS = Math.min(n - 1, z + 1);
    const dyM = Math.max(1, (pzS - pzN) * cellM);
    const vzN = Math.max(0, z - valStep);
    const vzS = Math.min(n - 1, z + valStep);
    const wz = -half + (z / Math.max(1, n - 1)) * sizeM;
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      const wx = -half + (x / Math.max(1, n - 1)) * sizeM;
      const pxW = Math.max(0, x - 1);
      const pxE = Math.min(n - 1, x + 1);
      const dxM = Math.max(1, (pxE - pxW) * cellM);
      const dhdx = (elevArr[z * n + pxE] - elevArr[z * n + pxW]) / dxM;
      const dhdz = (elevArr[pzS * n + x] - elevArr[pzN * n + x]) / dyM;
      const gradMag = Math.hypot(dhdx, dhdz);
      const slopeDeg = (Math.atan(gradMag) * 180) / Math.PI;
      slopeArr[i] = slopeDeg;
      northArr[i] = gradMag > 0.08 ? clamp(dhdz / Math.max(0.08, gradMag), -1, 1) : 0;

      // Local concavity / basin measure comparing cell height against surrounding ring
      const vxW = Math.max(0, x - valStep);
      const vxE = Math.min(n - 1, x + valStep);
      const ringMean =
        (elevArr[vzN * n + x] +
          elevArr[vzS * n + x] +
          elevArr[z * n + vxW] +
          elevArr[z * n + vxE]) *
        0.25;
      rawValleyArr[i] = clamp((ringMean - elevArr[i]) / Math.max(10, cellM * valStep * 0.16), -0.5, 1.0);

      let b = warpedBiomeMask[i];
      if (isWaterArr[i]) {
        warpedBiomeMask[i] = BIOME_WATER;
        continue;
      }

      // Check Sunny Glade clearing overrides (matches irregular glades everywhere)
      let inGlade = false;
      for (let gi = 0; gi < glades.length; gi++) {
        const g = glades[gi];
        const dx = wx - g.cx;
        const dz = wz - g.cz;
        const maxR = g.radiusM * Math.max(1, g.aspect) * 1.88;
        if (dx * dx + dz * dz > maxR * maxR) continue;
        if (computeIrregularGladeNormDist(wx, wz, g) < 0.90) {
          inGlade = true;
          break;
        }
      }
      // Check Mountain Conifer glade clearing overrides
      if (!inGlade && mtnGlades.length > 0) {
        for (let gi = 0; gi < mtnGlades.length; gi++) {
          const g = mtnGlades[gi];
          const dx = wx - g.cx;
          const dz = wz - g.cz;
          const maxR = g.radiusM * Math.max(1, g.aspect) * 1.88;
          if (dx * dx + dz * dz > maxR * maxR) continue;
          if (computeIrregularGladeNormDist(wx, wz, g) < 0.90) {
            inGlade = true;
            break;
          }
        }
      }
      if (inGlade) {
        warpedBiomeMask[i] = BIOME_GRASS;
        continue;
      }

      const localTl = computeLocalTreeLineM(wx, wz, treeLineM, seed, northArr[i], 0);
      const shoreNoise = (fbm2D(wx * (0.011 / Math.max(0.35, scale)), wz * (0.011 / Math.max(0.35, scale)), 2, seed + 8821) - 0.5) * 6 * scale;
      const minForestWaterDist = Math.max(3.5 * scale, 5.5 * scale + shoreNoise);
      if (
        b === BIOME_FOREST &&
        wDist[i] > minForestWaterDist &&
        bankWArr[i] <= 155 &&
        elevArr[i] < localTl * 0.99 &&
        slopeDeg < 48
      ) {
        isForest[i] = 1;
      }
    }
  }

  // 3. Smooth forest-vs-open silhouette & round off any 90-degree grid corners in both
  //    warpedBiomeMask (BIOME_FOREST <-> BIOME_GRASS) and isForest without touching
  //    water, banks, cliffs, or Sunny Glades.
  const gladeMask = new Uint8Array(total);
  const allGlades = mtnGlades.length > 0 ? [...glades, ...mtnGlades] : glades;
  if (allGlades.length > 0) {
    for (let z = 0; z < n; z++) {
      const wz = -half + (z / Math.max(1, n - 1)) * sizeM;
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        if (isWaterArr[i]) continue;
        const wx = -half + (x / Math.max(1, n - 1)) * sizeM;
        for (let gi = 0; gi < allGlades.length; gi++) {
          const g = allGlades[gi];
          const dx = wx - g.cx;
          const dz = wz - g.cz;
          const maxR = g.radiusM * Math.max(1, g.aspect) * 1.88;
          if (dx * dx + dz * dz > maxR * maxR) continue;
          if (computeIrregularGladeNormDist(wx, wz, g) < 0.90) {
            gladeMask[i] = 1;
            break;
          }
        }
      }
    }
  }

  const forestPresence = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    forestPresence[i] = isForest[i] ? 1.0 : 0.0;
  }
  // 4 passes (~sigma ~2 cells) rounds off stairsteps & corners; multi-scale noise threshold
  // breaks up long straight axis-aligned satellite edges where smoothPresence sits at 0.50.
  const smoothPresence = smoothFloatGrid(forestPresence, n, 4);
  for (let z = 0; z < n; z++) {
    const wz = -half + (z / Math.max(1, n - 1)) * sizeM;
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      if (isWaterArr[i] || protectedMask[i] || gladeMask[i] || slopeArr[i] >= 48) continue;
      const b = warpedBiomeMask[i];
      if (b !== BIOME_FOREST && b !== BIOME_GRASS) continue;
      if (elevArr[i] >= treeLineM * 1.15) continue;
      const wx = -half + (x / Math.max(1, n - 1)) * sizeM;
      const edgeBreak =
        (domainWarpedFbm(wx, wz, 0.0042 / Math.max(0.35, scale), 55 * scale, seed + 6607, 2) - 0.5) * 0.24;
      const sp = smoothPresence[i] + edgeBreak;
      if (isForest[i] === 0 && sp > 0.56) {
        isForest[i] = 1;
        warpedBiomeMask[i] = BIOME_FOREST;
      } else if (isForest[i] === 1 && sp < 0.44) {
        isForest[i] = 0;
        warpedBiomeMask[i] = BIOME_GRASS;
      }
    }
  }

  // Signed distance transform (>0 inside forest, <0 outside in apron/meadow), then isotropic smoothing
  // to eliminate chamfer octagon/axis bias and turn borders into smooth organic contours.
  const rawSignedEdgeDistM = computeSignedForestEdgeDistanceM(isForest, n, cellM);
  const signedEdgeDistM = smoothFloatGrid(rawSignedEdgeDistM, n, 2);

  // Compute smooth mountain-terrain mask so large forest areas in mountains become pure Mountain Conifer Forest
  // with a soft 100-200 m blend into lowland forests at the foot of the mountains.
  const rawMountainMask = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (isWaterArr[i]) continue;
    const altR = elevArr[i] / Math.max(120, treeLineM);
    const slopeBoost = smoothstep(8.0, 21.0, slopeArr[i]);
    const elevBand = smoothstep(0.30, 0.44, altR);
    // Genuine mountain terrain: mid-to-upper elevations OR pronounced sloped foothills >= 0.24 treeline
    const reliefBand = smoothstep(0.22, 0.36, altR) * slopeBoost * 0.92;
    rawMountainMask[i] = Math.max(elevBand, reliefBand);
  }
  const footSmoothPasses = Math.max(2, Math.min(8, Math.round(145 / Math.max(12, cellM))));
  const smoothMountainMask = smoothFloatGrid(rawMountainMask, n, footSmoothPasses);
  const valleyArr = smoothFloatGrid(rawValleyArr, n, 2);

  const forestTypes = new Uint8Array(total);
  const edgeFactor = new Uint8Array(total);
  const heightFactor = new Uint8Array(total);
  const shrubFactor = new Uint8Array(total);
  const ecoRgba = new Uint8Array(total * 4);
  const surfWet = new Float32Array(total);
  const surfDry = new Float32Array(total);
  const surfHeath = new Float32Array(total);
  const surfMtnMeadow = new Float32Array(total);
  const typeWeights = new Uint8Array(total * FOREST_WEIGHT_COUNT);
  // Distinguish genuine isolated oasis pockets inside desert from a uniform false-positive forest sheet
  let oasisLandCount = 0;
  let oasisVegCount = 0;
  for (let i = 0; i < total; i++) {
    if (isWaterArr[i]) continue;
    oasisLandCount++;
    if (warpedBiomeMask[i] === BIOME_FOREST || warpedBiomeMask[i] === BIOME_GRASS || isForest[i] === 1) {
      oasisVegCount++;
    }
  }
  const hasDesertOasisContrast = oasisLandCount > 0 && oasisVegCount > 0 && oasisVegCount / oasisLandCount < 0.96;

  const tmpW = new Float32Array(FOREST_WEIGHT_COUNT);
  const tmpTint: [number, number, number] = [1, 1, 1];

  for (let z = 0; z < n; z++) {
    const wz = -half + (z / Math.max(1, n - 1)) * sizeM;
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      const wx = -half + (x / Math.max(1, n - 1)) * sizeM;
      const b = warpedBiomeMask[i];
      const slopeDeg = slopeArr[i];
      const northFacing = northArr[i];
      const localTl = computeLocalTreeLineM(wx, wz, treeLineM, seed, northFacing, 0);
      const krummholzN = sampleKrummholzPatchNoise(wx, wz, seed);
      const zones = computeAlpineZoneWeights(elevArr[i], localTl, krummholzN);
      const altRatio = zones.altRatio;
      const sd = signedEdgeDistM[i];

      // Mark Sunny Glades explicitly
      let inGlade = false;
      for (let gi = 0; gi < glades.length; gi++) {
        const g = glades[gi];
        const dx = wx - g.cx;
        const dz = wz - g.cz;
        const maxR = g.radiusM * Math.max(1, g.aspect) * 1.88;
        if (dx * dx + dz * dz > maxR * maxR) continue;
        if (computeIrregularGladeNormDist(wx, wz, g) < 0.92) {
          inGlade = true;
          break;
        }
      }
      if (inGlade && !isWaterArr[i]) {
        forestTypes[i] = FOREST_TYPE_SUNNY_GLADE;
        edgeFactor[i] = 0;
        heightFactor[i] = 0;
        shrubFactor[i] = 160;
        ecoRgba[i * 4] = 255;
        ecoRgba[i * 4 + 1] = 255;
        ecoRgba[i * 4 + 2] = 198;
        ecoRgba[i * 4 + 3] = 0;
        continue;
      }

      // Mark Mountain Conifer glade clearings (bright fresh grass, yellow & white flowers, low shrubs, few saplings)
      let inMtnGlade = false;
      for (let gi = 0; gi < mtnGlades.length; gi++) {
        const g = mtnGlades[gi];
        const dx = wx - g.cx;
        const dz = wz - g.cz;
        const maxR = g.radiusM * Math.max(1, g.aspect) * 1.88;
        if (dx * dx + dz * dz > maxR * maxR) continue;
        if (computeIrregularGladeNormDist(wx, wz, g) < 0.90) {
          inMtnGlade = true;
          break;
        }
      }
      if (inMtnGlade && !isWaterArr[i]) {
        forestTypes[i] = FOREST_TYPE_MOUNTAIN_CONIFER;
        edgeFactor[i] = 0;
        heightFactor[i] = 0;
        shrubFactor[i] = 185;
        ecoRgba[i * 4] = 236;
        ecoRgba[i * 4 + 1] = 255;
        ecoRgba[i * 4 + 2] = 186;
        ecoRgba[i * 4 + 3] = 0;
        continue;
      }

      if (isWaterArr[i] || slopeDeg >= 50) {
        ecoRgba[i * 4] = 255;
        ecoRgba[i * 4 + 1] = 255;
        ecoRgba[i * 4 + 2] = 255;
        ecoRgba[i * 4 + 3] = 0;
        continue;
      }

      // Large seed-varied domain-warped region noise (400-1500 m) + gentle sub-region detail
      const macroNoise = domainWarpedFbm(wx, wz, regionFreq, regionWarpAmpM, seed + 5119, 3);
      const subNoise = fbm2D(wx * subRegionFreq, wz * subRegionFreq, 2, seed + 5237);
      const blendNoise = clamp(macroNoise * 0.72 + subNoise * 0.28, 0, 1);
      const meadowGroupNoise = domainWarpedFbm(wx, wz, meadowFreq, 80 * scale, seed + 5407, 2);

      const cw = estimateClimateWeights(lat, opts.lon ?? 0, altRatio);
      const med01 = cw.mediterranean;
      const sav01 = cw.savanna;
      const des01 = cw.hotDesert;
      const trf01 = cw.tropicalRainforest;
      const tp01 = cw.tropicalParadise;
      const warmAny = clamp(med01 + sav01 + des01 + trf01 + tp01, 0, 1);

      const valley = valleyArr[i];
      const climate = estimateTemperatureAndMoisture({
        absLat,
        altRatio,
        northFacing,
        waterDistM: wDist[i],
        valley,
        slopeDeg,
        noise: blendNoise,
        regionalMoistureBias: warmAny < 0.25 ? regionalProfile.moistureBias * (1 - warmAny) : 0,
      });

      // Optional OSM `landuse=orchard` mask (1 = olive, 2 = orange), falling back smoothly to
      // satellite/ground-color heuristic in warm Mediterranean regions on gentle dry non-rocky ground.
      let olive01 = 0;
      let orange01 = 0;
      const canHaveGrove = slopeDeg <= 14 && wDist[i] >= 10 && b !== BIOME_ROCK && b !== BIOME_WATER && altRatio < 0.62;
      if (canHaveGrove && opts.orchardMask && (opts.orchardMaskSize ?? 0) >= 2) {
        const os = opts.orchardMaskSize as number;
        const ox = Math.min(os - 1, Math.round((x / Math.max(1, n - 1)) * (os - 1)));
        const oz = Math.min(os - 1, Math.round((z / Math.max(1, n - 1)) * (os - 1)));
        const code = opts.orchardMask[oz * os + ox];
        if (code === 1) olive01 = 1.0;
        else if (code === 2) orange01 = 1.0;
      } else if (canHaveGrove && med01 > 0.45 && (b === BIOME_GRASS || b === BIOME_SOIL)) {
        const grovePatch = fbm2D(wx * 0.0028, wz * 0.0028, 2, seed + 16301);
        const [estOlive, estOrange] = estimateOrchardFromGroundColor(
          b === BIOME_SOIL ? 148 : 96,
          b === BIOME_SOIL ? 124 : 118,
          b === BIOME_SOIL ? 86 : 72,
          slopeDeg,
          false,
          false,
        );
        if (grovePatch > 0.68 && estOlive > 0) olive01 = clamp(med01 * estOlive * 1.3, 0, 0.92);
        else if (grovePatch < 0.12 && estOrange > 0 && climate.moistureNorm >= 0.44) orange01 = clamp(med01 * estOrange * 1.1, 0, 0.85);
      }

      // Palm coast & desert oasis belt:
      //  1. Warm sandy ocean coasts & beaches
      //  2. Water margins inside hot deserts
      //  3. Satellite-detected vegetation/forest patches or OSM oasis polygons inside hot deserts (e.g. Skoura / Draa Valley)
      const isWarmShore =
        warmAny > 0.35 &&
        ((ecoOcean && wDist[i] < 64 && b === BIOME_SAND) || (bankArr[i] === BANK_SAND && wDist[i] < 54));
      const isDesertOasisWater =
        des01 > 0.35 && wDist[i] < OASIS_OUTER_MARGIN_MAX_M && altRatio < 0.78 && slopeDeg < 28;
      const isOsmDesertOasis =
        des01 > 0.35 && osmOasisArr[i] === 1 && altRatio < 0.78 && slopeDeg < 28;
      const isDesertOasisPatch =
        des01 > 0.35 &&
        hasDesertOasisContrast &&
        (b === BIOME_FOREST || b === BIOME_GRASS || isForest[i] === 1) &&
        altRatio < 0.78 &&
        slopeDeg < 28;
      const oasisRimWeight = isOsmDesertOasis || isDesertOasisPatch
        ? b === BIOME_FOREST || isForest[i] === 1 || isOsmDesertOasis
          ? clamp(0.84 + smoothstep(-28, 32, sd) * 0.16, 0.74, 1.0)
          : 0.74
        : 0;
      const palm01 = Math.max(
        oasisRimWeight,
        isDesertOasisWater ? computeOasisWeightFromWaterDist(wDist[i]) : 0,
        isWarmShore ? clamp(1 - wDist[i] / 64, 0.38, 0.96) : 0,
      );

      computeForestTypeWeights(
        {
          tempNorm: climate.tempNorm,
          moistureNorm: climate.moistureNorm,
          altRatio,
          waterDistM: wDist[i],
          noise: blendNoise,
          bankType: bankArr[i] as BankCode,
          mountainTerrain01: smoothMountainMask[i],
          slopeDeg,
          valley,
          mediterranean01: med01,
          oliveGrove01: olive01,
          orangeGrove01: orange01,
          palmCoast01: palm01,
          savanna01: sav01,
          hotDesert01: des01,
          rainforest01: trf01,
        },
        tmpW,
      );

      // Compute continuous open-ground surface ecology channels:
      // wetland/marsh, dry grassland, heath/shrubland, and mountain meadow.
      // Wetlands link flat floodplains, concave basins, and organic bog/hummock/pool variation
      // instead of isolated uniform noise blotches.
      const flatWet = 1.0 - smoothstep(3.5, 14.5, slopeDeg);
      const wetElev = 1.0 - smoothstep(0.46, 0.72, altRatio);
      const basinWet = 0.58 + 0.55 * smoothstep(-0.08, 0.44, valley);
      const hummockNoise = domainWarpedFbm(wx, wz, 0.011 / Math.max(0.35, scale), 36 * scale, seed + 7129, 3);
      const floodplainW = 1.0 - smoothstep(4, 88 * Math.max(0.55, scale), wDist[i]);
      const nearShoreWet = (1.0 - smoothstep(2, 26 * Math.max(0.6, scale), wDist[i])) * 0.52;
      const macroWet = smoothstep(0.54, 0.80, climate.moistureNorm) * basinWet;
      const patchMod = 0.68 + 0.62 * smoothstep(0.24, 0.78, hummockNoise);
      const wetVal = clamp(
        (Math.max(macroWet, floodplainW * 0.68 * (0.65 + 0.35 * basinWet)) * patchMod + nearShoreWet) * flatWet * wetElev,
        0,
        1,
      );
      const dryVal = clamp(
        Math.max(
          (1.0 - smoothstep(0.24, 0.46, climate.moistureNorm)) *
            smoothstep(0.28, 0.56, climate.tempNorm) *
            (1.0 - smoothstep(0.56, 0.84, altRatio)),
          med01 * (0.52 + 0.34 * (1.0 - subNoise)),
        ) *
          (1.0 - wetVal),
        0,
        1,
      );
      const heathVal = clamp(
        Math.max(
          smoothstep(0.26, 0.52, 1.0 - climate.moistureNorm) *
            smoothstep(0.22, 0.66, subNoise) *
            (1.0 - smoothstep(0.76, 0.96, altRatio)),
          med01 * (0.38 + 0.46 * subNoise),
        ) *
          (1.0 - wetVal),
        0,
        1,
      );
      const mtnMeadowVal = clamp(
        smoothstep(0.46, 0.68, altRatio) *
          (1.0 - smoothstep(0.92, 1.08, altRatio)) *
          (1.0 - smoothstep(24, 38, slopeDeg)),
        0,
        1,
      );
      surfWet[i] = wetVal;
      surfDry[i] = dryVal;
      surfHeath[i] = heathVal;
      surfMtnMeadow[i] = mtnMeadowVal;

      // Store normalized 9-channel weights (0..255) for exact tree-species mixing & preview parity
      const wOff = i * FOREST_WEIGHT_COUNT;
      for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) {
        typeWeights[wOff + k] = Math.round(clamp(tmpW[k], 0, 1) * 255);
      }

      // Ground-floor tint derived from the exact same weights as the trees
      computeBlendedForestGroundTint(tmpW, tmpTint);
      ecoRgba[i * 4] = clamp(Math.round(tmpTint[0] * 212), 0, 255);
      ecoRgba[i * 4 + 1] = clamp(Math.round(tmpTint[1] * 212), 0, 255);
      ecoRgba[i * 4 + 2] = clamp(Math.round(tmpTint[2] * 212), 0, 255);

      const edgeWidthM = computeVariableEdgeWidthM(wx, wz, scale, seed);
      const slopeEase = slopeDeg > 41 ? clamp((50 - slopeDeg) / 9, 0, 1) : 1;
      const profile = computeForestEdgeProfile(sd, edgeWidthM, meadowGroupNoise, scale);

      const suppressNorthernConifers =
        des01 >= 0.15 ||
        palm01 >= 0.15 ||
        med01 >= 0.25 ||
        sav01 >= 0.20 ||
        trf01 >= 0.20 ||
        olive01 >= 0.15 ||
        orange01 >= 0.15;

      if (isForest[i]) {
        const isKrummholz =
          !suppressNorthernConifers &&
          zones.subalpine > 0.35 &&
          zones.dwarfPinePatch > 0.24 &&
          zones.altRatio >= 0.88;
        forestTypes[i] = isKrummholz ? FOREST_TYPE_ALPINE : getDominantForestType(tmpW);
        const df = clamp(
          profile.densityFactor * slopeEase * (isKrummholz ? lerp(0.32, 0.72, zones.dwarfPinePatch) : zones.tallTreeDensityScale),
          0,
          1,
        );
        const hf = clamp(
          profile.heightFactor * lerp(0.75, 1.0, slopeEase) * (isKrummholz ? 0.55 : zones.spruceHeightScale),
          0.16,
          1.0,
        );
        const sf = clamp(Math.max(profile.shrubFactor, zones.subalpine * 0.85) * slopeEase, 0.12, 1.0);
        edgeFactor[i] = Math.round(df * 255);
        heightFactor[i] = Math.round(hf * 255);
        shrubFactor[i] = Math.round(sf * 255);
        // Alpha encodes forest/apron ground blending weight (1 inside core, soft fade near edge)
        ecoRgba[i * 4 + 3] = Math.round(clamp(smoothstep(-0.2, 0.85, sd / Math.max(12, edgeWidthM * 0.45)) * 0.88 + 0.12, 0, 1) * 255);
      } else if (
        !suppressNorthernConifers &&
        zones.dwarfPinePatch > 0.20 &&
        wDist[i] >= 6 * scale &&
        bankWArr[i] <= 95 &&
        slopeDeg < 46 &&
        (b === BIOME_GRASS || b === BIOME_SOIL || b === BIOME_ROCK || b === BIOME_FOREST)
      ) {
        // Subalpine krummholz dwarf mountain pine patches creeping across & just above the wavy treeline
        forestTypes[i] = FOREST_TYPE_ALPINE;
        const f = clamp(zones.dwarfPinePatch * 0.62 * clamp((46 - slopeDeg) / 14, 0, 1), 0.08, 0.62);
        edgeFactor[i] = Math.round(f * 255);
        heightFactor[i] = Math.round(clamp(0.24 + zones.dwarfPinePatch * 0.34, 0.22, 0.58) * 255);
        shrubFactor[i] = Math.round(clamp(0.55 + zones.subalpine * 0.35, 0.45, 0.92) * 255);
        // Sparse krummholz keeps grass ground underneath (only dense patches get subtle mossy floor)
        ecoRgba[i * 4 + 3] = Math.round(clamp(f * 0.25, 0, 0.35) * 255);
      } else if (zones.alpine > 0.25 && zones.dwarfPinePatch <= 0.20) {
        // Alpine & summit meadow: zero tall trees, lively shrub/moss/grass ground cover
        forestTypes[i] = FOREST_TYPE_NONE;
        edgeFactor[i] = 0;
        heightFactor[i] = 0;
        shrubFactor[i] = Math.round(clamp(0.58 + zones.subalpine * 0.22, 0.42, 0.86) * 255);
        ecoRgba[i * 4 + 3] = 0;
      } else if (
        !suppressNorthernConifers &&
        warmAny < 0.20 &&
        b === BIOME_ROCK &&
        wDist[i] >= 6 * scale &&
        bankWArr[i] <= 42 &&
        !(
          (bankArr[i] === BANK_ROCK || bankArr[i] === BANK_GRAVEL || bankArr[i] === BANK_SAND || bankArr[i] === BANK_SANDY_MUD) &&
          wDist[i] < 105
        ) &&
        elevArr[i] < localTl &&
        slopeDeg < 44
      ) {
        // Gentle sub-treeline rocky benches: sparse wind-swept pines/krummholz blending into meadow/forest
        const pocket = fbm2D(wx * (0.0038 / Math.max(0.35, scale)), wz * (0.0038 / Math.max(0.35, scale)), 3, seed + 7309);
        if (pocket > 0.36) {
          forestTypes[i] = altRatio > 0.78 ? FOREST_TYPE_ALPINE : (pocket > 0.58 ? FOREST_TYPE_BOREAL : FOREST_TYPE_PINE_HEATH);
          const f = clamp((pocket - 0.36) * 1.15 * clamp((44 - slopeDeg) / 18, 0, 1), 0.06, 0.58);
          edgeFactor[i] = Math.round(f * 255);
          heightFactor[i] = Math.round(clamp(0.28 + (pocket - 0.36) * 0.9, 0.22, 0.72) * 255);
          shrubFactor[i] = Math.round(clamp(0.32 + f * 0.5, 0.20, 0.75) * 255);
          ecoRgba[i * 4 + 3] = Math.round(clamp(f * 0.28, 0, 0.35) * 255);
        } else {
          ecoRgba[i * 4 + 3] = 0;
        }
      } else if ((b === BIOME_GRASS || b === BIOME_SOIL) && wDist[i] >= 6 * scale && bankWArr[i] <= 95 && elevArr[i] < localTl) {
        // Outer sapling/shrub apron + lone trees & small groups in the open meadow
        const df = clamp(profile.densityFactor * slopeEase * zones.tallTreeDensityScale, 0, 0.22);
        const hf = clamp(profile.heightFactor * zones.spruceHeightScale, 0.16, 0.80);
        const sf = clamp(Math.max(profile.shrubFactor, zones.subalpine * 0.78) * slopeEase, 0.18, 0.88);
        edgeFactor[i] = Math.round(df * 255);
        heightFactor[i] = Math.round(hf * 255);
        shrubFactor[i] = Math.round(sf * 255);
        // Riparian fringe hint right near calm moist banks, or open wetland/marsh in wet flat basins
        if (palm01 > 0.18 && altRatio < 0.84) {
          forestTypes[i] = FOREST_TYPE_PALM_COAST;
        } else if (des01 > 0.22 && altRatio < 0.86) {
          forestTypes[i] = FOREST_TYPE_HOT_DESERT;
        } else if (olive01 > 0.45 && slopeDeg <= 14) {
          forestTypes[i] = FOREST_TYPE_OLIVE_GROVE;
        } else if (orange01 > 0.45 && slopeDeg <= 14) {
          forestTypes[i] = FOREST_TYPE_ORANGE_GROVE;
        } else if (trf01 > 0.25 && altRatio < 0.78) {
          forestTypes[i] = FOREST_TYPE_RAINFOREST;
        } else if (sav01 > 0.25 && altRatio < 0.78) {
          forestTypes[i] = FOREST_TYPE_SAVANNA;
        } else if (med01 > 0.25 && wetVal < 0.45 && altRatio < 0.78) {
          forestTypes[i] = FOREST_TYPE_MEDITERRANEAN;
        } else if (wDist[i] <= 22 * scale && elevArr[i] < localTl * 0.72) {
          forestTypes[i] = FOREST_TYPE_RIPARIAN;
        } else if (surfWet[i] > 0.56 && slopeDeg <= 11 && altRatio < 0.62) {
          forestTypes[i] = FOREST_TYPE_WETLAND;
        } else if (df > 0.01) {
          forestTypes[i] = getDominantForestType(tmpW);
        } else {
          forestTypes[i] = FOREST_TYPE_NONE;
        }
        // Keep temperate open meadows fresh green grass; tint warm-belt open ground authentically
        const warmGroundAlpha = Math.max(
          med01 > 0.25 && wetVal < 0.35 ? med01 * 0.36 : 0,
          sav01 > 0.25 ? sav01 * 0.68 : 0,
          des01 > 0.25 ? des01 * 0.85 : 0,
          trf01 > 0.25 ? trf01 * 0.72 : 0,
          olive01 > 0.35 ? olive01 * 0.70 : 0,
          orange01 > 0.35 ? orange01 * 0.62 : 0,
          palm01 > 0.35 ? palm01 * 0.60 : 0,
        );
        ecoRgba[i * 4 + 3] = Math.round(clamp(warmGroundAlpha, 0, 0.88) * 255);
      } else {
        ecoRgba[i * 4 + 3] = 0;
      }
    }
  }

  // Smooth open-ground surface ecology channels so wetland/dry/heath/mountain transitions are seamless
  const sWet = smoothFloatGrid(surfWet, n, 2);
  const sDry = smoothFloatGrid(surfDry, n, 2);
  const sHeath = smoothFloatGrid(surfHeath, n, 2);
  const sMtn = smoothFloatGrid(surfMtnMeadow, n, 2);
  const surfaceRgba = new Uint8Array(total * 4);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    surfaceRgba[o] = Math.round(clamp(sWet[i], 0, 1) * 255);
    surfaceRgba[o + 1] = Math.round(clamp(sDry[i], 0, 1) * 255);
    surfaceRgba[o + 2] = Math.round(clamp(sHeath[i], 0, 1) * 255);
    surfaceRgba[o + 3] = Math.round(clamp(sMtn[i], 0, 1) * 255);
  }

  return {
    size: n,
    forestTypes,
    edgeFactor,
    heightFactor,
    shrubFactor,
    signedEdgeDistM,
    ecoRgba,
    typeWeights,
    warpedBiomeMask,
    surfaceRgba,
    ...(ecoOcean ? { oceanMask: ecoOcean } : {}),
    ...(ecoShallow ? { coastalShallowMask: ecoShallow } : {}),
  };
}

export interface SafeSpawnOptions {
  halfM: number;
  originX?: number;
  originZ?: number;
  stepM?: number;
  maxRadiusM?: number;
  minWaterDistM?: number;
  maxForestDensity?: number;
  maxSlopeDeg?: number;
  getHeight: (x: number, z: number) => number;
  isInWater: (x: number, z: number) => boolean;
  getWaterDistM: (x: number, z: number) => number;
  getForestDensity: (x: number, z: number) => number;
}

export interface SafeSpawnPoint {
  x: number;
  z: number;
  y: number;
  inClearing: boolean;
}

/**
 * Finds a deterministic safe player spawn point that is:
 * - dry (never in water and with buffer distance from shoreline)
 * - outside dense forest (prefers open meadow / sparse edge <= 0.15)
 * - on gentle walkable ground (slope <= maxSlopeDeg)
 */
export function findSafeSpawn(opts: SafeSpawnOptions): SafeSpawnPoint {
  const originX = opts.originX ?? 0;
  const originZ = opts.originZ ?? 0;
  const stepM = Math.max(8, opts.stepM ?? 16);
  const limit = Math.max(24, opts.halfM - 48);
  const maxRadiusM = Math.min(limit, opts.maxRadiusM ?? Math.max(400, opts.halfM * 0.85));
  const minWaterDistM = opts.minWaterDistM ?? 8;
  const maxForestDensity = opts.maxForestDensity ?? 0.28;
  const maxSlopeDeg = opts.maxSlopeDeg ?? 24;

  const slopeAt = (x: number, z: number): number => {
    const e = 3.0;
    const dhdx = (opts.getHeight(x + e, z) - opts.getHeight(x - e, z)) / (e * 2);
    const dhdz = (opts.getHeight(x, z + e) - opts.getHeight(x, z - e)) / (e * 2);
    return (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;
  };

  let bestSafe: { x: number; z: number; y: number; score: number } | null = null;
  let bestFallbackDry: { x: number; z: number; y: number; score: number } | null = null;

  const evalCandidate = (x: number, z: number) => {
    if (Math.abs(x) > limit || Math.abs(z) > limit) return;
    if (opts.isInWater(x, z)) return;
    const y = opts.getHeight(x, z);
    if (!Number.isFinite(y)) return;
    const wDist = opts.getWaterDistM(x, z);
    const fDens = opts.getForestDensity(x, z);
    const slope = slopeAt(x, z);
    const distFromOrigin = Math.hypot(x - originX, z - originZ);

    // Track best dry fallback in case map is entirely dense forest or steep
    const fallbackScore =
      fDens * 120 +
      Math.max(0, minWaterDistM - wDist) * 18 +
      slope * 2.2 +
      distFromOrigin * 0.015;
    if (!bestFallbackDry || fallbackScore < bestFallbackDry.score) {
      bestFallbackDry = { x, z, y, score: fallbackScore };
    }

    // Strict spawn filter: never in water, never near edge under water buffer, never in dense forest, not steep
    if (wDist < minWaterDistM) return;
    if (fDens > maxForestDensity) return;
    if (slope > maxSlopeDeg) return;

    // Prefer open meadows/clearings (fDens near 0), gentle slopes, close to center, scenic proximity to water
    const scenicWaterPenalty = wDist > 180 ? 6 : 0;
    const score =
      fDens * 140 +
      slope * 1.4 +
      distFromOrigin * 0.035 +
      scenicWaterPenalty;
    if (!bestSafe || score < bestSafe.score) {
      bestSafe = { x, z, y, score };
    }
  };

  // Check origin first, then expand square rings outward deterministically
  evalCandidate(originX, originZ);
  const maxRing = Math.ceil(maxRadiusM / stepM);
  for (let ring = 1; ring <= maxRing; ring++) {
    const r = ring * stepM;
    for (let k = -ring; k <= ring; k++) {
      evalCandidate(originX + k * stepM, originZ - r);
      evalCandidate(originX + k * stepM, originZ + r);
    }
    for (let k = -ring + 1; k <= ring - 1; k++) {
      evalCandidate(originX - r, originZ + k * stepM);
      evalCandidate(originX + r, originZ + k * stepM);
    }
    // Early exit once we find an open clearing (density <= 0.12 & gentle slope) near center
    if (bestSafe && (bestSafe as { score: number }).score < 22 && ring >= 6) {
      break;
    }
  }

  if (bestSafe) {
    const s = bestSafe as { x: number; z: number; y: number };
    return { x: s.x, z: s.z, y: s.y, inClearing: true };
  }
  if (bestFallbackDry) {
    const s = bestFallbackDry as { x: number; z: number; y: number };
    return { x: s.x, z: s.z, y: s.y, inClearing: false };
  }
  return { x: originX, z: originZ, y: opts.getHeight(originX, originZ), inClearing: false };
}

/* -------------------------------------------------------------------------- */
/* Authoritative biome-aware ground flora species table & climate/season gate */
/* -------------------------------------------------------------------------- */

export type SeasonId = 'spring' | 'summer' | 'autumn' | 'winter';

/** Meteorological season derived from day-of-year (1..366) and hemisphere latitude. */
export function getSeasonFromDayOfYear(dayOfYear: number, latDeg: number): SeasonId {
  const d = ((((Math.round(dayOfYear) - 1) % 365) + 365) % 365) + 1;
  // Northern hemisphere boundaries: Mar 1 (60), Jun 1 (152), Sep 1 (244), Dec 1 (335)
  let s: SeasonId;
  if (d >= 60 && d < 152) s = 'spring';
  else if (d >= 152 && d < 244) s = 'summer';
  else if (d >= 244 && d < 335) s = 'autumn';
  else s = 'winter';
  if (latDeg < 0) {
    if (s === 'spring') return 'autumn';
    if (s === 'summer') return 'winter';
    if (s === 'autumn') return 'spring';
    return 'summer';
  }
  return s;
}

export type GroundBiomeZone =
  | 'boreal'
  | 'pineHeath'
  | 'mixed'
  | 'broadleaf'
  | 'wetland'
  | 'wetMeadow'
  | 'dryGrassland'
  | 'mountainMeadow'
  | 'shrubland'
  | 'alpine'
  | 'subalpine'
  | 'riparian'
  | 'meadow'
  | 'sunnyGlade'
  | 'mountainConiferGlade'
  | 'mediterranean'
  | 'mediterraneanScrub'
  | 'oliveGrove'
  | 'orangeGrove'
  | 'palmCoast'
  | 'savanna'
  | 'hotDesert'
  | 'rainforest'
  | 'rock'
  | 'sand'
  | 'snow';

export type GroundFloraKey =
  | 'bush'
  | 'maquisBush'
  | 'rosemary'
  | 'goldenGrass'
  | 'thornBush'
  | 'termiteMound'
  | 'redOatGrass'
  | 'elephantGrass'
  | 'bleachedBranch'
  | 'graniteOutcrop'
  | 'dryLog'
  | 'desertShrub'
  | 'pomegranate'
  | 'fig'
  | 'oleander'
  | 'tamarisk'
  | 'saltbush'
  | 'camelThorn'
  | 'fallenFrond'
  | 'tropicalFern'
  | 'liana'
  | 'fern'
  | 'fernShade'
  | 'grass'
  | 'tallGrass'
  | 'broadGrass'
  | 'dryTuft'
  | 'wildflower'
  | 'wildflowerCool'
  | 'stone'
  | 'reed'
  | 'sedge'
  | 'sapling'
  | 'mushroom'
  | 'mushroomSingle'
  | 'mushroomBrown'
  | 'mushroomBrownSingle'
  | 'mushroomChanterelle'
  | 'mushroomChanterelleSingle'
  | 'mushroomShelf'
  | 'mushroomPale'
  | 'mushroomFlat'
  | 'mushroomHoney'
  | 'fallenLog'
  | 'stump'
  | 'deadBranch'
  | 'woodlandMoss'
  | 'leafLitter'
  | 'coniferLitter'
  | 'woodlandClover'
  | 'barkDebris'
  | 'juniper'
  | 'heather'
  | 'blueberry'
  | 'alpineMoss'
  | 'lichenBoulder'
  | 'snowBush'
  | 'frostedGrass'
  | 'frozenSeedHead'
  | 'hardyWhiteFlower'
  | 'snowStone'
  | 'snowJuniper';

export const COLD_ONLY_FLORA: ReadonlySet<GroundFloraKey> = new Set<GroundFloraKey>([
  'juniper',
  'heather',
  'blueberry',
  'alpineMoss',
  'lichenBoulder',
  'snowBush',
  'frostedGrass',
  'frozenSeedHead',
  'hardyWhiteFlower',
  'snowStone',
  'snowJuniper',
]);

export const WARM_LOWLAND_ZONES: ReadonlySet<GroundBiomeZone> = new Set<GroundBiomeZone>([
  'broadleaf',
  'meadow',
  'wetMeadow',
  'dryGrassland',
  'sunnyGlade',
  'mediterranean',
  'mediterraneanScrub',
  'oliveGrove',
  'orangeGrove',
  'palmCoast',
  'savanna',
  'hotDesert',
  'rainforest',
  'riparian',
  'sand',
]);

/** Warm-belt biomes where temperate/northern conifer & broadleaf saplings must never spawn. */
export const WARM_BELT_ZONES: ReadonlySet<GroundBiomeZone> = new Set<GroundBiomeZone>([
  'mediterranean',
  'mediterraneanScrub',
  'oliveGrove',
  'orangeGrove',
  'palmCoast',
  'savanna',
  'hotDesert',
  'rainforest',
]);

export const FLOWER_FLORA: ReadonlySet<GroundFloraKey> = new Set<GroundFloraKey>([
  'wildflower',
  'wildflowerCool',
  'hardyWhiteFlower',
]);

export const MUSHROOM_FLORA: ReadonlySet<GroundFloraKey> = new Set<GroundFloraKey>([
  'mushroom',
  'mushroomSingle',
  'mushroomBrown',
  'mushroomBrownSingle',
  'mushroomChanterelle',
  'mushroomChanterelleSingle',
  'mushroomShelf',
  'mushroomPale',
  'mushroomFlat',
  'mushroomHoney',
]);

/**
 * Single authoritative table of allowed ground flora species per biome zone.
 * Cold/snow/alpine plants never appear in warm lowland zones; warm plants,
 * flowers, and mushrooms never appear in snow.
 */
export const BIOME_FLORA_TABLE: Readonly<Record<GroundBiomeZone, readonly GroundFloraKey[]>> = {
  boreal: [
    'fern',
    'fernShade',
    'bush',
    'tallGrass',
    'broadGrass',
    'grass',
    'dryTuft',
    'stone',
    'sapling',
    'mushroom',
    'mushroomSingle',
    'mushroomBrown',
    'mushroomBrownSingle',
    'mushroomChanterelle',
    'mushroomChanterelleSingle',
    'mushroomShelf',
    'mushroomPale',
    'mushroomFlat',
    'mushroomHoney',
    'fallenLog',
    'stump',
    'deadBranch',
    'woodlandMoss',
    'coniferLitter',
    'woodlandClover',
    'barkDebris',
    'blueberry',
    'alpineMoss',
    'juniper',
    'lichenBoulder',
  ],
  pineHeath: [
    'dryTuft',
    'grass',
    'tallGrass',
    'bush',
    'fern',
    'stone',
    'sapling',
    'mushroom',
    'mushroomSingle',
    'mushroomBrown',
    'mushroomBrownSingle',
    'mushroomChanterelle',
    'mushroomChanterelleSingle',
    'mushroomShelf',
    'mushroomPale',
    'mushroomFlat',
    'mushroomHoney',
    'fallenLog',
    'stump',
    'deadBranch',
    'woodlandMoss',
    'coniferLitter',
    'barkDebris',
    'heather',
    'blueberry',
    'juniper',
  ],
  mixed: [
    'fern',
    'fernShade',
    'bush',
    'grass',
    'tallGrass',
    'broadGrass',
    'wildflower',
    'wildflowerCool',
    'stone',
    'sapling',
    'mushroom',
    'mushroomSingle',
    'mushroomBrown',
    'mushroomBrownSingle',
    'mushroomChanterelle',
    'mushroomChanterelleSingle',
    'mushroomShelf',
    'mushroomPale',
    'mushroomFlat',
    'mushroomHoney',
    'fallenLog',
    'stump',
    'deadBranch',
    'woodlandMoss',
    'leafLitter',
    'coniferLitter',
    'woodlandClover',
    'barkDebris',
  ],
  broadleaf: [
    'fern',
    'fernShade',
    'bush',
    'grass',
    'tallGrass',
    'broadGrass',
    'wildflower',
    'wildflowerCool',
    'stone',
    'sapling',
    'mushroom',
    'mushroomSingle',
    'mushroomBrown',
    'mushroomBrownSingle',
    'mushroomChanterelle',
    'mushroomChanterelleSingle',
    'mushroomShelf',
    'mushroomPale',
    'mushroomFlat',
    'mushroomHoney',
    'fallenLog',
    'stump',
    'deadBranch',
    'woodlandMoss',
    'leafLitter',
    'woodlandClover',
    'barkDebris',
  ],
  subalpine: [
    'juniper',
    'heather',
    'blueberry',
    'bush',
    'alpineMoss',
    'woodlandMoss',
    'lichenBoulder',
    'dryTuft',
    'grass',
    'stone',
    'deadBranch',
    'barkDebris',
    'stump',
    'fallenLog',
  ],
  alpine: [
    'lichenBoulder',
    'stone',
    'alpineMoss',
    'dryTuft',
    'grass',
    'wildflower',
    'wildflowerCool',
    'hardyWhiteFlower',
  ],
  wetland: [
    'reed',
    'sedge',
    'woodlandMoss',
    'alpineMoss',
    'broadGrass',
    'tallGrass',
    'grass',
    'bush',
    'deadBranch',
    'fallenLog',
    'stump',
    'stone',
    'mushroom',
    'mushroomSingle',
    'mushroomBrown',
    'mushroomBrownSingle',
    'mushroomShelf',
    'mushroomPale',
    'mushroomFlat',
    'mushroomHoney',
  ],
  wetMeadow: [
    'sedge',
    'tallGrass',
    'broadGrass',
    'grass',
    'wildflower',
    'wildflowerCool',
    'bush',
    'woodlandMoss',
    'stone',
  ],
  dryGrassland: ['dryTuft', 'grass', 'bush', 'stone', 'wildflower'],
  mountainMeadow: [
    'grass',
    'tallGrass',
    'dryTuft',
    'wildflower',
    'wildflowerCool',
    'heather',
    'blueberry',
    'juniper',
    'stone',
    'lichenBoulder',
  ],
  shrubland: [
    'heather',
    'juniper',
    'blueberry',
    'bush',
    'dryTuft',
    'grass',
    'stone',
    'sapling',
  ],
  riparian: ['reed', 'sedge', 'stone', 'tallGrass', 'broadGrass', 'grass', 'deadBranch', 'woodlandMoss'],
  meadow: ['grass', 'tallGrass', 'dryTuft', 'wildflower', 'wildflowerCool', 'bush', 'stone', 'sapling'],
  sunnyGlade: ['wildflower', 'wildflowerCool', 'grass', 'tallGrass', 'bush', 'stone'],
  mountainConiferGlade: ['grass', 'tallGrass', 'wildflower', 'bush', 'juniper', 'blueberry', 'sapling'],
  mediterranean: ['maquisBush', 'rosemary', 'dryTuft', 'grass', 'bush', 'stone', 'deadBranch', 'leafLitter', 'coniferLitter', 'barkDebris'],
  mediterraneanScrub: ['maquisBush', 'rosemary', 'dryTuft', 'grass', 'stone'],
  oliveGrove: ['dryTuft', 'rosemary', 'stone', 'grass'],
  orangeGrove: ['grass', 'broadGrass', 'wildflower', 'stone'],
  palmCoast: [
    'reed',
    'sedge',
    'pomegranate',
    'fig',
    'oleander',
    'tamarisk',
    'saltbush',
    'camelThorn',
    'fallenFrond',
    'goldenGrass',
    'tropicalFern',
    'desertShrub',
    'dryTuft',
    'grass',
    'stone',
  ],
  savanna: [
    'redOatGrass',
    'elephantGrass',
    'goldenGrass',
    'thornBush',
    'termiteMound',
    'dryLog',
    'bleachedBranch',
    'graniteOutcrop',
    'grass',
    'dryTuft',
    'stone',
  ],
  hotDesert: ['desertShrub', 'camelThorn', 'dryTuft', 'stone'],
  rainforest: ['tropicalFern', 'liana', 'fern', 'fernShade', 'bush', 'woodlandMoss', 'leafLitter', 'barkDebris', 'deadBranch', 'fallenLog', 'stump'],
  rock: ['stone', 'dryTuft', 'grass', 'lichenBoulder'],
  sand: ['stone', 'dryTuft'],
  snow: ['fallenLog', 'stump', 'deadBranch', 'snowStone', 'snowJuniper', 'snowBush', 'frozenSeedHead', 'frostedGrass'],
};

const BIOME_FLORA_SETS: Readonly<Record<GroundBiomeZone, ReadonlySet<GroundFloraKey>>> = {
  boreal: new Set(BIOME_FLORA_TABLE.boreal),
  pineHeath: new Set(BIOME_FLORA_TABLE.pineHeath),
  mixed: new Set(BIOME_FLORA_TABLE.mixed),
  broadleaf: new Set(BIOME_FLORA_TABLE.broadleaf),
  wetland: new Set(BIOME_FLORA_TABLE.wetland),
  wetMeadow: new Set(BIOME_FLORA_TABLE.wetMeadow),
  dryGrassland: new Set(BIOME_FLORA_TABLE.dryGrassland),
  mountainMeadow: new Set(BIOME_FLORA_TABLE.mountainMeadow),
  shrubland: new Set(BIOME_FLORA_TABLE.shrubland),
  subalpine: new Set(BIOME_FLORA_TABLE.subalpine),
  alpine: new Set(BIOME_FLORA_TABLE.alpine),
  riparian: new Set(BIOME_FLORA_TABLE.riparian),
  meadow: new Set(BIOME_FLORA_TABLE.meadow),
  sunnyGlade: new Set(BIOME_FLORA_TABLE.sunnyGlade),
  mountainConiferGlade: new Set(BIOME_FLORA_TABLE.mountainConiferGlade),
  mediterranean: new Set(BIOME_FLORA_TABLE.mediterranean),
  mediterraneanScrub: new Set(BIOME_FLORA_TABLE.mediterraneanScrub),
  oliveGrove: new Set(BIOME_FLORA_TABLE.oliveGrove),
  orangeGrove: new Set(BIOME_FLORA_TABLE.orangeGrove),
  palmCoast: new Set(BIOME_FLORA_TABLE.palmCoast),
  savanna: new Set(BIOME_FLORA_TABLE.savanna),
  hotDesert: new Set(BIOME_FLORA_TABLE.hotDesert),
  rainforest: new Set(BIOME_FLORA_TABLE.rainforest),
  rock: new Set(BIOME_FLORA_TABLE.rock),
  sand: new Set(BIOME_FLORA_TABLE.sand),
  snow: new Set(BIOME_FLORA_TABLE.snow),
};

export interface GroundZoneResolveInput {
  forestType?: ForestTypeCode;
  biomeCode?: number;
  bankCode?: number;
  bankWeight?: number;
  waterDistM?: number;
  density: number;
  moisture: number;
  altRatio: number;
  slopeDeg: number;
  snowCoverage: number;
  snowDeep: number;
  absLat?: number;
  tempNorm?: number;
  valley?: number;
  snowSwitch?: boolean;
}

export function resolveGroundBiomeZone(input: GroundZoneResolveInput): GroundBiomeZone {
  const isWetBank =
    (input.bankWeight ?? 0) > 0.28 && (input.bankCode === BANK_REEDS || input.bankCode === BANK_MUD) ||
    (input.waterDistM !== undefined &&
      input.waterDistM >= 0.8 &&
      input.waterDistM < 8.5 &&
      (input.bankCode === BANK_REEDS || input.bankCode === BANK_MUD || input.moisture > 0.58));

  const inSnow = input.snowSwitch ?? (input.snowDeep > 0.25 || input.snowCoverage > 0.45);
  if (inSnow && !isWetBank) return 'snow';
  if (input.forestType === FOREST_TYPE_SUNNY_GLADE && input.density <= 0.05) return 'sunnyGlade';
  if (input.forestType === FOREST_TYPE_MOUNTAIN_CONIFER && input.density <= 0.05) return 'mountainConiferGlade';
  if (isWetBank) return 'riparian';

  const isDryBank =
    (input.bankWeight ?? 0) > 0.35 &&
    (input.bankCode === BANK_GRAVEL || input.bankCode === BANK_SAND || input.bankCode === 4);
  const isSand = input.biomeCode === BIOME_SAND;
  const isRock = input.biomeCode === BIOME_ROCK || input.slopeDeg > 28;
  const isForestCore = input.density > 0.45;
  const valley = input.valley ?? 0;

  if (input.forestType === FOREST_TYPE_PALM_COAST && input.altRatio < 0.85) return 'palmCoast';
  if (input.forestType === FOREST_TYPE_HOT_DESERT && input.altRatio < 0.88) return 'hotDesert';
  if (!isSand && !isDryBank && input.altRatio >= 0.84 && !isForestCore && input.slopeDeg < 34) {
    return input.altRatio >= 1.0 ? 'alpine' : 'subalpine';
  }
  if (isSand && input.forestType !== FOREST_TYPE_HOT_DESERT) return 'sand';
  if (isRock || isDryBank) return 'rock';
  if (input.forestType === FOREST_TYPE_OLIVE_GROVE && input.altRatio < 0.78) return 'oliveGrove';
  if (input.forestType === FOREST_TYPE_ORANGE_GROVE && input.altRatio < 0.78) return 'orangeGrove';
  if (input.forestType === FOREST_TYPE_SAVANNA && input.altRatio < 0.78) return 'savanna';
  if (input.forestType === FOREST_TYPE_RAINFOREST && input.altRatio < 0.78) return 'rainforest';

  if (isForestCore) {
    const absLat = input.absLat ?? 46;
    const temp = input.tempNorm ?? clamp(1 - (absLat / 72) * 0.72 - input.altRatio * 0.48, 0, 1);
    if (input.forestType === FOREST_TYPE_WETLAND) return 'wetland';
    if (input.forestType === FOREST_TYPE_MEDITERRANEAN && input.altRatio < 0.78) return 'mediterranean';
    if (
      input.forestType === FOREST_TYPE_BOREAL ||
      input.forestType === FOREST_TYPE_MOUNTAIN_CONIFER ||
      (input.forestType === FOREST_TYPE_ALPINE && temp < 0.48)
    ) {
      return 'boreal';
    }
    if (input.forestType === FOREST_TYPE_PINE_HEATH) return 'pineHeath';
    if (input.forestType === FOREST_TYPE_MIXED) return 'mixed';
    if (input.forestType === FOREST_TYPE_BROADLEAF) return 'broadleaf';
    // Fallback from climate when forestType isn't provided
    if (input.moisture >= 0.74 && input.slopeDeg <= 10 && input.altRatio < 0.62) return 'wetland';
    if (temp < 0.34 || absLat >= 58 || input.altRatio >= 0.62) return 'boreal';
    if (input.moisture < 0.38) return 'pineHeath';
    if (temp < 0.56 || input.altRatio >= 0.40) return 'mixed';
    return 'broadleaf';
  }

  // Open & sparse landscapes: distinct wetlands, wet meadows, mountain meadows, shrublands, and dry grasslands
  if (input.forestType === FOREST_TYPE_MEDITERRANEAN && input.altRatio < 0.78) {
    return 'mediterraneanScrub';
  }
  if (
    input.forestType === FOREST_TYPE_WETLAND ||
    (input.altRatio < 0.64 &&
      input.slopeDeg <= 11 &&
      (input.moisture >= 0.72 || (valley >= 0.28 && input.moisture >= 0.64)))
  ) {
    return 'wetland';
  }
  if (
    input.altRatio < 0.72 &&
    input.slopeDeg <= 16 &&
    (input.moisture >= 0.62 ||
      (input.waterDistM !== undefined && input.waterDistM >= 8.5 && input.waterDistM < 26 && input.moisture >= 0.56))
  ) {
    return 'wetMeadow';
  }
  if (input.altRatio >= 0.52 && input.altRatio < 0.84 && input.slopeDeg < 26) {
    return 'mountainMeadow';
  }
  if (input.forestType === FOREST_TYPE_PINE_HEATH) {
    return 'shrubland';
  }
  if (input.moisture < 0.34 && input.altRatio < 0.52) {
    return 'dryGrassland';
  }
  if (input.moisture >= 0.30 && input.moisture < 0.44 && input.slopeDeg >= 10 && input.slopeDeg <= 26 && input.altRatio < 0.68) {
    return 'shrubland';
  }

  return 'meadow';
}

export interface FloraAllowContext {
  season?: SeasonId;
  moisture?: number;
  density?: number;
  altRatio?: number;
  absLat?: number;
  tempNorm?: number;
  snowCoverage?: number;
  snowDeep?: number;
  nearRottingWood?: boolean;
  isExcluded?: boolean;
}

/** Strict single-gate validator ensuring no plant spawns outside its biome, climate, season, snow, or moisture rules. */
export function isFloraAllowedInZone(
  kind: GroundFloraKey,
  zone: GroundBiomeZone,
  ctx: FloraAllowContext = {},
): boolean {
  if (ctx.isExcluded) return false;
  if (!BIOME_FLORA_SETS[zone].has(kind)) return false;

  const snowCov = ctx.snowCoverage ?? 0;
  const snowDeep = ctx.snowDeep ?? 0;
  const hasSnow = zone === 'snow' || snowDeep > 0.25 || snowCov > 0.08;
  const season = ctx.season ?? 'summer';
  const moisture = ctx.moisture ?? 0.5;
  const density = ctx.density ?? 0.0;
  const absLat = ctx.absLat ?? 46;
  const altRatio = ctx.altRatio ?? 0.25;
  const temp = ctx.tempNorm ?? clamp(1 - (absLat / 72) * 0.72 - altRatio * 0.48, 0, 1);

  // Zero flowers or mushrooms in snow
  if (hasSnow && (FLOWER_FLORA.has(kind) || MUSHROOM_FLORA.has(kind))) return false;
  // No warm plants, green moss mats, or buried forest litter/bark on snow
  if (
    hasSnow &&
    (kind === 'fern' ||
      kind === 'fernShade' ||
      kind === 'reed' ||
      kind === 'sedge' ||
      kind === 'leafLitter' ||
      kind === 'coniferLitter' ||
      kind === 'barkDebris' ||
      kind === 'woodlandMoss' ||
      kind === 'woodlandClover' ||
      kind === 'alpineMoss')
  ) {
    return false;
  }
  // Substantial snow covers bare green grasses and unsnowed shrubs (use frosted/snowy variants instead)
  if (
    (snowCov > 0.30 || snowDeep > 0.20) &&
    (kind === 'grass' ||
      kind === 'tallGrass' ||
      kind === 'broadGrass' ||
      kind === 'bush' ||
      kind === 'juniper' ||
      kind === 'heather' ||
      kind === 'blueberry')
  ) {
    return false;
  }
  // No tall-forest deadwood or leaf/needle litter above the treeline where no forest grows
  if (
    altRatio >= 0.96 &&
    (kind === 'fallenLog' ||
      kind === 'stump' ||
      kind === 'leafLitter' ||
      kind === 'coniferLitter' ||
      kind === 'barkDebris')
  ) {
    return false;
  }

  // Cold-only flora never in warm lowland biomes or warm low-latitude flats
  if (COLD_ONLY_FLORA.has(kind) && (WARM_LOWLAND_ZONES.has(zone) || (zone === 'rock' && temp > 0.72 && altRatio < 0.55))) {
    return false;
  }
  // Temperate/northern saplings must never spawn inside warm-belt, desert, oasis, or warm low-latitude zones
  if (
    kind === 'sapling' &&
    (WARM_BELT_ZONES.has(zone) ||
      (temp > 0.58 && altRatio < 0.78) ||
      (absLat < 38 && altRatio < 0.72))
  ) {
    return false;
  }
  // Sphagnum/alpine moss inside wetlands only in cooler bogs, not warm lowland marshes
  if (kind === 'alpineMoss' && zone === 'wetland' && temp > 0.62 && altRatio < 0.42) {
    return false;
  }

  // Winter suppression of flowers & ground mushrooms
  if (season === 'winter') {
    if (FLOWER_FLORA.has(kind)) return false;
    if (kind === 'mushroomShelf' && !ctx.nearRottingWood) return false;
    if (MUSHROOM_FLORA.has(kind) && kind !== 'mushroomShelf') return false;
  }

  // Mushrooms strictly favor damp shade and rotting wood
  if (MUSHROOM_FLORA.has(kind)) {
    if (moisture < 0.42) return false;
    if (density <= 0.35 && !ctx.nearRottingWood) return false;
    if (kind === 'mushroomShelf' && !ctx.nearRottingWood && density < 0.55) return false;
  }

  return true;
}

export function getAllowedFloraForZone(zone: GroundBiomeZone): readonly GroundFloraKey[] {
  return BIOME_FLORA_TABLE[zone];
}

