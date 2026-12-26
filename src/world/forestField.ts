/**
 * Pure forest density field & deterministic multi-band instance generator.
 * ZERO Three.js or DOM imports (unit-testable in Node).
 */

import { latLonToTileFloat, metersPerPixel, tileToLatLon, type TileCoord } from '../core/geo';
import { clamp, lerp, smoothstep } from '../core/math';
import {
  classifyOasisRing,
  pickOasisInnerFloraKey,
  pickOasisOuterFloraKey,
} from './oasisBiome';
import {
  classifySavannaGrass,
  pickSavannaPropKind,
} from './savannaBiome';
import { fbm2D, hash2D } from '../core/noise';
import { sampleDemBilinear } from '../data/elevation';
import { MASK_AGRICULTURAL, MASK_ARTIFICIAL } from '../data/naturalize';
import type { DemTile, OsmChunkData, RgbaImage } from '../data/types';
import {
  classifyForestType,
  computeEdgeDensityFactor,
  computeForestEdgeDistanceM,
  estimateTemperatureAndMoisture,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_MEDITERRANEAN,
  FOREST_TYPE_NONE,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_RAINFOREST,
  FOREST_TYPE_SAVANNA,
  FOREST_TYPE_SUNNY_GLADE,
  FOREST_WEIGHT_COUNT,
  isFloraAllowedInZone,
  resolveGroundBiomeZone,
  WARM_BELT_ZONES,
  type ForestTypeCode,
  type GroundBiomeZone,
  type SeasonId,
} from './biomeEcology';
import {
  isMediterraneanSpecies,
  medSpeciesBaseWidthRatio,
  medSpeciesHeightBounds,
  SPECIES_ALEPPO_PINE,
  SPECIES_CORK_OAK,
  SPECIES_CYPRESS,
  SPECIES_HOLM_OAK,
  SPECIES_UMBRELLA_PINE,
} from './mediterraneanData';
export {
  SPECIES_ALEPPO_PINE,
  SPECIES_CORK_OAK,
  SPECIES_CYPRESS,
  SPECIES_HOLM_OAK,
  SPECIES_UMBRELLA_PINE,
};
import {
  isWarmBiomeSpecies,
  SPECIES_ACACIA,
  SPECIES_BAOBAB,
  SPECIES_CANOPY_TREE,
  SPECIES_DATE_PALM,
  SPECIES_FAN_PALM,
  SPECIES_JUNGLE_PALM,
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
  warmSpeciesBaseWidthRatio,
  warmSpeciesHeightBounds,
} from './warmBiomeData';
export {
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
  SPECIES_DATE_PALM,
  SPECIES_FAN_PALM,
  SPECIES_ACACIA,
  SPECIES_BAOBAB,
  SPECIES_CANOPY_TREE,
  SPECIES_JUNGLE_PALM,
};
import {
  isRegionalSpecies,
  regionalSpeciesBaseWidthRatio,
  regionalSpeciesHeightBounds,
  regionalSpeciesTrunkRadius,
  SPECIES_DOUGLAS_FIR,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
  SPECIES_SITKA_SPRUCE,
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_WESTERN_REDCEDAR,
  type RegionalEcologyProfile,
} from './regionalEcology';
export {
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_DOUGLAS_FIR,
  SPECIES_SITKA_SPRUCE,
  SPECIES_WESTERN_REDCEDAR,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
};

export const FOREST_FIELD_SIZE = 128;

export const SPECIES_NONE = 0;
export const SPECIES_CONIFER = 1;
export const SPECIES_BROADLEAF = 2;
export const SPECIES_BIRCH = 3;
export const SPECIES_DWARF_PINE = 4;
export const SPECIES_PINE = 5;
export const SPECIES_WILLOW = 6;
export const SPECIES_AUTUMN_BROADLEAF = 7;
export const SPECIES_DEAD_TREE = 8;
export const SPECIES_MTN_SPRUCE_NARROW = 9;
export const SPECIES_MTN_SPRUCE_FULL = 10;
export const SPECIES_MTN_FIR = 11;
export const SPECIES_MTN_PINE = 12;
export const SPECIES_MTN_SAPLING = 13;
export const SPECIES_MTN_DEAD_CONIFER = 14;
export const SPECIES_BEECH = 15;
export const SPECIES_ASPEN = 16;
export const SPECIES_MAPLE = 17;
export const SPECIES_LARCH = 18;
export const SPECIES_ALDER = 19;
export const SPECIES_OLD_OAK = 20;

export type ForestSpeciesCode =
  | typeof SPECIES_NONE
  | typeof SPECIES_CONIFER
  | typeof SPECIES_BROADLEAF
  | typeof SPECIES_BIRCH
  | typeof SPECIES_DWARF_PINE
  | typeof SPECIES_PINE
  | typeof SPECIES_WILLOW
  | typeof SPECIES_AUTUMN_BROADLEAF
  | typeof SPECIES_DEAD_TREE
  | typeof SPECIES_MTN_SPRUCE_NARROW
  | typeof SPECIES_MTN_SPRUCE_FULL
  | typeof SPECIES_MTN_FIR
  | typeof SPECIES_MTN_PINE
  | typeof SPECIES_MTN_SAPLING
  | typeof SPECIES_MTN_DEAD_CONIFER
  | typeof SPECIES_BEECH
  | typeof SPECIES_ASPEN
  | typeof SPECIES_MAPLE
  | typeof SPECIES_LARCH
  | typeof SPECIES_ALDER
  | typeof SPECIES_OLD_OAK
  | typeof SPECIES_HOLM_OAK
  | typeof SPECIES_CORK_OAK
  | typeof SPECIES_ALEPPO_PINE
  | typeof SPECIES_UMBRELLA_PINE
  | typeof SPECIES_CYPRESS
  | typeof SPECIES_OLIVE_TREE
  | typeof SPECIES_ORANGE_TREE
  | typeof SPECIES_DATE_PALM
  | typeof SPECIES_FAN_PALM
  | typeof SPECIES_ACACIA
  | typeof SPECIES_BAOBAB
  | typeof SPECIES_CANOPY_TREE
  | typeof SPECIES_JUNGLE_PALM
  | typeof SPECIES_WESTERN_HEMLOCK
  | typeof SPECIES_DOUGLAS_FIR
  | typeof SPECIES_SITKA_SPRUCE
  | typeof SPECIES_WESTERN_REDCEDAR
  | typeof SPECIES_RED_ALDER
  | typeof SPECIES_SIBERIAN_SPRUCE;

export type TreeAgeStage = 'young' | 'mature' | 'old' | 'dead';

export const ALL_ACTIVE_TREE_SPECIES: readonly ForestSpeciesCode[] = [
  SPECIES_CONIFER,
  SPECIES_BROADLEAF,
  SPECIES_BIRCH,
  SPECIES_DWARF_PINE,
  SPECIES_PINE,
  SPECIES_WILLOW,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_DEAD_TREE,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_BEECH,
  SPECIES_ASPEN,
  SPECIES_MAPLE,
  SPECIES_LARCH,
  SPECIES_ALDER,
  SPECIES_OLD_OAK,
  SPECIES_HOLM_OAK,
  SPECIES_CORK_OAK,
  SPECIES_ALEPPO_PINE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_CYPRESS,
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
  SPECIES_DATE_PALM,
  SPECIES_FAN_PALM,
  SPECIES_ACACIA,
  SPECIES_BAOBAB,
  SPECIES_CANOPY_TREE,
  SPECIES_JUNGLE_PALM,
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_DOUGLAS_FIR,
  SPECIES_SITKA_SPRUCE,
  SPECIES_WESTERN_REDCEDAR,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
];

export type GroundFloraKind =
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

export interface ForestField {
  tile: TileCoord;
  size: number;
  /** 0..255 canopy density likelihood */
  density: Uint8Array;
  /** SPECIES_* code */
  species: Uint8Array;
  /** 0..255 encoded target tree height (4..35 m) */
  heightScale: Uint8Array;
  /** 0..255 undergrowth / shrub / edge density */
  shrubDensity: Uint8Array;
  /** Optional FOREST_TYPE_* classification per cell */
  forestType?: Uint8Array;
  /** Optional 0..255 edge-to-core tree height/age multiplier (young saplings at edge -> 1.0 mature core) */
  heightFactor?: Uint8Array;
  /** Optional 6-channel normalized forest-type weights per cell (0..255): [boreal, pineHeath, mixed, broadleaf, alpine, riparian] */
  typeWeights?: Uint8Array;
  /** Optional map-level regional ecological identity computed once from (lat, lon). */
  regionalIdentity?: RegionalEcologyProfile;
  /** Average forest coverage 0..1 */
  coverage: number;
}

export interface ForestFieldOptions {
  tile: TileCoord;
  satActive: RgbaImage;
  dem: DemTile;
  treeLineM: number;
  mask?: Uint8Array | null;
  osm?: OsmChunkData;
  excludeRoads?: boolean;
  excludeBuildings?: boolean;
}

export interface ForestSample {
  density: number; // 0..1
  species: ForestSpeciesCode;
  heightM: number;
  shrubDensity: number; // 0..1
  forestType?: ForestTypeCode;
  /** 0..1 edge-to-core height/age multiplier (1.0 when not provided) */
  heightFactor?: number;
  /** Optional 6-channel normalized forest-type weights [boreal, pineHeath, mixed, broadleaf, alpine, riparian] */
  typeWeights?: ArrayLike<number>;
  /** Approximate distance to water in meters (used to allow riparian willows/reeds closer to banks) */
  waterDistM?: number;
  /** Optional biome code (0=water, 1=forest, 2=grass, 3=rock, 4=soil, 5=sand) */
  biomeCode?: number;
  /** Optional bank code (0=none, 1=gravel, 2=sand, 3=mud, 4=rock, 5=reeds) */
  bankCode?: number;
  /** Optional 0..1 bank blend weight */
  bankWeight?: number;
  /** Optional 0..1 estimated moisture level */
  moisture?: number;
  /** Optional elev / treeLineM ratio */
  altRatio?: number;
  /** Optional local terrain slope in degrees */
  slopeDeg?: number;
  /** Optional 0..1 snow coverage (0 = snow-free, >0 = dusting/light/deep snow) */
  snowCoverage?: number;
  /** Optional 0..1 deep snow weight */
  snowDeep?: number;
  /** Optional meteorological season ('spring'|'summer'|'autumn'|'winter') */
  season?: SeasonId;
  /** Optional absolute latitude in degrees (0..90) */
  absLat?: number;
  /** Optional normalized temperature 0..1 (0 = coldest, 1 = warmest) */
  tempNorm?: number;
  /** Optional local valley concavity (-0.5 ridge .. +1.0 concave basin) */
  valley?: number;
  /** Optional hard exclusion flag (roads, buildings, paved footprints) */
  isExcluded?: boolean;
  /** Optional flag indicating proximity to rotting wood (logs/stumps) */
  nearRottingWood?: boolean;
}

export interface LogObstacleCircle {
  x: number;
  z: number;
  radius: number;
}

export interface LogFitOptions {
  cx: number;
  cz: number;
  yaw: number;
  lengthM: number;
  radiusM: number;
  heightAt: (wx: number, wz: number) => number | null;
  obstacles?: ReadonlyArray<LogObstacleCircle>;
  sampleCount?: number;
  maxGapM?: number;
  maxPitchDeg?: number;
  maxCrossSlopeDeg?: number;
  sinkFraction?: number;
}

export interface LogFitResult {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  yaw: number;
  /** Pitch angle around local X axis in radians (tilts local +Z end up/down to match terrain) */
  pitch: number;
  lengthM: number;
  radiusM: number;
  /** Worst underside clearance above terrain after sinking (guaranteed <= 0 for accepted fits) */
  maxHoverM: number;
}

/**
 * Pure terrain-fitting solver for fallen logs.
 * Samples ground elevation at both ends and evenly spaced points between,
 * fits a least-squares slope, lowers & sinks the log so zero points hover above
 * the terrain, and rejects gaps, steep slopes, missing samples, or trunk overlaps.
 */
export function fitFallenLogToTerrain(opts: LogFitOptions): LogFitResult | null {
  const sampleCount = Math.max(5, opts.sampleCount ?? 7);
  const maxGapM = opts.maxGapM ?? 0.18;
  const maxPitchDeg = opts.maxPitchDeg ?? 20;
  const maxCrossSlopeDeg = opts.maxCrossSlopeDeg ?? 24;
  const sinkFrac = opts.sinkFraction ?? 0.18;
  const lengthM = Math.max(0.8, opts.lengthM);
  const radiusM = Math.max(0.08, opts.radiusM);
  const halfL = lengthM * 0.5;

  // Direction along local +Z after Y rotation by yaw: (sin(yaw), cos(yaw))
  const dirX = Math.sin(opts.yaw);
  const dirZ = Math.cos(opts.yaw);
  // Perpendicular cross axis
  const perpX = dirZ;
  const perpZ = -dirX;

  // Reject trunk overlaps against capsule segment with generous bark/root margin
  if (opts.obstacles && opts.obstacles.length > 0) {
    const ax = opts.cx - dirX * halfL;
    const az = opts.cz - dirZ * halfL;
    const dx = dirX * lengthM;
    const dz = dirZ * lengthM;
    const lenSq = dx * dx + dz * dz;
    for (let i = 0; i < opts.obstacles.length; i++) {
      const ob = opts.obstacles[i];
      let t = lenSq > 1e-6 ? ((ob.x - ax) * dx + (ob.z - az) * dz) / lenSq : 0.5;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = ax + dx * t;
      const pz = az + dz * t;
      const minDist = ob.radius + radiusM + 0.35;
      const ddx = ob.x - px;
      const ddz = ob.z - pz;
      if (ddx * ddx + ddz * ddz < minDist * minDist) return null;
    }
  }

  // Sample heights along the full length [−halfL, +halfL]
  const ss: number[] = new Array(sampleCount);
  const hs: number[] = new Array(sampleCount);
  let sumS = 0;
  let sumH = 0;
  let sumSS = 0;
  let sumSH = 0;

  for (let i = 0; i < sampleCount; i++) {
    const u = i / (sampleCount - 1);
    const s = (u - 0.5) * lengthM;
    const wx = opts.cx + dirX * s;
    const wz = opts.cz + dirZ * s;
    const h = opts.heightAt(wx, wz);
    if (h === null || !Number.isFinite(h)) return null;
    ss[i] = s;
    hs[i] = h;
    sumS += s;
    sumH += h;
    sumSS += s * s;
    sumSH += s * h;
  }

  // Least-squares line h(s) = hMid + slope * s
  const meanS = sumS / sampleCount;
  const meanH = sumH / sampleCount;
  const denom = sumSS - sampleCount * meanS * meanS;
  const slope = denom > 1e-6 ? (sumSH - sampleCount * meanS * meanH) / denom : 0;
  const hMid = meanH - slope * meanS;

  const pitchDeg = (Math.abs(Math.atan(slope)) * 180) / Math.PI;
  if (pitchDeg > maxPitchDeg) return null;

  // Reject steep sideways cross-slopes at center & ends so logs don't balance on knife-edges
  const crossProbe = Math.max(0.6, radiusM * 2.2);
  const maxCrossTan = Math.tan((maxCrossSlopeDeg * Math.PI) / 180);
  for (const sProbe of [-halfL * 0.7, 0, halfL * 0.7]) {
    const bx = opts.cx + dirX * sProbe;
    const bz = opts.cz + dirZ * sProbe;
    const hL = opts.heightAt(bx - perpX * crossProbe, bz - perpZ * crossProbe);
    const hR = opts.heightAt(bx + perpX * crossProbe, bz + perpZ * crossProbe);
    if (hL !== null && hR !== null && Math.abs(hR - hL) / (crossProbe * 2) > maxCrossTan) {
      return null;
    }
  }

  // Check pre-sink gap between the fitted cylinder underside and actual terrain across all points
  let preSinkMaxGap = -Infinity;
  let maxDeviation = 0;
  for (let i = 0; i < sampleCount; i++) {
    const lineH = hMid + slope * ss[i];
    const diff = lineH - hs[i]; // > 0 means terrain dips below line (hover risk!)
    if (diff > preSinkMaxGap) preSinkMaxGap = diff;
    const absDev = Math.abs(diff);
    if (absDev > maxDeviation) maxDeviation = absDev;
  }
  if (preSinkMaxGap > maxGapM || maxDeviation > maxGapM * 1.8) return null;

  // Lower center so the worst underside point touches ground, then sink slightly into litter/soil
  const sinkM = Math.max(0.03, radiusM * sinkFrac);
  const cy = hMid + radiusM - Math.max(0, preSinkMaxGap) - sinkM;
  // Note: Three.js Euler('YXZ') rotates local +Z by yaw around Y and pitch around X:
  //   y' = -sin(pitch) * z  =>  pitch = -atan(slope) raises +Z when slope > 0
  const pitch = -Math.atan(slope);

  // Verify underside clearance at every sampled point using the exact rotated centerline
  const ax = opts.cx - dirX * halfL;
  const az = opts.cz - dirZ * halfL;
  const bx = opts.cx + dirX * halfL;
  const bz = opts.cz + dirZ * halfL;
  const ay = cy - slope * halfL;
  const by = cy + slope * halfL;

  let maxHoverM = -Infinity;
  for (let i = 0; i < sampleCount; i++) {
    const t = i / (sampleCount - 1);
    const centerY = ay + (by - ay) * t;
    const bottomY = centerY - radiusM;
    const hover = bottomY - hs[i];
    if (hover > maxHoverM) maxHoverM = hover;
  }

  return {
    ax,
    ay,
    az,
    bx,
    by,
    bz,
    cx: opts.cx,
    cy,
    cz: opts.cz,
    yaw: opts.yaw,
    pitch,
    lengthM,
    radiusM,
    maxHoverM,
  };
}

export interface ForestInstance {
  wx: number;
  wz: number;
  species: ForestSpeciesCode;
  heightM: number;
  widthM: number;
  trunkRadiusM: number;
  yaw: number;
  isUndergrowth: boolean;
  groundKind?: GroundFloraKind;
  biomeZone?: GroundBiomeZone;
  tilt?: number;
  shade?: number;
  moisture?: number;
  altRatio?: number;
  snowCov?: number;
}

export function decodeTreeHeightM(code: number, species: ForestSpeciesCode): number {
  const t = clamp(code / 255, 0, 1);
  if (isMediterraneanSpecies(species)) {
    const b = medSpeciesHeightBounds(species);
    return lerp(b.min, b.max, t);
  }
  if (isWarmBiomeSpecies(species)) {
    const b = warmSpeciesHeightBounds(species);
    return lerp(b.min, b.max, t);
  }
  if (isRegionalSpecies(species)) {
    const b = regionalSpeciesHeightBounds(species);
    return lerp(b.min, b.max, t);
  }
  if (species === SPECIES_DWARF_PINE) {
    return lerp(2.8, 7.5, t);
  }
  if (species === SPECIES_BIRCH) {
    return lerp(8.0, 23.0, t);
  }
  if (species === SPECIES_WILLOW) {
    return lerp(7.5, 18.0, t);
  }
  if (species === SPECIES_ALDER) {
    return lerp(8.0, 20.0, t);
  }
  if (species === SPECIES_ASPEN) {
    return lerp(11.0, 28.0, t);
  }
  if (species === SPECIES_MAPLE) {
    return lerp(10.0, 25.0, t);
  }
  if (species === SPECIES_BEECH) {
    return lerp(13.0, 34.0, t);
  }
  if (species === SPECIES_OLD_OAK) {
    return lerp(14.0, 28.0, t);
  }
  if (species === SPECIES_LARCH) {
    return lerp(11.0, 32.0, t);
  }
  if (species === SPECIES_PINE) {
    return lerp(11.0, 31.0, t);
  }
  if (species === SPECIES_DEAD_TREE) {
    return lerp(7.0, 22.0, t);
  }
  if (species === SPECIES_MTN_SAPLING) {
    return lerp(3.4, 8.2, t);
  }
  if (species === SPECIES_MTN_DEAD_CONIFER) {
    return lerp(11.0, 26.0, t);
  }
  if (species === SPECIES_MTN_SPRUCE_NARROW) {
    return lerp(15.0, 38.0, t);
  }
  if (species === SPECIES_MTN_SPRUCE_FULL) {
    return lerp(13.0, 34.0, t);
  }
  if (species === SPECIES_MTN_FIR) {
    return lerp(14.0, 36.0, t);
  }
  if (species === SPECIES_MTN_PINE) {
    return lerp(12.0, 32.0, t);
  }
  if (species === SPECIES_BROADLEAF || species === SPECIES_AUTUMN_BROADLEAF) {
    return lerp(10.0, 30.0, t);
  }
  return lerp(9.0, 35.0, t);
}

/** Canonical height-to-width ratio per tree species (distinct silhouettes). */
export function getSpeciesBaseWidthRatio(sp: ForestSpeciesCode): number {
  if (isMediterraneanSpecies(sp)) return medSpeciesBaseWidthRatio(sp);
  if (isWarmBiomeSpecies(sp)) return warmSpeciesBaseWidthRatio(sp);
  if (isRegionalSpecies(sp)) return regionalSpeciesBaseWidthRatio(sp);
  switch (sp) {
    case SPECIES_CONIFER:
      return 0.48;
    case SPECIES_MTN_SPRUCE_NARROW:
      return 0.37;
    case SPECIES_MTN_SPRUCE_FULL:
      return 0.52;
    case SPECIES_MTN_FIR:
      return 0.45;
    case SPECIES_MTN_PINE:
      return 0.49;
    case SPECIES_MTN_SAPLING:
      return 0.48;
    case SPECIES_MTN_DEAD_CONIFER:
      return 0.40;
    case SPECIES_LARCH:
      return 0.50;
    case SPECIES_PINE:
      return 0.54;
    case SPECIES_DWARF_PINE:
      return 1.10;
    case SPECIES_ASPEN:
      return 0.42;
    case SPECIES_ALDER:
      return 0.56;
    case SPECIES_BIRCH:
      return 0.62;
    case SPECIES_MAPLE:
      return 0.72;
    case SPECIES_BEECH:
      return 0.76;
    case SPECIES_WILLOW:
      return 0.94;
    case SPECIES_OLD_OAK:
      return 1.18;
    case SPECIES_DEAD_TREE:
      return 0.54;
    case SPECIES_BROADLEAF:
    case SPECIES_AUTUMN_BROADLEAF:
    default:
      return 0.80;
  }
}

/**
 * Classifies a tree's growth stage from its height relative to the species' mature range.
 * Keeps proportions believable per species (e.g. young spruce stays narrow; old oak spreads wide).
 */
export function classifyTreeAgeStage(species: ForestSpeciesCode, heightM: number): TreeAgeStage {
  if (species === SPECIES_DEAD_TREE || species === SPECIES_MTN_DEAD_CONIFER) return 'dead';
  if (species === SPECIES_OLD_OAK) return 'old';
  if (species === SPECIES_MTN_SAPLING) return 'young';
  const minH = decodeTreeHeightM(0, species);
  const maxH = decodeTreeHeightM(255, species);
  const rel = clamp((heightM - minH) / Math.max(2, maxH - minH), 0, 1);
  if (rel < 0.26) return 'young';
  if (rel > 0.78) return 'old';
  return 'mature';
}

/**
 * Species-locked width multiplier by age stage:
 * - young trees are subtly slenderer & more delicate
 * - old trees broaden gently (more on broadleaves than columnar conifers/aspens)
 */
export function ageWidthMultiplierForSpecies(
  species: ForestSpeciesCode,
  stage: TreeAgeStage,
  jitter01: number,
): number {
  const j = 0.90 + clamp(jitter01, 0, 1) * 0.20;
  if (stage === 'dead') return (0.86 + clamp(jitter01, 0, 1) * 0.22);
  if (stage === 'young') {
    if (
      species === SPECIES_CONIFER ||
      species === SPECIES_MTN_SPRUCE_NARROW ||
      species === SPECIES_ASPEN ||
      species === SPECIES_WESTERN_HEMLOCK ||
      species === SPECIES_SIBERIAN_SPRUCE
    ) {
      return 0.82 * j;
    }
    return 0.88 * j;
  }
  if (stage === 'old') {
    if (species === SPECIES_OLD_OAK) return 1.04 * j;
    if (
      species === SPECIES_BROADLEAF ||
      species === SPECIES_BEECH ||
      species === SPECIES_MAPLE ||
      species === SPECIES_AUTUMN_BROADLEAF ||
      species === SPECIES_WILLOW ||
      species === SPECIES_RED_ALDER
    ) {
      return 1.12 * j;
    }
    if (species === SPECIES_PINE || species === SPECIES_MTN_PINE || species === SPECIES_LARCH) {
      return 1.09 * j;
    }
    // Conifers & aspens stay recognizably vertical even in old age
    return 1.04 * j;
  }
  return j;
}

interface Pt2 {
  x: number;
  y: number;
}

function rasterizePolygon(
  grid: Uint8Array,
  size: number,
  outer: ReadonlyArray<Pt2>,
  inners: ReadonlyArray<ReadonlyArray<Pt2>> | undefined,
  value: number,
): void {
  if (outer.length < 3) return;
  let minY = size;
  let maxY = -1;
  for (let i = 0; i < outer.length; i++) {
    if (outer[i].y < minY) minY = outer[i].y;
    if (outer[i].y > maxY) maxY = outer[i].y;
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(size - 1, Math.ceil(maxY));
  const rings: ReadonlyArray<Pt2>[] = inners && inners.length > 0 ? [outer, ...inners] : [outer];

  for (let py = y0; py <= y1; py++) {
    const sy = py + 0.5;
    const xs: number[] = [];
    for (let r = 0; r < rings.length; r++) {
      const poly = rings[r];
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) {
          xs.push(a.x + ((sy - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const row = py * size;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xEnd = Math.min(size - 1, Math.floor(xs[k + 1] - 0.5));
      for (let px = xStart; px <= xEnd; px++) {
        grid[row + px] = value;
      }
    }
  }
}

function rasterizeThickLine(
  grid: Uint8Array,
  size: number,
  pts: ReadonlyArray<Pt2>,
  radiusCells: number,
  value: number,
): void {
  if (pts.length < 2) return;
  const r2 = radiusCells * radiusCells;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i].x;
    const ay = pts[i].y;
    const bx = pts[i + 1].x;
    const by = pts[i + 1].y;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx) - radiusCells));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + radiusCells));
    const minY = Math.max(0, Math.floor(Math.min(ay, by) - radiusCells));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(ay, by) + radiusCells));
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    for (let py = minY; py <= maxY; py++) {
      const row = py * size;
      for (let px = minX; px <= maxX; px++) {
        let t = lenSq > 1e-6 ? ((px + 0.5 - ax) * dx + (py + 0.5 - ay) * dy) / lenSq : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const cx = ax + dx * t;
        const cy = ay + dy * t;
        const ddx = px + 0.5 - cx;
        const ddy = py + 0.5 - cy;
        if (ddx * ddx + ddy * ddy <= r2) {
          grid[row + px] = value;
        }
      }
    }
  }
}

function projectToGrid(
  pts: ReadonlyArray<{ lat: number; lon: number }>,
  tile: TileCoord,
  size: number,
): Pt2[] {
  const out = new Array<Pt2>(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const tf = latLonToTileFloat(pts[i].lat, pts[i].lon, tile.z);
    out[i] = {
      x: (tf.x - tile.x) * size,
      y: (tf.y - tile.y) * size,
    };
  }
  return out;
}

/**
 * Computes a 128x128 per-chunk forest canopy density, species, height, and shrub field.
 */
export function computeForestField(opts: ForestFieldOptions): ForestField {
  const size = FOREST_FIELD_SIZE;
  const total = size * size;
  const { tile, satActive, dem, treeLineM, mask, osm } = opts;
  const excludeRoads = opts.excludeRoads ?? false;
  const excludeBuildings = opts.excludeBuildings ?? false;

  const density = new Uint8Array(total);
  const species = new Uint8Array(total);
  const heightScale = new Uint8Array(total);
  const shrubDensity = new Uint8Array(total);
  const forestType = new Uint8Array(total);

  // 1. Pre-rasterize OSM woodland, water, and active road/building exclusions
  const osmWood = new Uint8Array(total); // 1 = forest/wood, 2 = scrub
  const osmExcl = new Uint8Array(total); // 1 = water / road / building
  const centerLat = tileToLatLon(tile.x + 0.5, tile.y + 0.5, tile.z).lat;
  const tileSizeM = metersPerPixel(centerLat, tile.z) * 256;
  const cellM = tileSizeM / size;

  if (osm) {
    if (osm.woodland) {
      for (const w of osm.woodland) {
        const val = w.kind === 'scrub' ? 2 : 1;
        const outer = projectToGrid(w.polygon, tile, size);
        const inners = w.innerPolygons?.map((r) => projectToGrid(r, tile, size));
        rasterizePolygon(osmWood, size, outer, inners, val);
      }
    }
    for (const water of osm.water) {
      const pts = projectToGrid(water.points, tile, size);
      if (water.isArea && pts.length >= 4) {
        rasterizePolygon(osmExcl, size, pts, undefined, 1);
      } else {
        const radCells = Math.max(0.55, (water.kind === 'river' ? 14 : 6) / cellM);
        rasterizeThickLine(osmExcl, size, pts, radCells, 1);
      }
    }
    if (excludeRoads) {
      for (const road of osm.roads) {
        if (road.kind === 'track' || road.kind === 'path' || road.kind === 'footway') continue;
        const pts = projectToGrid(road.points, tile, size);
        const radCells = Math.max(0.45, 7 / cellM);
        rasterizeThickLine(osmExcl, size, pts, radCells, 1);
      }
    }
    if (excludeBuildings) {
      for (const bld of osm.buildings) {
        const pts = projectToGrid(bld.polygon, tile, size);
        rasterizePolygon(osmExcl, size, pts, undefined, 1);
      }
    }
  }

  // 2. Sample elevation & compute local slope, north-facing aspect, and valley concavity
  const elevGrid = new Float32Array(total);
  for (let cy = 0; cy < size; cy++) {
    const v = (cy + 0.5) / size;
    for (let cx = 0; cx < size; cx++) {
      const u = (cx + 0.5) / size;
      elevGrid[cy * size + cx] = sampleDemBilinear(dem, u, v);
    }
  }

  const rawDensity = new Float32Array(total);
  const rewildedCell = new Uint8Array(total);
  const mw = satActive.width;
  const mh = satActive.height;
  const satData = satActive.data;
  const hasMask = Boolean(mask && mask.length === mw * mh);

  for (let cy = 0; cy < size; cy++) {
    const y0 = Math.floor((cy * mh) / size);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * mh) / size));
    const pyN = Math.max(0, cy - 1);
    const pyS = Math.min(size - 1, cy + 1);
    const dyM = Math.max(1, (pyS - pyN) * cellM);
    const ny2 = Math.max(0, cy - 2);
    const sy2 = Math.min(size - 1, cy + 2);

    for (let cx = 0; cx < size; cx++) {
      const idx = cy * size + cx;
      const elev = elevGrid[idx];
      if (elev >= treeLineM || osmExcl[idx]) continue;

      const pxW = Math.max(0, cx - 1);
      const pxE = Math.min(size - 1, cx + 1);
      const dxM = Math.max(1, (pxE - pxW) * cellM);
      const dhdx = (elevGrid[cy * size + pxE] - elevGrid[cy * size + pxW]) / dxM;
      // Note: Web Mercator y increases southward, so south - north gives +dhdz toward south
      const dhdz = (elevGrid[pyS * size + cx] - elevGrid[pyN * size + cx]) / dyM;
      const gradMag = Math.hypot(dhdx, dhdz);
      const slopeDeg = (Math.atan(gradMag) * 180) / Math.PI;
      if (slopeDeg >= 34) continue;

      // North-facing shaded slope: elevation rises to the south (dhdz > 0)
      const northFacing = gradMag > 0.08 ? clamp(dhdz / Math.max(0.08, gradMag), -1, 1) : 0;

      // Local concavity / valley boost vs surrounding 2-cell ring
      const wx2 = Math.max(0, cx - 2);
      const ex2 = Math.min(size - 1, cx + 2);
      const ringElev =
        (elevGrid[ny2 * size + cx] + elevGrid[sy2 * size + cx] + elevGrid[cy * size + wx2] + elevGrid[cy * size + ex2]) * 0.25;
      const valley = clamp((ringElev - elev) / 18, -0.5, 1.0);

      // Average satellite block & micro-texture inside cell
      const x0 = Math.floor((cx * mw) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * mw) / size));
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let lumSum = 0;
      let lumSqSum = 0;
      let cnt = 0;
      let rewildVotes = 0;
      let waterVotes = 0;
      let snowVotes = 0;

      for (let sy = y0; sy < y1; sy++) {
        const sRow = sy * mw;
        for (let sx = x0; sx < x1; sx++) {
          const sIdx = sRow + sx;
          const o = sIdx * 4;
          const r = satData[o];
          const g = satData[o + 1];
          const b = satData[o + 2];
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

          rSum += r;
          gSum += g;
          bSum += b;
          lumSum += lum;
          lumSqSum += lum * lum;
          cnt++;

          if (b > g + 5 && b > r + 12 && lum < 145) waterVotes++;
          if (lum > 180 && b >= r - 3 && sat < 0.19) snowVotes++;

          if (hasMask && mask) {
            const cls = mask[sIdx];
            if (cls === MASK_AGRICULTURAL || (cls === MASK_ARTIFICIAL && !excludeRoads && !excludeBuildings)) {
              rewildVotes++;
            } else if (cls === MASK_ARTIFICIAL) {
              waterVotes++; // blocked active urban footprint
            }
          }
        }
      }

      if (cnt === 0) continue;
      if (waterVotes / cnt > 0.4 || snowVotes / cnt > 0.45) continue;

      const inv = 1 / cnt;
      const r = rSum * inv;
      const g = gSum * inv;
      const b = bSum * inv;
      const lum = lumSum * inv;
      const texStd = Math.sqrt(Math.max(0, lumSqSum * inv - lum * lum));
      const exg = 2 * g - r - b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const isRewilded = rewildVotes * inv > 0.45;
      if (isRewilded) rewildedCell[idx] = 1;

      // Global deterministic tile-continuous noise for natural clearings & stand patchiness
      const gnx = tile.x + (cx + 0.5) / size;
      const gny = tile.y + (cy + 0.5) / size;
      const standNoise = fbm2D(gnx * 9.5, gny * 9.5, 3, 4103);
      const clearingNoise = fbm2D(gnx * 16.0, gny * 16.0, 3, 4211);

      // Satellite forest likelihood
      let satCanopy = 0;
      const isGreenish = g >= r * 0.93 && g >= b * 1.03 && sat > 0.07;
      if (isGreenish && exg > 4) {
        const darknessScore = clamp((108 - lum) / 62, 0, 1);
        const greenScore = clamp((exg - 6) / 38, 0, 1);
        const texScore = clamp((texStd - 2.5) / 11, 0, 1);
        satCanopy = clamp(0.18 + darknessScore * 0.48 + greenScore * 0.24 + texScore * 0.16, 0, 1);
        // Lighter smooth green fields look more like meadow than closed forest
        if (lum > 106 && texStd < 6.5) satCanopy *= 0.35;
      }

      let d = satCanopy;
      let shrub = isGreenish ? clamp(0.22 + (1 - satCanopy) * 0.35, 0.1, 0.65) : 0.06;

      // OSM woodland overlay
      if (osmWood[idx] === 1) {
        d = Math.max(d, 0.72 + standNoise * 0.24);
      } else if (osmWood[idx] === 2) {
        d = Math.max(d * 0.6, 0.18 + standNoise * 0.22);
        shrub = Math.max(shrub, 0.68);
      }

      // Rewilded fields/towns start as scrubby meadow rather than solid forest
      if (isRewilded && osmWood[idx] !== 1) {
        d = clamp(0.08 + standNoise * 0.18, 0.04, 0.28);
        shrub = clamp(0.38 + clearingNoise * 0.42, 0.28, 0.85);
      }

      // Natural clearings inside dense stands (organic glades)
      if (d > 0.45 && clearingNoise < 0.22 && osmWood[idx] !== 1) {
        const gladeFade = clearingNoise / 0.22;
        d *= 0.15 + gladeFade * 0.65;
        shrub = Math.max(shrub, 0.58 * (1 - gladeFade));
      }

      // Aspect & valley modifiers
      if (d > 0.06) {
        d += northFacing * 0.10 + valley * 0.12;
      }

      // Slope thinning above 25 deg down to 0 at 34 deg
      if (slopeDeg > 25) {
        const slopeFade = clamp(1 - (slopeDeg - 25) / 9, 0, 1);
        d *= slopeFade;
        shrub *= clamp(1 - (slopeDeg - 26) / 8, 0, 1);
      }

      // Subalpine krummholz & treeline tapering
      const altRatio = elev / Math.max(1, treeLineM);
      if (altRatio > 0.82) {
        const treeFade = clamp(1 - (altRatio - 0.82) / 0.18, 0, 1);
        d *= 0.25 + treeFade * 0.75;
        shrub = Math.max(shrub, (1 - treeFade) * 0.55) * clamp(1 - (altRatio - 0.94) / 0.06, 0, 1);
      }

      rawDensity[idx] = clamp(d, 0, 1);
      shrubDensity[idx] = Math.round(clamp(shrub, 0, 1) * 255);

      // Species selection by climate (latitude + altitude + aspect + moisture) & coherent stand noise
      const altRatioClamped = clamp(altRatio, 0, 1.2);
      const climate = estimateTemperatureAndMoisture({
        absLat: Math.abs(centerLat),
        altRatio: altRatioClamped,
        northFacing,
        valley,
        slopeDeg,
        noise: standNoise,
      });
      const fType = rawDensity[idx] > 0.05
        ? classifyForestType({
            tempNorm: climate.tempNorm,
            moistureNorm: climate.moistureNorm,
            altRatio: altRatioClamped,
            noise: standNoise,
          })
        : FOREST_TYPE_NONE;
      forestType[idx] = fType;

      let sp: ForestSpeciesCode = SPECIES_NONE;
      if (rawDensity[idx] > 0.05 || shrub > 0.25) {
        if (altRatio >= 0.84) {
          sp = standNoise > 0.74 && altRatio < 0.92 ? SPECIES_CONIFER : SPECIES_DWARF_PINE;
        } else if (altRatio >= 0.54) {
          sp = standNoise > 0.84 && lum > 76 ? SPECIES_BIRCH : SPECIES_CONIFER;
        } else if (altRatio >= 0.30) {
          // Mid-altitude mixed forest
          if (northFacing > 0.28 || lum < 64 || standNoise < 0.42) sp = SPECIES_CONIFER;
          else if (standNoise > 0.72 || lum > 88) sp = SPECIES_BIRCH;
          else sp = SPECIES_BROADLEAF;
        } else {
          // Lowland broadleaf + birch groves + dark north-slope spruce pockets
          if ((northFacing > 0.35 && standNoise < 0.32) || lum < 52) sp = SPECIES_CONIFER;
          else if (standNoise > 0.68 || lum > 84) sp = SPECIES_BIRCH;
          else if (climate.moistureNorm < 0.32 && standNoise < 0.58) sp = SPECIES_PINE;
          else sp = SPECIES_BROADLEAF;
        }
      }
      species[idx] = sp;

      // Tree height variation (tallest in sheltered mid/low valleys, shorter near ridges & treeline)
      const siteFertility = clamp(0.55 + valley * 0.30 + standNoise * 0.28 - Math.max(0, slopeDeg - 18) * 0.015, 0.12, 1.0);
      const treelineClamp = altRatio > 0.72 ? clamp(1 - (altRatio - 0.72) / 0.28, 0.15, 1) : 1.0;
      const hNorm = clamp(siteFertility * treelineClamp, 0.05, 1.0);
      heightScale[idx] = Math.round(hNorm * 255);
    }
  }

  // 3. Second pass: bleed surrounding forest into small rewilded openings & boost forest-edge shrubs
  const smoothDensity = new Float32Array(rawDensity);
  let densitySum = 0;

  for (let cy = 0; cy < size; cy++) {
    for (let cx = 0; cx < size; cx++) {
      const idx = cy * size + cx;
      if (osmExcl[idx] || elevGrid[idx] >= treeLineM) continue;

      let nSum = 0;
      let nCnt = 0;
      let coniferVotes = 0;
      let broadVotes = 0;
      for (let dy = -3; dy <= 3; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= size) continue;
        for (let dx = -3; dx <= 3; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= size) continue;
          const ni = ny * size + nx;
          nSum += rawDensity[ni];
          nCnt++;
          if (species[ni] === SPECIES_CONIFER) coniferVotes++;
          else if (species[ni] === SPECIES_BROADLEAF) broadVotes++;
        }
      }
      const avgNeighbor = nCnt > 0 ? nSum / nCnt : 0;

      // If a rewilded clearing sits surrounded by dense natural woods, forest encroaches naturally
      if (rewildedCell[idx] && avgNeighbor > 0.44) {
        const bled = Math.max(rawDensity[idx], avgNeighbor * 0.78);
        smoothDensity[idx] = bled;
        if (species[idx] === SPECIES_NONE) {
          species[idx] = coniferVotes >= broadVotes ? SPECIES_CONIFER : SPECIES_BROADLEAF;
        }
      }

      // Irregular forest edges get extra undergrowth shrubs
      const curD = smoothDensity[idx];
      if (curD >= 0.14 && curD <= 0.48 && avgNeighbor > 0.35) {
        const edgeShrub = Math.min(255, Math.max(shrubDensity[idx], Math.round((0.55 + (0.48 - curD)) * 230)));
        shrubDensity[idx] = edgeShrub;
      }

      const byteD = Math.round(clamp(smoothDensity[idx], 0, 1) * 255);
      density[idx] = byteD;
    }
  }

  // 4. Edge-to-core distance transform: forests thin dynamically toward open edges
  const isForestMask = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    isForestMask[i] = density[i] >= 52 && !rewildedCell[i] ? 1 : 0;
  }
  const edgeDistM = computeForestEdgeDistanceM(isForestMask, size, cellM);
  for (let i = 0; i < total; i++) {
    if (isForestMask[i]) {
      const edgeMult = computeEdgeDensityFactor(edgeDistM[i], 68);
      const scaled = (density[i] / 255) * edgeMult;
      density[i] = Math.round(clamp(scaled, 0, 1) * 255);
      // Undergrowth stays rich in forest interiors and forms a shrubby skirt along edges
      if (edgeMult > 0.55) {
        shrubDensity[i] = Math.max(shrubDensity[i], Math.round(clamp(0.50 + edgeMult * 0.40, 0, 1) * 255));
      } else {
        shrubDensity[i] = Math.max(shrubDensity[i], Math.round(clamp(0.45 + (1 - edgeMult) * 0.28, 0, 1) * 255));
      }
    }
    densitySum += density[i] / 255;
  }

  return {
    tile,
    size,
    density,
    species,
    heightScale,
    shrubDensity,
    forestType,
    coverage: densitySum / total,
  };
}

/**
 * Samples a ForestField bilinearly for continuous density & nearest valid species at normalized chunk UVs.
 */
export function sampleForestFieldUV(
  field: ForestField,
  u: number,
  v: number,
  outWeights?: Float32Array | number[],
): ForestSample {
  const n = field.size;
  const fx = clamp(u, 0, 1) * (n - 1);
  const fy = clamp(v, 0, 1) * (n - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(n - 1, x0 + 1);
  const y1 = Math.min(n - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = y0 * n + x0;
  const i10 = y0 * n + x1;
  const i01 = y1 * n + x0;
  const i11 = y1 * n + x1;

  const bilerp = (arr: Uint8Array) =>
    lerp(lerp(arr[i00], arr[i10], tx), lerp(arr[i01], arr[i11], tx), ty) / 255;

  const density = bilerp(field.density);
  const shrubDensity = bilerp(field.shrubDensity);
  const nx = Math.round(fx);
  const ny = Math.round(fy);
  const ni = ny * n + nx;

  let sp = field.species[ni] as ForestSpeciesCode;
  if (sp === SPECIES_NONE && density > 0.04) {
    const candidates = [field.species[i00], field.species[i10], field.species[i01], field.species[i11]];
    for (let k = 0; k < candidates.length; k++) {
      if (candidates[k] !== SPECIES_NONE) {
        sp = candidates[k] as ForestSpeciesCode;
        break;
      }
    }
  }
  const h00 = field.heightScale[i00] || 128;
  const h10 = field.heightScale[i10] || 128;
  const h01 = field.heightScale[i01] || 128;
  const h11 = field.heightScale[i11] || 128;
  const hCode = Math.round(lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), ty)) || 128;
  const heightFactor = field.heightFactor ? bilerp(field.heightFactor) : 1.0;
  let typeWeights: ArrayLike<number> | undefined;
  if (field.typeWeights && field.typeWeights.length === n * n * FOREST_WEIGHT_COUNT) {
    const buf = outWeights ?? new Array<number>(FOREST_WEIGHT_COUNT);
    typeWeights = buf;
    const o00 = i00 * FOREST_WEIGHT_COUNT;
    const o10 = i10 * FOREST_WEIGHT_COUNT;
    const o01 = i01 * FOREST_WEIGHT_COUNT;
    const o11 = i11 * FOREST_WEIGHT_COUNT;
    for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) {
      buf[k] =
        lerp(
          lerp(field.typeWeights[o00 + k], field.typeWeights[o10 + k], tx),
          lerp(field.typeWeights[o01 + k], field.typeWeights[o11 + k], tx),
          ty,
        ) / 255;
    }
  }
  const fType = field.forestType ? (field.forestType[ni] as ForestTypeCode) : FOREST_TYPE_NONE;
  const baseH = decodeTreeHeightM(hCode, sp);
  return {
    density,
    species: sp,
    heightM: field.heightFactor ? Math.max(1.8, baseH * heightFactor) : baseH,
    shrubDensity,
    forestType: fType,
    heightFactor,
    typeWeights,
  };
}

export interface GenerateCellParams {
  cellX: number;
  cellZ: number;
  cellSizeM: number;
  band: 'near' | 'mid';
  densityScale: number;
  maxInstances: number;
  /** Optional deterministic map seed so ground cover & flower clusters are identical every visit */
  seed?: number;
  sampleAt: (wx: number, wz: number) => ForestSample | null;
  /** Optional predicate verifying real tall forest trees exist near (wx, wz) before placing forest-floor clutter. */
  hasNearbyTree?: (wx: number, wz: number) => boolean;
  /** Optional regional ecological identity driving ground-floor flora weighting. */
  regionalIdentity?: RegionalEcologyProfile;
}

/**
 * Deterministically generates NEAR individual trees/undergrowth or MID tree-clump billboards
 * for a world-aligned streaming cell using hash-jittered grids.
 */
export function generateCellInstances(params: GenerateCellParams): ForestInstance[] {
  const { cellX, cellZ, cellSizeM, band, densityScale, maxInstances, sampleAt, hasNearbyTree } = params;
  if (densityScale <= 0.01 || maxInstances <= 0) return [];
  const mapSeed = (params.seed ?? 0) | 0;

  const out: ForestInstance[] = [];
  const minX = cellX * cellSizeM;
  const minZ = cellZ * cellSizeM;

  // Dense NEAR stand: ~2.1m base spacing (~1 tree per 4.4 m^2 at density=1), scaled smoothly with densityScale
  // MID band: ~14m clump spacing (each clump depicts 5-10 trees)
  const baseStep = band === 'near' ? 2.15 / Math.sqrt(clamp(densityScale, 0.25, 2.0)) : 14.0 / Math.sqrt(clamp(densityScale, 0.3, 1.8));
  const cols = Math.max(1, Math.round(cellSizeM / baseStep));
  const step = cellSizeM / cols;
  const seedBase = (band === 'near' ? 7103 : 8209) + ((mapSeed & 0x3fff) * 13);
  const patchSeed = 9109 + (mapSeed & 0xffff);
  const dScaleClamped = clamp(densityScale, 0.0, 1.5);

  for (let gz = 0; gz < cols; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      if (out.length >= maxInstances) return out;

      const hx = cellX * 397 + gx;
      const hz = cellZ * 397 + gz;
      const jx = hash2D(hx, hz, seedBase + 1);
      const jz = hash2D(hx, hz, seedBase + 3);
      const wx = minX + (gx + 0.04 + jx * 0.92) * step;
      const wz = minZ + (gz + 0.04 + jz * 0.92) * step;

      const sample = sampleAt(wx, wz);
      if (!sample || sample.isExcluded) continue;

      const isGladeClearing = sample.forestType === FOREST_TYPE_SUNNY_GLADE;
      const wDist = sample.waterDistM;
      const biome = sample.biomeCode;
      // Never place anything in water (either BIOME_WATER or negative/near-zero signed water distance)
      const isWater = biome === 0 || (wDist !== undefined && wDist < 0.8);
      if (isWater) continue;

      // MID band only handles legacy streamed tree clumps (requires tree species)
      if (band === 'mid' && sample.species === SPECIES_NONE) continue;

      const keepRoll = hash2D(hx, hz, seedBase + 7);
      const dTarget = band === 'near' ? sample.density : Math.min(1, sample.density * 1.15);
      // Steeper power curve makes sparse forest edges genuinely open (few trees) while
      // deep cores (d >= 0.85) stay thick and immersive.
      const prob = sample.species === SPECIES_NONE || isGladeClearing
        ? 0
        : clamp(Math.pow(dTarget, 1.38) * (band === 'near' ? 0.96 : 0.94), 0, 0.98);

      if (sample.species === SPECIES_NONE || isGladeClearing || keepRoll > prob) {
        // Ground cover is completely INDEPENDENT of tree species so meadows, clearings,
        // forest edges, riverbanks, and alpine slopes all come alive deterministically.
        if (band === 'near' && out.length < maxInstances) {
          const groundRoll = hash2D(hx, hz, seedBase + 17);
          const varS = hash2D(hx, hz, seedBase + 23);
          const varT = hash2D(hx, hz, seedBase + 29);
          const varU = hash2D(hx, hz, seedBase + 37);
          const varV = hash2D(hx, hz, seedBase + 43);

          const slopeDeg = sample.slopeDeg ?? 0;
          if (slopeDeg > 37) continue; // Sheer rock faces stay bare

          const altRatio = sample.altRatio ?? 0.25;
          const moisture = sample.moisture ?? clamp(0.45 + sample.density * 0.2, 0, 1);
          const bankCode = sample.bankCode ?? 0;
          const bankWeight = sample.bankWeight ?? 0;
          const snowCov = sample.snowCoverage ?? 0;
          const snowDeep = sample.snowDeep ?? 0;
          const season: SeasonId = sample.season ?? 'summer';
          const absLat = sample.absLat ?? 46;
          const tempNorm = sample.tempNorm;
          const nearWood = Boolean(sample.nearRottingWood);

          const isWetBank =
            (bankWeight > 0.28 && (bankCode === 5 || bankCode === 3)) ||
            (wDist !== undefined && wDist >= 0.8 && wDist < 8.5 && (bankCode === 5 || bankCode === 3 || moisture > 0.58));
          const isDryBank = bankWeight > 0.35 && (bankCode === 1 || bankCode === 2 || bankCode === 4);
          const isRock = biome === 3 || slopeDeg > 28;
          const isSand = biome === 5;
          const isSoil = biome === 4;
          const hasTreeHere = !hasNearbyTree || hasNearbyTree(wx, wz);
          const isForestCore =
            sample.density > 0.45 &&
            altRatio < 0.96 &&
            sample.species !== SPECIES_DWARF_PINE &&
            hasTreeHere;
          const isForestEdge = sample.density > 0.08 && sample.density <= 0.45 && hasTreeHere;

          const snowSwitch =
            snowCov > 0.08 &&
            !isWetBank &&
            (snowDeep >= 0.22 || snowCov >= 0.34 || varU < smoothstep(0.08, 0.38, snowCov));
          const zone = resolveGroundBiomeZone({
            forestType: sample.forestType,
            biomeCode: biome,
            bankCode,
            bankWeight,
            waterDistM: wDist,
            density: sample.density,
            moisture,
            altRatio,
            slopeDeg,
            snowCoverage: snowCov,
            snowDeep,
            absLat,
            tempNorm,
            valley: sample.valley,
            snowSwitch,
          });

          const suppressWarmSapling =
            WARM_BELT_ZONES.has(zone) ||
            sample.forestType === FOREST_TYPE_MEDITERRANEAN ||
            sample.forestType === FOREST_TYPE_OLIVE_GROVE ||
            sample.forestType === FOREST_TYPE_ORANGE_GROVE ||
            sample.forestType === FOREST_TYPE_PALM_COAST ||
            sample.forestType === FOREST_TYPE_SAVANNA ||
            sample.forestType === FOREST_TYPE_HOT_DESERT ||
            sample.forestType === FOREST_TYPE_RAINFOREST ||
            (tempNorm !== undefined && tempNorm > 0.58 && altRatio < 0.78) ||
            (absLat < 38 && altRatio < 0.72);

          const allowCtx = {
            season,
            moisture,
            density: sample.density,
            altRatio,
            absLat,
            tempNorm,
            snowCoverage: snowCov,
            snowDeep,
            nearRottingWood: nearWood,
            isExcluded: sample.isExcluded,
          };

          const pushGround = (
            gk: GroundFloraKind,
            h: number,
            w: number,
            sp?: ForestSpeciesCode,
            tilt = 0,
            ox = wx,
            oz = wz,
            overrideRottingWood = nearWood,
          ): boolean => {
            if (out.length >= maxInstances) return false;
            const checkCtx = overrideRottingWood === nearWood ? allowCtx : { ...allowCtx, nearRottingWood: overrideRottingWood };
            if (!isFloraAllowedInZone(gk, zone, checkCtx)) return false;
            out.push({
              wx: ox,
              wz: oz,
              species: sp ?? sample.species,
              heightM: h,
              widthM: w,
              trunkRadiusM: 0,
              yaw: ((varS + (ox - wx) * 0.37) % 1 + 1) % 1 * Math.PI * 2,
              isUndergrowth: true,
              groundKind: gk,
              biomeZone: zone,
              tilt,
              shade: clamp(sample.density, 0, 1),
              moisture,
              altRatio,
              snowCov,
            });
            return true;
          };

          // Ecological mushroom selection driven by forest type, moisture, shade, and decaying wood proximity.
          // Preserves all 10 varieties (6 distinct ground species + single/cluster pairs + shelf fungi on wood).
          const pickMushroomKind = (
            roll: number,
            nearLog: boolean,
            singleRoll = 0.5,
            mZone: GroundBiomeZone = zone,
            mMoist = moisture,
            mDensity = sample.density,
          ): GroundFloraKind => {
            if (nearLog && roll > 0.54) return 'mushroomShelf';
            const useSingle = singleRoll > 0.52;
            // Weight each mushroom species ecologically by forest type, moisture & shade:
            let wFly = 0.20;
            let wBrown = 0.26;
            let wChant = 0.20;
            let wPale = 0.14;
            let wFlat = 0.14;
            let wHoney = 0.16;
            if (mZone === 'pineHeath') {
              wFly = 0.30;
              wBrown = 0.28;
              wChant = 0.10;
              wPale = 0.10;
              wFlat = 0.14;
              wHoney = 0.08;
            } else if (mZone === 'boreal') {
              wFly = 0.26;
              wBrown = 0.22;
              wChant = 0.16;
              wPale = 0.12;
              wFlat = 0.12;
              wHoney = 0.20;
            } else if (mZone === 'broadleaf') {
              wFly = 0.14;
              wBrown = 0.24;
              wChant = 0.22;
              wPale = 0.20;
              wFlat = 0.18;
              wHoney = 0.18;
            }
            if (nearLog) {
              wBrown += 0.14;
              wHoney += 0.24;
            }
            if (mMoist < 0.52) {
              wChant *= 0.45;
              wPale *= 0.65;
              wBrown += 0.10;
            } else if (mMoist > 0.68 && mDensity > 0.52) {
              wChant += 0.14;
              wHoney += 0.10;
              wPale += 0.08;
            }
            const totalW = wFly + wBrown + wChant + wPale + wFlat + wHoney;
            let t = roll * totalW;
            if (t < wFly) return useSingle ? 'mushroomSingle' : 'mushroom';
            t -= wFly;
            if (t < wBrown) return useSingle ? 'mushroomBrownSingle' : 'mushroomBrown';
            t -= wBrown;
            if (t < wChant) return useSingle ? 'mushroomChanterelleSingle' : 'mushroomChanterelle';
            t -= wChant;
            if (t < wPale) return 'mushroomPale';
            t -= wPale;
            if (t < wFlat) return 'mushroomFlat';
            return 'mushroomHoney';
          };

          const mushroomWidthFor = (kind: GroundFloraKind, h: number): number => {
            if (kind === 'mushroomShelf') return h * 0.96;
            if (kind === 'mushroomPale') return h * 0.78;
            if (kind === 'mushroomFlat') return h * 1.18;
            if (kind === 'mushroomHoney') return h * 1.04;
            if (kind === 'mushroomSingle' || kind === 'mushroomBrownSingle' || kind === 'mushroomChanterelleSingle') {
              return h * 0.88;
            }
            if (kind === 'mushroomChanterelle') return h * 1.02;
            return h * 1.06;
          };

          // 0. Snowy biome & dusting transition (ZERO flowers or mushrooms in snow!)
          if (zone === 'snow') {
            const snowKeepProb = clamp(lerp(0.68, 0.34, snowDeep) * dScaleClamped, 0.0, 0.80);
            if (groundRoll < snowKeepProb && slopeDeg < 34) {
              if (isForestCore && varT > 0.90 && slopeDeg < 20) {
                pushGround('fallenLog', 0.30 + varS * 0.22, 2.8 + varS * 3.8, undefined, 0);
              } else if (isForestCore && varT > 0.85 && slopeDeg < 24) {
                pushGround('stump', 0.48 + varS * 0.44, 0.54 + varS * 0.42);
              } else if (varT > 0.76) {
                pushGround('snowStone', 0.34 + varS * 0.42, 0.68 + varS * 0.72);
              } else if (varT > 0.60 && !isRock) {
                pushGround('snowJuniper', 0.44 + varS * 0.36, 1.05 + varS * 0.82);
              } else if (varT > 0.44 && !isRock) {
                pushGround('snowBush', 0.72 + varS * 0.58, 1.15 + varS * 0.90);
              } else if (isForestCore && varT > 0.34) {
                pushGround('deadBranch', 0.26 + varS * 0.18, 0.90 + varS * 0.65);
              } else if (varT > 0.18) {
                pushGround('frozenSeedHead', 0.42 + varS * 0.34, 0.64 + varS * 0.44);
              } else if (snowDeep < 0.88 || varT > 0.06) {
                pushGround('frostedGrass', 0.30 + varS * 0.24, 0.64 + varS * 0.44);
              }
            }
            continue;
          }

          // 1b. Mountain Conifer glade clearing: bright fresh grass, yellow & white flowers, low shrubs, few saplings
          if (zone === 'mountainConiferGlade') {
            const gladeProb = clamp((0.74 + sample.shrubDensity * 0.20) * dScaleClamped, 0.0, 0.95);
            if (groundRoll < gladeProb) {
              const flPatch = fbm2D(wx * 0.024, wz * 0.024, 2, patchSeed + 701);
              if (!suppressWarmSapling && varT > 0.972 && slopeDeg < 18) {
                pushGround('sapling', 2.2 + varS * 2.4, 1.2 + varS * 0.9, SPECIES_MTN_SAPLING);
              } else if (varT > 0.56 && flPatch > 0.36 && season !== 'winter' && snowCov <= 0.08) {
                // wildflower texture has white daisies & golden yellow buttercups
                pushGround('wildflower', 0.40 + varS * 0.30, 0.80 + varS * 0.54);
              } else if (varT > 0.22) {
                pushGround('grass', 0.38 + varS * 0.34, 0.86 + varS * 0.62);
              } else if (varT > 0.10) {
                pushGround('tallGrass', 0.58 + varS * 0.42, 0.96 + varS * 0.66);
              } else if (varT > 0.04) {
                pushGround(varU > 0.55 ? 'juniper' : 'blueberry', 0.46 + varS * 0.36, 0.95 + varS * 0.65);
              } else {
                pushGround('bush', 0.72 + varS * 0.52, 1.15 + varS * 0.80);
              }
            }
            continue;
          }

          // 1. Sunny Glade clearing: lush wildflower meadow with clustered warm/cool flowers & grass
          if (zone === 'sunnyGlade') {
            const gladeProb = clamp((0.72 + sample.shrubDensity * 0.22) * dScaleClamped, 0.0, 0.95);
            if (groundRoll < gladeProb) {
              const flKindNoise = fbm2D(wx * 0.018, wz * 0.018, 2, patchSeed + 613);
              if (varT > 0.42 && season !== 'winter' && snowCov <= 0.08) {
                const useCool = flKindNoise > 0.56 || (flKindNoise > 0.46 && varU > 0.5);
                pushGround(useCool ? 'wildflowerCool' : 'wildflower', 0.44 + varS * 0.36, 0.86 + varS * 0.62);
              } else if (varT > 0.18) {
                pushGround('grass', 0.42 + varS * 0.38, 0.88 + varS * 0.66);
              } else if (varT > 0.05) {
                pushGround('tallGrass', 0.66 + varS * 0.48, 1.02 + varS * 0.72);
              } else {
                pushGround('bush', 0.88 + varS * 0.70, 1.35 + varS * 1.05);
              }
            }
            continue;
          }

          // 2. Wet riverbanks & calm reed shallows (strictly outside water)
          if (zone === 'riparian') {
            const reedProb = clamp((0.50 + moisture * 0.28) * dScaleClamped, 0.0, 0.84);
            if (groundRoll < reedProb) {
              if (varT > 0.42) pushGround('reed', 1.15 + varS * 0.95, 0.85 + varS * 0.65);
              else if (varT > 0.20) pushGround('sedge', 0.62 + varS * 0.44, 0.95 + varS * 0.62);
              else if (varT > 0.12) pushGround('woodlandMoss', 0.16 + varS * 0.10, 0.95 + varS * 0.72);
              else if (varT > 0.06) pushGround('broadGrass', 0.52 + varS * 0.36, 0.86 + varS * 0.56);
              else pushGround('stone', 0.32 + varS * 0.28, 0.62 + varS * 0.52);
            }
            continue;
          }

          // 2b. Wetlands & marshes (open marshland, mossy bog hummocks, and woodland wetlands)
          if (zone === 'wetland') {
            const marshPatch = fbm2D(wx * 0.036, wz * 0.036, 2, patchSeed + 1709);
            const hummockPatch = fbm2D(wx * 0.064, wz * 0.064, 2, patchSeed + 1741);
            const bogTemp = tempNorm ?? clamp(1 - (absLat / 72) * 0.72 - altRatio * 0.48, 0, 1);
            const isCoolBog = bogTemp <= 0.62 || altRatio >= 0.42;
            const openGap = marshPatch < 0.24 ? 0.42 : 1.0; // leave irregular muddy open hollows
            const wetProb = clamp((0.58 + moisture * 0.26) * openGap * dScaleClamped, 0.0, 0.90);
            if (groundRoll < wetProb) {
              const canMush = isForestCore && moisture >= 0.42 && season !== 'winter' && snowCov <= 0.08;
              if (isForestCore && varT > 0.93 && slopeDeg < 14) {
                pushGround('fallenLog', 0.28 + varS * 0.20, 2.6 + varS * 3.2);
              } else if (isForestCore && varT > 0.89 && slopeDeg < 18) {
                pushGround('stump', 0.46 + varS * 0.46, 0.50 + varS * 0.42);
              } else if (canMush && varT > 0.82 && hummockPatch > 0.54) {
                const mk = pickMushroomKind(varV, nearWood, varU, zone, moisture, sample.density);
                const mh = 0.26 + varS * 0.18;
                pushGround(mk, mh, mushroomWidthFor(mk, mh));
              } else if (marshPatch > 0.56 && varT > 0.36) {
                pushGround('reed', 1.10 + varS * 0.95, 0.82 + varS * 0.62);
              } else if (hummockPatch > 0.62 && varT > 0.52) {
                const useSphagnum = isCoolBog && varU > 0.48;
                pushGround(useSphagnum ? 'alpineMoss' : 'woodlandMoss', 0.16 + varS * 0.12, 1.05 + varS * 0.86);
              } else if (varT > 0.28) {
                pushGround('sedge', 0.62 + varS * 0.48, 0.95 + varS * 0.68);
              } else if (varT > 0.16) {
                pushGround('broadGrass', 0.52 + varS * 0.38, 0.88 + varS * 0.58);
              } else if (varT > 0.09) {
                pushGround('bush', 0.84 + varS * 0.74, 1.28 + varS * 0.98);
              } else if (varT > 0.04) {
                pushGround('deadBranch', 0.24 + varS * 0.18, 0.92 + varS * 0.66);
              } else {
                pushGround('stone', 0.26 + varS * 0.24, 0.54 + varS * 0.46);
              }
            }
            continue;
          }

          // 2c. Wet meadow (damp lush transition between marsh/riparian and dry meadow/woodland)
          if (zone === 'wetMeadow') {
            const tallPatch = fbm2D(wx * 0.036, wz * 0.036, 2, patchSeed + 1811);
            const flCluster = fbm2D(wx * 0.046, wz * 0.046, 2, patchSeed + 1847);
            const wmProb = clamp((0.68 + tallPatch * 0.18) * dScaleClamped, 0.0, 0.92);
            if (groundRoll < wmProb) {
              if (flCluster > 0.62 && varT > 0.52 && varT < 0.84 && season !== 'winter' && snowCov <= 0.08) {
                pushGround(varU > 0.46 ? 'wildflowerCool' : 'wildflower', 0.42 + varS * 0.30, 0.82 + varS * 0.54);
              } else if (varT > 0.78 && tallPatch > 0.52) {
                pushGround('sedge', 0.60 + varS * 0.42, 0.92 + varS * 0.62);
              } else if (varT > 0.58) {
                pushGround('broadGrass', 0.50 + varS * 0.38, 0.88 + varS * 0.58);
              } else if (varT > 0.26) {
                pushGround('tallGrass', 0.64 + varS * 0.48, 0.98 + varS * 0.68);
              } else if (varT > 0.12) {
                pushGround('grass', 0.38 + varS * 0.32, 0.82 + varS * 0.56);
              } else if (varT > 0.07) {
                pushGround('woodlandMoss', 0.15 + varS * 0.09, 0.96 + varS * 0.72);
              } else if (varT > 0.03) {
                pushGround('bush', 0.82 + varS * 0.76, 1.24 + varS * 0.96);
              } else {
                pushGround('stone', 0.28 + varS * 0.24, 0.56 + varS * 0.48);
              }
            }
            continue;
          }

          // 2d. Dry grassland (warm open plains with exposed soil gaps, varied tufts & rare bushes)
          if (zone === 'dryGrassland') {
            const dryGap = fbm2D(wx * 0.056, wz * 0.056, 2, patchSeed + 1907);
            const flCluster = fbm2D(wx * 0.042, wz * 0.042, 2, patchSeed + 1933);
            const dgBase = dryGap < 0.34 ? 0.32 : 0.62;
            const dgProb = clamp(dgBase * dScaleClamped, 0.0, 0.78);
            if (groundRoll < dgProb) {
              if (varT > 0.94) {
                pushGround('stone', 0.28 + varS * 0.30, 0.56 + varS * 0.54);
              } else if (varT > 0.88) {
                pushGround('bush', 0.72 + varS * 0.68, 1.12 + varS * 0.86);
              } else if (flCluster > 0.72 && varT > 0.62 && varT < 0.82 && season !== 'winter' && snowCov <= 0.08) {
                pushGround('wildflower', 0.34 + varS * 0.24, 0.72 + varS * 0.46);
              } else if (varT > 0.30) {
                pushGround('dryTuft', 0.38 + varS * 0.38, 0.76 + varS * 0.58);
              } else {
                pushGround('grass', 0.30 + varS * 0.24, 0.74 + varS * 0.48);
              }
            }
            continue;
          }

          // 2e. Mountain meadow (cool elevated open turf with wildflower drifts & low heath shrubs)
          if (zone === 'mountainMeadow') {
            const shrubPatch = fbm2D(wx * 0.032, wz * 0.032, 2, patchSeed + 2003);
            const flCluster = fbm2D(wx * 0.044, wz * 0.044, 2, patchSeed + 2029);
            const mmProb = clamp((0.68 + (1 - slopeDeg / 40) * 0.16) * dScaleClamped, 0.0, 0.90);
            if (groundRoll < mmProb) {
              if (shrubPatch > 0.62 && varT > 0.62) {
                pushGround(varU > 0.58 ? 'juniper' : varU > 0.28 ? 'heather' : 'blueberry', 0.38 + varS * 0.32, 0.84 + varS * 0.62);
              } else if (flCluster > 0.58 && varT > 0.44 && varT < 0.84 && season !== 'winter' && snowCov <= 0.08) {
                pushGround(varU > 0.5 ? 'wildflowerCool' : 'wildflower', 0.34 + varS * 0.26, 0.72 + varS * 0.48);
              } else if (varT > 0.92) {
                pushGround('lichenBoulder', 0.38 + varS * 0.44, 0.70 + varS * 0.72);
              } else if (varT > 0.86) {
                pushGround('stone', 0.28 + varS * 0.28, 0.56 + varS * 0.52);
              } else if (varT > 0.58) {
                pushGround('tallGrass', 0.52 + varS * 0.38, 0.88 + varS * 0.60);
              } else if (varT > 0.34) {
                pushGround('dryTuft', 0.34 + varS * 0.28, 0.70 + varS * 0.48);
              } else {
                pushGround('grass', 0.32 + varS * 0.26, 0.76 + varS * 0.52);
              }
            }
            continue;
          }

          // 2f. Shrubland / heathland (heather, juniper, blueberry, low bushes & dry grass pockets)
          if (zone === 'shrubland') {
            const scrubPatch = fbm2D(wx * 0.040, wz * 0.040, 2, patchSeed + 2089);
            const shProb = clamp((0.56 + scrubPatch * 0.28) * dScaleClamped, 0.0, 0.86);
            if (groundRoll < shProb) {
              if (!suppressWarmSapling && varT > 0.96 && slopeDeg < 22 && sample.species !== SPECIES_NONE) {
                pushGround('sapling', 1.6 + varS * 1.5, 1.05 + varS * 0.78, sample.species);
              } else if (scrubPatch > 0.48 && varT > 0.50) {
                pushGround(varU > 0.54 ? 'heather' : varU > 0.24 ? 'juniper' : 'blueberry', 0.36 + varS * 0.34, 0.84 + varS * 0.68);
              } else if (varT > 0.84) {
                pushGround('bush', 0.78 + varS * 0.72, 1.20 + varS * 0.92);
              } else if (varT > 0.92) {
                pushGround('stone', 0.30 + varS * 0.28, 0.58 + varS * 0.52);
              } else if (varT > 0.28) {
                pushGround('dryTuft', 0.36 + varS * 0.30, 0.74 + varS * 0.52);
              } else {
                pushGround('grass', 0.32 + varS * 0.24, 0.72 + varS * 0.48);
              }
            }
            continue;
          }

          // 2f2. Mediterranean maquis / garrigue scrub & woodland floor (maquis bushes, rosemary, dry grass, pale stones)
          if (zone === 'mediterraneanScrub' || zone === 'mediterranean') {
            const scrubPatch = fbm2D(wx * 0.042, wz * 0.042, 2, patchSeed + 2411);
            const medProb = clamp(
              (zone === 'mediterranean' ? 0.56 : 0.48) + scrubPatch * 0.24,
              0.0,
              0.84,
            ) * dScaleClamped;
            if (groundRoll < medProb) {
              if (varT > 0.72 || (scrubPatch > 0.54 && varT > 0.48)) {
                pushGround('maquisBush', 0.62 + varS * 0.68, 0.96 + varS * 0.86);
              } else if (varT > 0.50) {
                pushGround('rosemary', 0.36 + varS * 0.32, 0.68 + varS * 0.52);
              } else if (varT > 0.38) {
                pushGround('stone', 0.30 + varS * 0.30, 0.58 + varS * 0.56);
              } else if (varT > 0.14) {
                pushGround('dryTuft', 0.34 + varS * 0.32, 0.74 + varS * 0.56);
              } else {
                pushGround(zone === 'mediterranean' ? 'leafLitter' : 'grass', zone === 'mediterranean' ? 0.14 + varS * 0.08 : 0.28 + varS * 0.20, zone === 'mediterranean' ? 1.2 + varS * 0.8 : 0.66 + varS * 0.44);
              }
            }
            continue;
          }

          // 2f3. Olive groves (mostly bare red-tan soil, sparse dry tufts/rosemary/stones)
          if (zone === 'oliveGrove') {
            const groveProb = clamp(0.24 * dScaleClamped, 0.0, 0.42);
            if (groundRoll < groveProb) {
              if (varT > 0.72) pushGround('rosemary', 0.30 + varS * 0.24, 0.60 + varS * 0.42);
              else if (varT > 0.48) pushGround('stone', 0.26 + varS * 0.22, 0.56 + varS * 0.46);
              else if (varT > 0.16) pushGround('dryTuft', 0.28 + varS * 0.24, 0.64 + varS * 0.44);
              else pushGround('grass', 0.24 + varS * 0.18, 0.58 + varS * 0.36);
            }
            continue;
          }

          // 2f4. Orange groves (irrigated dark soil with low grass & rare blooms)
          if (zone === 'orangeGrove') {
            const groveProb = clamp(0.36 * dScaleClamped, 0.0, 0.56);
            if (groundRoll < groveProb) {
              if (varT > 0.88 && season !== 'winter') pushGround('wildflower', 0.32 + varS * 0.20, 0.72 + varS * 0.42);
              else if (varT > 0.82) pushGround('stone', 0.24 + varS * 0.20, 0.52 + varS * 0.40);
              else if (varT > 0.38) pushGround('grass', 0.28 + varS * 0.20, 0.78 + varS * 0.48);
              else pushGround('broadGrass', 0.30 + varS * 0.20, 0.78 + varS * 0.48);
            }
            continue;
          }

          // 2f5. Desert oasis & palm coast rings (0-15 m waterEdge, 15-80 m innerGrove, 80-150 m outerMargin)
          if (zone === 'palmCoast') {
            const effectiveDistM = wDist !== undefined && Number.isFinite(wDist) ? wDist : 40;
            const ring = classifyOasisRing(effectiveDistM);
            const patch = fbm2D(wx * 0.032, wz * 0.032, 2, patchSeed + 4129);
            if (ring === 'waterEdge') {
              const edgeProb = clamp((0.84 + patch * 0.14) * dScaleClamped, 0.0, 0.96);
              if (groundRoll < edgeProb) {
                if (varT > 0.48) pushGround('reed', 1.38 + varS * 0.92, 0.95 + varS * 0.62);
                else if (varT > 0.20) pushGround('sedge', 0.64 + varS * 0.42, 0.92 + varS * 0.56);
                else if (varT > 0.08) pushGround('fallenFrond', 0.42 + varS * 0.24, 0.96 + varS * 0.52);
                else pushGround('stone', 0.22 + varS * 0.20, 0.52 + varS * 0.44);
              }
            } else if (ring === 'innerGrove') {
              const innerProb = clamp((0.72 + patch * 0.18) * dScaleClamped, 0.0, 0.94);
              if (groundRoll < innerProb) {
                const key = pickOasisInnerFloraKey(varT);
                if (key === 'pomegranate') pushGround('pomegranate', 1.42 + varS * 0.78, 1.36 + varS * 0.68);
                else if (key === 'fig') pushGround('fig', 2.05 + varS * 1.15, 2.08 + varS * 1.05);
                else if (key === 'oleander') pushGround('oleander', 1.02 + varS * 0.68, 1.12 + varS * 0.64);
                else if (key === 'fallenFrond') pushGround('fallenFrond', 0.44 + varS * 0.26, 1.02 + varS * 0.56);
                else if (key === 'stone') pushGround('stone', 0.22 + varS * 0.20, 0.52 + varS * 0.42);
                else if (key === 'grass') pushGround('grass', 0.36 + varS * 0.26, 0.86 + varS * 0.52);
                else pushGround('goldenGrass', 0.48 + varS * 0.38, 0.92 + varS * 0.52);
              }
            } else {
              const outerProb = clamp((0.36 + patch * 0.18) * dScaleClamped, 0.0, 0.60);
              if (groundRoll < outerProb) {
                const key = pickOasisOuterFloraKey(varT);
                if (key === 'tamarisk') pushGround('tamarisk', 1.85 + varS * 1.05, 1.65 + varS * 0.82);
                else if (key === 'saltbush') pushGround('saltbush', 0.52 + varS * 0.38, 0.74 + varS * 0.48);
                else if (key === 'camelThorn') pushGround('camelThorn', 0.42 + varS * 0.34, 0.72 + varS * 0.46);
                else if (key === 'desertShrub') pushGround('desertShrub', 0.38 + varS * 0.32, 0.70 + varS * 0.46);
                else if (key === 'stone') pushGround('stone', 0.24 + varS * 0.22, 0.54 + varS * 0.44);
                else pushGround('dryTuft', 0.32 + varS * 0.24, 0.70 + varS * 0.42);
              }
            }
            continue;
          }

          // 2f6. African savanna (red oat grass clumps, grazed patches, elephant grass in damp hollows,
          //      thorn shrubs, termite mounds, dry logs, bleached branches, rare granite boulder outcrops)
          if (zone === 'savanna') {
            const effectiveDistM = wDist !== undefined && Number.isFinite(wDist) ? wDist : Infinity;
            const grazeNoise = fbm2D(wx * 0.022, wz * 0.022, 2, patchSeed + 3109);
            const hollowNoise = fbm2D(wx * 0.016, wz * 0.016, 2, patchSeed + 3313);
            const hollowWet = clamp((hollowNoise - 0.36) * 1.45 + Math.max(0, 1 - effectiveDistM / 38) * 0.65, 0, 1);
            const prop = pickSavannaPropKind(varT, slopeDeg, effectiveDistM < 18);
            const savProb = clamp((0.68 + grazeNoise * 0.24) * dScaleClamped, 0.0, 0.92);
            if (groundRoll < savProb) {
              if (prop === 'graniteOutcrop') {
                pushGround('graniteOutcrop', 1.45 + varS * 1.55, 2.25 + varS * 2.15);
              } else if (prop === 'termiteMound') {
                pushGround('termiteMound', 1.65 + varS * 1.45, 1.35 + varS * 0.95);
              } else if (prop === 'dryLog') {
                pushGround('dryLog', 0.28 + varS * 0.20, 2.4 + varS * 3.0, undefined, 0);
              } else if (prop === 'bleachedBranch') {
                pushGround('bleachedBranch', 0.42 + varS * 0.30, 1.05 + varS * 0.72);
              } else if (prop === 'thornBush') {
                pushGround('thornBush', 0.74 + varS * 0.68, 1.08 + varS * 0.84);
              } else if (prop === 'stone') {
                pushGround('stone', 0.28 + varS * 0.26, 0.62 + varS * 0.52);
              } else {
                const grassKind = classifySavannaGrass(effectiveDistM, hollowWet, grazeNoise);
                if (grassKind === 'elephantGrass') {
                  pushGround('elephantGrass', 1.55 + varS * 1.15, 1.15 + varS * 0.72);
                } else if (grassKind === 'shortGrazed') {
                  if (varT > 0.36) pushGround('dryTuft', 0.22 + varS * 0.16, 0.58 + varS * 0.36);
                  else pushGround('goldenGrass', 0.24 + varS * 0.16, 0.56 + varS * 0.34);
                } else {
                  if (varT > 0.34) pushGround('redOatGrass', 0.80 + varS * 0.42, 1.08 + varS * 0.68);
                  else if (varT > 0.12) pushGround('goldenGrass', 0.64 + varS * 0.50, 1.14 + varS * 0.72);
                  else pushGround('dryTuft', 0.36 + varS * 0.26, 0.82 + varS * 0.50);
                }
              }
            }
            continue;
          }

          // 2f7. Hot desert (very sparse dry shrubs, camel thorn, pebbles & dry tufts across dunes/gravel plains)
          if (zone === 'hotDesert') {
            const desProb = clamp(0.08 * dScaleClamped, 0.0, 0.14);
            if (groundRoll < desProb) {
              if (varT > 0.72) pushGround('camelThorn', 0.38 + varS * 0.32, 0.66 + varS * 0.46);
              else if (varT > 0.50) pushGround('desertShrub', 0.38 + varS * 0.36, 0.68 + varS * 0.52);
              else if (varT > 0.24) pushGround('stone', 0.22 + varS * 0.24, 0.54 + varS * 0.46);
              else pushGround('dryTuft', 0.26 + varS * 0.22, 0.62 + varS * 0.42);
            }
            continue;
          }

          // 2f8. Tropical rainforest (lush dark wet floor: tropical ferns, lianas, moss, litter)
          if (zone === 'rainforest') {
            const trfProb = clamp(0.84 * dScaleClamped, 0.0, 0.94);
            if (groundRoll < trfProb) {
              if (sample.density > 0.45 && varT > 0.86) pushGround('liana', 2.8 + varS * 2.4, 1.15 + varS * 0.65);
              else if (varT > 0.46) pushGround('tropicalFern', 0.82 + varS * 0.86, 1.24 + varS * 0.96);
              else if (varT > 0.32) pushGround('fernShade', 0.78 + varS * 0.74, 1.16 + varS * 0.88);
              else if (varT > 0.20) pushGround('woodlandMoss', 0.18 + varS * 0.12, 1.15 + varS * 0.85);
              else if (varT > 0.10) pushGround('leafLitter', 0.14 + varS * 0.08, 1.32 + varS * 0.88);
              else pushGround('bush', 1.05 + varS * 0.95, 1.52 + varS * 1.10);
            }
            continue;
          }

          // 3. Living subalpine & alpine flora (strictly gated by zone table)
          if (zone === 'subalpine' || zone === 'alpine') {
            const patchN = fbm2D(wx * 0.022, wz * 0.022, 2, patchSeed + 833);
            const shrubCluster = fbm2D(wx * 0.036, wz * 0.036, 2, patchSeed + 857);
            const flCluster = fbm2D(wx * 0.048, wz * 0.048, 2, patchSeed + 877);
            const rockPenalty = slopeDeg > 28 ? 0.55 : isRock ? 0.72 : 1.0;

            if (zone === 'subalpine') {
              const subProb = clamp((0.68 + shrubCluster * 0.18) * rockPenalty * dScaleClamped, 0.0, 0.88);
              if (groundRoll < subProb) {
                if (shrubCluster > 0.48 && slopeDeg < 29) {
                  if (varT > 0.64) pushGround('juniper', 0.58 + varS * 0.56, 1.35 + varS * 1.15);
                  else if (varT > 0.36) pushGround('heather', 0.34 + varS * 0.28, 0.78 + varS * 0.56);
                  else if (varT > 0.16) pushGround('blueberry', 0.36 + varS * 0.28, 0.80 + varS * 0.58);
                  else if (varT > 0.09) pushGround('deadBranch', 0.28 + varS * 0.18, 0.92 + varS * 0.62);
                  else pushGround('bush', 0.76 + varS * 0.56, 1.18 + varS * 0.86);
                } else if (varT > 0.90) {
                  pushGround('lichenBoulder', 0.44 + varS * 0.52, 0.76 + varS * 0.82);
                } else if (varT > 0.78) {
                  pushGround('alpineMoss', 0.18 + varS * 0.16, 0.68 + varS * 0.54);
                } else if (varT > 0.44) {
                  pushGround('dryTuft', 0.34 + varS * 0.30, 0.68 + varS * 0.52);
                } else {
                  pushGround('grass', 0.32 + varS * 0.26, 0.70 + varS * 0.48);
                }
              }
            } else {
              const alpProb = clamp((0.66 + (1 - slopeDeg / 42) * 0.16) * rockPenalty * dScaleClamped, 0.0, 0.86);
              if (groundRoll < alpProb) {
                if (varT > 0.87) {
                  pushGround('lichenBoulder', 0.42 + varS * 0.58, 0.74 + varS * 0.94);
                } else if (varT > 0.81) {
                  pushGround('stone', 0.28 + varS * 0.30, 0.56 + varS * 0.54);
                } else if (varT > 0.68) {
                  pushGround('alpineMoss', 0.16 + varS * 0.16, 0.66 + varS * 0.56);
                } else if (flCluster > 0.64 && varT > 0.52 && slopeDeg < 24 && season !== 'winter' && snowCov <= 0.08) {
                  const useCool = patchN > 0.52;
                  pushGround(useCool ? 'wildflowerCool' : 'wildflower', 0.26 + varS * 0.20, 0.56 + varS * 0.38);
                } else if (varT > 0.26 || patchN > 0.58) {
                  pushGround('dryTuft', 0.30 + varS * 0.28, 0.66 + varS * 0.48);
                } else {
                  pushGround('grass', 0.28 + varS * 0.24, 0.66 + varS * 0.46);
                }
              }
            }
            continue;
          }

          // 3b. Sparse lowland rock, sand, and dry banks (no cold-only plants in warm low-latitude flats)
          if (zone === 'rock' || zone === 'sand' || isDryBank) {
            const sparseBase = zone === 'sand' ? 0.10 : isDryBank ? 0.14 : 0.18;
            const sparseProb = clamp(sparseBase * dScaleClamped, 0.0, 0.34);
            if (groundRoll < sparseProb) {
              if (varT > 0.52) pushGround('stone', 0.30 + varS * 0.36, 0.58 + varS * 0.62);
              else if (varT > 0.16) pushGround('dryTuft', 0.36 + varS * 0.34, 0.72 + varS * 0.56);
              else if (zone !== 'sand' && slopeDeg < 22) pushGround('grass', 0.34 + varS * 0.26, 0.68 + varS * 0.44);
            }
            continue;
          }

          // 4. Deep forest floor (boreal / pineHeath / mixed / broadleaf):
          //    multi-scale organic guild patches (fern glades, berry/moss mats, shrub thickets,
          //    mushroom drifts, and quiet needle/humus bare gaps) responding to moisture, shade,
          //    slope, temperature, water proximity, and decaying wood.
          if (isForestCore) {
            const clumpN = fbm2D(wx * 0.055, wz * 0.055, 2, patchSeed + 1301);
            const fernPatch = fbm2D(wx * 0.072, wz * 0.072, 2, patchSeed + 1373);
            const mossWoodPatch = fbm2D(wx * 0.084, wz * 0.084, 2, patchSeed + 1427);
            const mushPatch = fbm2D(wx * 0.085, wz * 0.085, 2, patchSeed + 1451);
            const shrubPatch = fbm2D(wx * 0.046, wz * 0.046, 2, patchSeed + 1499);

            const shade01 = clamp((sample.density - 0.40) / 0.55, 0, 1);
            const tempVal = tempNorm ?? clamp(1 - (absLat / 72) * 0.72 - altRatio * 0.48, 0, 1);
            const nearWaterBoost = wDist !== undefined && wDist < 24 ? smoothstep(24, 6, wDist) * 0.16 : 0;
            const effMoist = clamp(moisture + nearWaterBoost, 0, 1);
            const slopeDry = slopeDeg > 14 ? smoothstep(14, 34, slopeDeg) * 0.24 : 0;
            const moistMod = lerp(0.68, 1.16, effMoist) * (1 - slopeDry);

            // Deep closed conifer stands leave occasional quiet bare needle/humus clearings
            const isConiferHeavy = zone === 'boreal' || zone === 'pineHeath';
            const heavyShadeGap = isConiferHeavy && shade01 > 0.60 && clumpN < 0.34 ? 0.32 : 1.0;
            const clearingMod = clumpN < 0.28 ? 0.32 : clumpN > 0.64 ? 1.16 : 0.88;
            const forestProb = clamp(
              (sample.shrubDensity * 0.52 + sample.density * 0.28) *
                clearingMod *
                heavyShadeGap *
                moistMod *
                dScaleClamped,
              0.0,
              0.86,
            );

            // Quiet bare humus/litter spots hold natural fallen litter, bark chips, twigs, or mossy stone
            if (clumpN < 0.28 && groundRoll >= forestProb && groundRoll < forestProb + 0.20) {
              if (varT > 0.72) {
                pushGround('deadBranch', 0.24 + varS * 0.18, 0.90 + varS * 0.70);
              } else if (varT > 0.48) {
                pushGround('barkDebris', 0.18 + varS * 0.10, 0.92 + varS * 0.62);
              } else if (varT > 0.22) {
                const litterKind: GroundFloraKind =
                  zone === 'broadleaf'
                    ? 'leafLitter'
                    : zone === 'mixed'
                      ? (varU > 0.48 ? 'leafLitter' : 'coniferLitter')
                      : 'coniferLitter';
                pushGround(litterKind, 0.14 + varS * 0.08, 1.35 + varS * 0.95);
              } else if (varT > 0.08) {
                pushGround('woodlandMoss', 0.16 + varS * 0.10, 1.05 + varS * 0.78);
              } else if (zone !== 'pineHeath') {
                pushGround('stone', 0.28 + varS * 0.26, 0.56 + varS * 0.50);
              }
              continue;
            }

            if (sample.shrubDensity > 0.06 && groundRoll < forestProb) {
              const canMush = effMoist >= 0.42 && season !== 'winter' && snowCov <= 0.08;
              const canWoodShelf = effMoist >= 0.42 && snowCov <= 0.08;
              // Dampness & shade smoothly drive mushroom frequency rather than a flat coin flip
              const mushEcoBoost =
                clamp((effMoist - 0.38) * 1.4, 0, 0.72) +
                shade01 * 0.28 +
                (nearWood ? 0.45 : 0) +
                (season === 'autumn' ? 0.22 : season === 'spring' ? -0.10 : 0) -
                (zone === 'pineHeath' ? 0.16 : 0);
              const mushThreshold = clamp(0.72 - mushEcoBoost * 0.22 - (mushPatch - 0.45) * 0.26, 0.46, 0.84);
              const inMushZone = canMush && (nearWood || mushPatch > 0.44 || varT > 0.76);

              if (varT > 0.92 && slopeDeg < 20) {
                const logYaw = ((varS % 1) + 1) % 1 * Math.PI * 2;
                const placedLog = pushGround('fallenLog', 0.30 + varS * 0.24, 2.8 + varS * 3.8, undefined, 0);
                // Damp rotting log invites bracket fungi hugging the log, perimeter mushrooms, and mossy cushion
                if (placedLog && canWoodShelf && varU > 0.12) {
                  const mx = wx + Math.cos(logYaw) * (0.28 + varU * 0.16);
                  const mz = wz - Math.sin(logYaw) * (0.28 + varU * 0.16);
                  const mk = varU > 0.42 ? 'mushroomShelf' : canMush ? pickMushroomKind(varS, true, varU, zone, effMoist, sample.density) : 'mushroomShelf';
                  const mh = 0.27 + varV * 0.18;
                  pushGround(mk, mh, mushroomWidthFor(mk, mh), undefined, 0, mx, mz, true);
                  if (canMush && varV > 0.32 && out.length < maxInstances) {
                    const side = varS > 0.5 ? 1 : -1;
                    const perpDist = 0.42 + varU * 0.32;
                    const along = (varV - 0.5) * 1.25;
                    const cosY = Math.cos(logYaw);
                    const sinY = Math.sin(logYaw);
                    const gx = wx + sinY * along + cosY * side * perpDist;
                    const gz = wz + cosY * along - sinY * side * perpDist;
                    const gKind = pickMushroomKind(varV, false, varS, zone, effMoist, sample.density);
                    const gh = 0.26 + varU * 0.18;
                    pushGround(gKind, gh, mushroomWidthFor(gKind, gh), undefined, 0, gx, gz, true);
                  }
                  if (effMoist >= 0.42 && out.length < maxInstances) {
                    const mx2 = wx - Math.cos(logYaw) * (0.48 + varV * 0.26);
                    const mz2 = wz + Math.sin(logYaw) * (0.48 + varV * 0.26);
                    pushGround('woodlandMoss', 0.18 + varS * 0.10, 1.15 + varU * 0.72, undefined, 0, mx2, mz2, true);
                  }
                }
              } else if (varT > 0.87 && slopeDeg < 25) {
                const placedStump = pushGround('stump', 0.48 + varS * 0.60, 0.52 + varS * 0.46);
                if (placedStump && canWoodShelf && varU > 0.16) {
                  const stumpR = Math.max(0.22, (0.52 + varS * 0.46) * 0.5);
                  const mx = wx + Math.cos(varS * Math.PI * 2) * (stumpR + 0.08);
                  const mz = wz + Math.sin(varS * Math.PI * 2) * (stumpR + 0.08);
                  const mh = 0.26 + varV * 0.16;
                  pushGround('mushroomShelf', mh, mushroomWidthFor('mushroomShelf', mh), undefined, 0, mx, mz, true);
                  if (canMush && varV > 0.44 && out.length < maxInstances) {
                    const ang = (varS + 0.35) * Math.PI * 2;
                    const dist = stumpR + 0.34 + varU * 0.32;
                    const gKind = pickMushroomKind(varU, false, varV, zone, effMoist, sample.density);
                    const gh = 0.25 + varS * 0.16;
                    pushGround(gKind, gh, mushroomWidthFor(gKind, gh), undefined, 0, wx + Math.cos(ang) * dist, wz + Math.sin(ang) * dist, true);
                  }
                }
              } else if (varT > 0.80 || (mossWoodPatch < 0.26 && varU > 0.58 && slopeDeg < 26)) {
                pushGround(varV > 0.42 ? 'deadBranch' : 'barkDebris', 0.24 + varS * 0.18, 0.92 + varS * 0.72);
              } else if (inMushZone && varT > mushThreshold) {
                const mKind = pickMushroomKind(varV, nearWood, varU, zone, effMoist, sample.density);
                const isSingle =
                  mKind === 'mushroomSingle' ||
                  mKind === 'mushroomBrownSingle' ||
                  mKind === 'mushroomChanterelleSingle';
                const mh = isSingle ? 0.28 + varS * 0.20 : mKind === 'mushroomPale' ? 0.34 + varS * 0.22 : 0.30 + varS * 0.22;
                const mw = mushroomWidthFor(mKind, mh);
                const placed = pushGround(mKind, mh, mw);
                // Natural shade mushroom drift: 1-2 companions nearby (mixing singular caps around clusters)
                if (placed && varU > 0.24 && out.length < maxInstances) {
                  const ang = varV * Math.PI * 2;
                  const dist = 0.36 + varS * 0.58;
                  const compKind: GroundFloraKind =
                    mKind === 'mushroom' && varS > 0.40
                      ? 'mushroomSingle'
                      : mKind === 'mushroomBrown' && varS > 0.40
                        ? 'mushroomBrownSingle'
                        : mKind === 'mushroomChanterelle' && varS > 0.40
                          ? 'mushroomChanterelleSingle'
                          : mKind;
                  const ch = mh * (0.76 + varU * 0.30);
                  pushGround(compKind, ch, mushroomWidthFor(compKind, ch), undefined, 0, wx + Math.cos(ang) * dist, wz + Math.sin(ang) * dist);
                }
              } else if (mossWoodPatch > 0.56 && effMoist >= 0.42 && varU > 0.34) {
                // Distinct visible moss cushions on damp forest floor across ALL forest biomes
                pushGround('woodlandMoss', 0.16 + varS * 0.12, 1.05 + varS * 0.88);
              } else if (
                (zone === 'broadleaf' && varV > 0.68) ||
                (zone === 'mixed' && varV > 0.72) ||
                ((zone === 'boreal' || zone === 'pineHeath') && varV > 0.66)
              ) {
                // Visible biome-authentic ground litter patches (leaves vs. needles/cones)
                const litterKind: GroundFloraKind =
                  zone === 'broadleaf'
                    ? 'leafLitter'
                    : zone === 'mixed'
                      ? (varU > 0.48 ? 'leafLitter' : 'coniferLitter')
                      : 'coniferLitter';
                pushGround(litterKind, 0.14 + varS * 0.08, 1.25 + varS * 0.95);
              } else if (zone === 'pineHeath' && (mossWoodPatch > 0.42 || varT > 0.54)) {
                pushGround(varU > 0.44 ? 'heather' : 'blueberry', 0.34 + varS * 0.26, 0.78 + varS * 0.54);
              } else if (zone === 'boreal' && (mossWoodPatch > 0.50 || (tempVal < 0.36 && varT > 0.56)) && varU > 0.40) {
                pushGround(varV > 0.52 ? 'blueberry' : varU > 0.68 ? 'woodlandMoss' : 'alpineMoss', 0.24 + varS * 0.22, 0.78 + varS * 0.58);
              } else if (
                zone !== 'pineHeath' &&
                effMoist >= 0.46 &&
                varV > 0.58 &&
                varT > 0.28 &&
                varT < 0.48
              ) {
                pushGround('woodlandClover', 0.28 + varS * 0.20, 0.78 + varS * 0.50);
              } else if (
                (fernPatch > 0.44 && effMoist >= 0.44 && varT > 0.32) ||
                (zone !== 'pineHeath' && varT > 0.44)
              ) {
                const useShadeFern = zone !== 'pineHeath' && (shade01 > 0.48 || effMoist > 0.58) && varU > 0.40;
                const fKind: GroundFloraKind = useShadeFern ? 'fernShade' : 'fern';
                pushGround(fKind, 0.68 + varS * 0.76, 1.08 + varS * 0.98);
              } else if (shrubPatch > 0.60 && varT > 0.08 && varT < 0.30 && slopeDeg < 28) {
                pushGround('bush', 0.92 + varS * 1.15, 1.40 + varS * 1.22);
              } else if (varT > 0.18) {
                const gKind: GroundFloraKind =
                  zone === 'pineHeath' || (effMoist < 0.40 && slopeDeg > 12)
                    ? 'dryTuft'
                    : varU > 0.46
                      ? 'broadGrass'
                      : 'tallGrass';
                pushGround(gKind, 0.52 + varS * 0.48, 0.88 + varS * 0.66);
              } else if (varT > 0.08) {
                pushGround('bush', 0.92 + varS * 1.12, 1.40 + varS * 1.20);
              } else if (varT > 0.03) {
                pushGround('grass', 0.36 + varS * 0.26, 0.76 + varS * 0.52);
              } else {
                pushGround('stone', 0.30 + varS * 0.28, 0.60 + varS * 0.54);
              }

              // Extra clump companion inside lush moist patches (avoids uniform grid feel)
              if (clumpN > 0.52 && effMoist >= 0.40 && varV > 0.42 && out.length < maxInstances) {
                const ang = varU * Math.PI * 2;
                const rad = 0.55 + varS * 0.85;
                const cx = wx + Math.cos(ang) * rad;
                const cz = wz + Math.sin(ang) * rad;
                const compKind: GroundFloraKind =
                  zone === 'pineHeath'
                    ? (varS > 0.68 ? 'coniferLitter' : varS > 0.38 ? 'dryTuft' : 'grass')
                    : varS > 0.76
                      ? 'woodlandMoss'
                      : varS > 0.58
                        ? (zone === 'broadleaf' ? 'leafLitter' : zone === 'mixed' ? (varU > 0.5 ? 'leafLitter' : 'coniferLitter') : 'coniferLitter')
                        : fernPatch > 0.56 && varS > 0.42
                          ? 'fernShade'
                          : varS > 0.34
                            ? 'broadGrass'
                            : 'woodlandClover';
                const compH =
                  compKind === 'leafLitter' || compKind === 'coniferLitter'
                    ? 0.14 + varU * 0.08
                    : compKind === 'woodlandMoss'
                      ? 0.16 + varU * 0.10
                      : compKind === 'woodlandClover'
                        ? 0.26 + varU * 0.18
                        : 0.34 + varU * 0.36;
                const compW =
                  compKind === 'leafLitter' || compKind === 'coniferLitter'
                    ? 1.25 + varU * 0.85
                    : compKind === 'woodlandMoss'
                      ? 0.98 + varU * 0.72
                      : 0.68 + varU * 0.50;
                pushGround(compKind, compH, compW, undefined, 0, cx, cz);
              }
            }
            continue;
          }

          // 5. Forest edge blend: irregular shrub thickets, saplings, ferns, tall grass, stones & edge wildflowers
          if (isForestEdge) {
            const edgeClump = fbm2D(wx * 0.052, wz * 0.052, 2, patchSeed + 1559);
            const edgeMod = edgeClump < 0.28 ? 0.58 : edgeClump > 0.62 ? 1.14 : 0.94;
            const edgeProb = clamp(
              (0.54 + sample.shrubDensity * 0.28) * edgeMod * lerp(0.76, 1.12, moisture) * dScaleClamped,
              0.0,
              0.88,
            );
            if (groundRoll < edgeProb) {
              const flCluster = fbm2D(wx * 0.045, wz * 0.045, 2, patchSeed + 419);
              const flKind = fbm2D(wx * 0.018, wz * 0.018, 2, patchSeed + 613);
              if (!suppressWarmSapling && varT > 0.90 && slopeDeg < 24 && sample.species !== SPECIES_NONE) {
                pushGround('sapling', 1.85 + varS * 1.95, 1.15 + varS * 0.95, sample.species);
              } else if (varT > 0.72 || (edgeClump > 0.68 && varT > 0.56)) {
                pushGround('bush', 0.96 + varS * 1.12, 1.45 + varS * 1.22);
              } else if (varT > 0.56 && moisture >= 0.42) {
                pushGround('fern', 0.70 + varS * 0.58, 1.08 + varS * 0.84);
              } else if (flCluster > 0.65 && varT > 0.42 && season !== 'winter' && snowCov <= 0.08) {
                const useCool = flKind > 0.54;
                pushGround(useCool ? 'wildflowerCool' : 'wildflower', 0.42 + varS * 0.30, 0.80 + varS * 0.52);
              } else if (varT > 0.16 && moisture >= 0.34) {
                pushGround('tallGrass', 0.66 + varS * 0.52, 0.98 + varS * 0.74);
              } else if (varT > 0.07) {
                pushGround(moisture < 0.32 ? 'dryTuft' : 'grass', 0.40 + varS * 0.32, 0.82 + varS * 0.56);
              } else {
                pushGround('stone', 0.30 + varS * 0.28, 0.60 + varS * 0.52);
              }
            }
            // Feather meadow grass smoothly into forest edge so no bald corridor appears beside trees
            if (snowCov <= 0.08 && slopeDeg < 30 && (wDist === undefined || wDist >= 2.2) && out.length < maxInstances - 2) {
              const edgeFade = 1.0 - smoothstep(0.18, 0.44, sample.density);
              const edgeSatCount = edgeFade > 0.55 ? 1 : 0;
              const edgeShade = clamp(sample.density, 0, 1);
              for (let ei = 0; ei < edgeSatCount; ei++) {
                if (out.length >= maxInstances) break;
                const exSeed = seedBase + 211 + ei * 41;
                const rKeep = hash2D(hx, hz, exSeed + 9);
                if (rKeep > 0.35 + edgeFade * 0.60) continue;
                const rAngle = hash2D(hx, hz, exSeed) * Math.PI * 2;
                const rDist = (0.35 + hash2D(hx, hz, exSeed + 5) * 1.15) * step;
                const rOffX = Math.cos(rAngle) * rDist;
                const rOffZ = Math.sin(rAngle) * rDist;
                const rKind = hash2D(hx, hz, exSeed + 11);
                const rSize = hash2D(hx, hz, exSeed + 19);
                const eKind: GroundFloraKind =
                  rKind > 0.72 && moisture >= 0.36
                    ? 'tallGrass'
                    : rKind > 0.30
                      ? 'grass'
                      : 'broadGrass';
                out.push({
                  wx: wx + rOffX,
                  wz: wz + rOffZ,
                  species: SPECIES_NONE,
                  heightM: (eKind === 'tallGrass' ? 0.52 : 0.38) + rSize * 0.28,
                  widthM: (eKind === 'tallGrass' ? 1.38 : 1.32) + rSize * 0.62,
                  trunkRadiusM: 0,
                  yaw: hash2D(hx, hz, exSeed + 23) * Math.PI * 2,
                  isUndergrowth: true,
                  groundKind: eKind,
                  biomeZone: zone,
                  shade: edgeShade,
                  moisture,
                  altRatio,
                  snowCov,
                });
              }
            }
            continue;
          }

          // 6. Open meadows & clearings (BIOME_GRASS / open soil): organic short grass, tall-grass patches,
          //    clustered 1-2 colour muted flowers, dry tufts, occasional shrubs & mossy stones
          const tallPatch = fbm2D(wx * 0.036, wz * 0.036, 2, patchSeed + 211);
          const flCluster = fbm2D(wx * 0.044, wz * 0.044, 2, patchSeed + 419);
          const flKind = fbm2D(wx * 0.018, wz * 0.018, 2, patchSeed + 613);
          const meadowGap = fbm2D(wx * 0.055, wz * 0.055, 2, patchSeed + 1607);
          const dryBias = clamp(
            (0.50 - moisture) * 0.85 +
              Math.max(0, altRatio - 0.55) * 0.65 +
              Math.max(0, slopeDeg - 14) * 0.014 +
              (isSoil ? 0.30 : 0),
            0,
            0.64,
          );

          // Smooth organic probability ramp instead of sharp square gap thresholds
          const gapFeather = smoothstep(0.14, 0.54, meadowGap);
          const meadowBase = isSoil ? 0.34 : 0.52 + gapFeather * 0.44;
          const meadowProb = clamp(meadowBase * dScaleClamped, 0.0, 0.96);
          if (groundRoll < meadowProb) {
            if (flCluster > 0.60 && !isSoil && varT > 0.42 && varT < 0.86 && season !== 'winter' && snowCov <= 0.08) {
              const useCool = flKind > 0.56 || (flKind > 0.48 && varU > 0.5);
              pushGround(useCool ? 'wildflowerCool' : 'wildflower', 0.42 + varS * 0.28, 1.18 + varS * 0.66);
            } else if (varT > 0.968) {
              pushGround('stone', 0.28 + varS * 0.26, 0.62 + varS * 0.52);
            } else if (varT > 0.925 && !isSoil) {
              pushGround('bush', 0.82 + varS * 0.82, 1.25 + varS * 1.05);
            } else if (varT < dryBias * 0.32 || (dryBias > 0.50 && varU > 0.72)) {
              pushGround('dryTuft', 0.42 + varS * 0.34, 1.18 + varS * 0.66);
            } else if (tallPatch > 0.50 && moisture >= 0.34 && varT > 0.24) {
              pushGround('tallGrass', 0.62 + varS * 0.44, 1.44 + varS * 0.78);
            } else {
              pushGround('grass', 0.40 + varS * 0.30, 1.32 + varS * 0.74);
            }

            // Organic polar-scattered satellite meadow tufts break up any underlying cell grid
            const budgetFrac = out.length / Math.max(1, maxInstances);
            if (!isSoil && snowCov <= 0.08 && slopeDeg < 30 && budgetFrac < 0.90 && (wDist === undefined || wDist >= 2.2)) {
              const extraProb = gapFeather * 0.85;
              const extraCount = budgetFrac > 0.72 || extraProb < 0.35 ? 0 : extraProb > 0.72 ? 2 : 1;
              const meadowShade = clamp(sample.density, 0, 1);
              for (let ei = 0; ei < extraCount; ei++) {
                if (out.length >= maxInstances) break;
                const exSeed = seedBase + 131 + ei * 37;
                const rAngle = hash2D(hx, hz, exSeed) * Math.PI * 2;
                const rDist = (0.32 + hash2D(hx, hz, exSeed + 5) * 1.28) * step;
                const rOffX = Math.cos(rAngle) * rDist;
                const rOffZ = Math.sin(rAngle) * rDist;
                const rKind = hash2D(hx, hz, exSeed + 11);
                const rSize = hash2D(hx, hz, exSeed + 19);
                const exX = wx + rOffX;
                const exZ = wz + rOffZ;
                let eKind: GroundFloraKind;
                let eH: number;
                let eW: number;
                if (flCluster > 0.62 && rKind > 0.80 && season !== 'winter') {
                  eKind = flKind > 0.56 ? 'wildflowerCool' : 'wildflower';
                  eH = 0.38 + rSize * 0.26;
                  eW = 1.12 + rSize * 0.60;
                } else if (tallPatch > 0.48 && rKind > 0.56 && moisture >= 0.34) {
                  eKind = 'tallGrass';
                  eH = 0.54 + rSize * 0.38;
                  eW = 1.42 + rSize * 0.74;
                } else if (rKind > 0.22) {
                  eKind = 'grass';
                  eH = 0.40 + rSize * 0.28;
                  eW = 1.36 + rSize * 0.72;
                } else {
                  eKind = 'broadGrass';
                  eH = 0.40 + rSize * 0.26;
                  eW = 1.36 + rSize * 0.68;
                }
                out.push({
                  wx: exX,
                  wz: exZ,
                  species: SPECIES_NONE,
                  heightM: eH,
                  widthM: eW,
                  trunkRadiusM: 0,
                  yaw: hash2D(hx, hz, exSeed + 23) * Math.PI * 2,
                  isUndergrowth: true,
                  groundKind: eKind,
                  biomeZone: zone,
                  shade: meadowShade,
                  moisture,
                  altRatio,
                  snowCov,
                });
              }
            }
          }
        }
        continue;
      }

      const varA = hash2D(hx, hz, seedBase + 11);
      const varB = hash2D(hx, hz, seedBase + 13);
      const varC = hash2D(hx, hz, seedBase + 31);
      const varD = hash2D(hx, hz, seedBase + 71);
      const yaw = varA * Math.PI * 2;

      // Coherent sub-stand grove noise + independent autumn/dead/age rolls
      const groveN = fbm2D(wx * 0.011, wz * 0.011, 2, seedBase + 193);
      let instSpecies: ForestSpeciesCode = sample.species;
      if (band === 'near') {
        const deadChance = sample.density > 0.62 ? 0.055 : sample.density > 0.28 ? 0.026 : 0.012;
        if (varD < deadChance && sample.species !== SPECIES_DWARF_PINE) {
          instSpecies = SPECIES_DEAD_TREE;
        } else if (sample.species === SPECIES_BROADLEAF) {
          if (sample.density > 0.62 && varD > 0.945) instSpecies = SPECIES_OLD_OAK;
          else if (groveN < 0.36) instSpecies = varC > 0.42 ? SPECIES_BEECH : SPECIES_MAPLE;
          else if (groveN > 0.72) instSpecies = varC > 0.56 ? SPECIES_ASPEN : SPECIES_MAPLE;
          else instSpecies = varD > 0.76 ? SPECIES_AUTUMN_BROADLEAF : SPECIES_BROADLEAF;
        } else if (sample.species === SPECIES_CONIFER) {
          if (groveN > 0.76 && varC > 0.35) instSpecies = SPECIES_LARCH;
          else if (groveN < 0.28 && (sample.waterDistM ?? 999) > 12) instSpecies = SPECIES_PINE;
        } else if (sample.species === SPECIES_WILLOW) {
          if (varC > 0.54) instSpecies = SPECIES_ALDER;
        } else if (sample.species === SPECIES_BIRCH && varC > 0.68) {
          instSpecies = SPECIES_ASPEN;
        }
      }

      if (band === 'mid') {
        const clumpH = sample.heightM * (0.95 + varB * 0.45);
        const clumpW = clumpH * (1.25 + varA * 0.45);
        out.push({
          wx,
          wz,
          species: instSpecies,
          heightM: clumpH,
          widthM: clumpW,
          trunkRadiusM: 0,
          yaw,
          isUndergrowth: false,
        });
      } else {
        const treeH =
          instSpecies === SPECIES_OLD_OAK
            ? clamp(sample.heightM * (1.02 + varB * 0.26), 14.0, 28.0)
            : sample.heightM * (0.64 + varB * 0.62);
        const ageStage = classifyTreeAgeStage(instSpecies, treeH);
        const widthRatio = getSpeciesBaseWidthRatio(instSpecies);
        const treeW = treeH * widthRatio * ageWidthMultiplierForSpecies(instSpecies, ageStage, varA);
        const trunkRadiusM = isRegionalSpecies(instSpecies)
          ? regionalSpeciesTrunkRadius(instSpecies, treeH)
          : instSpecies === SPECIES_DWARF_PINE
          ? 0.16
          : instSpecies === SPECIES_OLD_OAK
            ? clamp(treeH * 0.036, 0.52, 0.96)
            : instSpecies === SPECIES_DEAD_TREE || instSpecies === SPECIES_MTN_DEAD_CONIFER
              ? clamp(treeH * 0.018, 0.18, 0.45)
              : instSpecies === SPECIES_ASPEN || instSpecies === SPECIES_BIRCH
                ? clamp(treeH * 0.018, 0.18, 0.44)
                : clamp(treeH * 0.022, 0.22, 0.62);

        out.push({
          wx,
          wz,
          species: instSpecies,
          heightM: treeH,
          widthM: treeW,
          trunkRadiusM,
          yaw,
          isUndergrowth: false,
        });

        // Forest-floor undergrowth tucked near trunks (gated through BIOME_FLORA_TABLE)
        if (sample.shrubDensity > 0.20 && varB > 0.46 && out.length < maxInstances) {
          const sCov = sample.snowCoverage ?? 0;
          const sDeep = sample.snowDeep ?? 0;
          const sMoist = sample.moisture ?? clamp(0.48 + sample.density * 0.22, 0, 1);
          const sSeason: SeasonId = sample.season ?? 'summer';
          const snowSw = sDeep > 0.25 || (sCov > 0.10 && varA < smoothstep(0.10, 0.58, sCov));
          const treeZone = resolveGroundBiomeZone({
            forestType: sample.forestType,
            biomeCode: biome,
            bankCode: sample.bankCode,
            bankWeight: sample.bankWeight,
            waterDistM: wDist,
            density: sample.density,
            moisture: sMoist,
            altRatio: sample.altRatio ?? 0.25,
            slopeDeg: sample.slopeDeg ?? 0,
            snowCoverage: sCov,
            snowDeep: sDeep,
            absLat: sample.absLat,
            tempNorm: sample.tempNorm,
            valley: sample.valley,
            snowSwitch: snowSw,
          });
          let gk: GroundFloraKind;
          let gh: number;
          let gw: number;
          const treeMushPatch = fbm2D(wx * 0.085, wz * 0.085, 2, patchSeed + 1451);
          const nearW = wDist !== undefined && wDist < 24 ? smoothstep(24, 6, wDist) * 0.14 : 0;
          const effMoistTree = clamp(sMoist + nearW, 0, 1);
          const regFloor = params.regionalIdentity?.floorAffinity;
          const pnwFloor = (params.regionalIdentity?.weights.pacificNorthwest ?? 0) > 0.35;
          const alpineFloor = (params.regionalIdentity?.weights.alpineSubalpine ?? 0) > 0.35 || treeZone === 'alpine';
          if (treeZone === 'snow') {
            if (varC > 0.72) {
              gk = 'snowStone';
              gh = 0.34 + varA * 0.36;
              gw = 0.65 + varA * 0.62;
            } else if (varC > 0.42) {
              gk = 'snowBush';
              gh = 0.74 + varA * 0.58;
              gw = 1.15 + varA * 0.85;
            } else if (varC > 0.18) {
              gk = 'frozenSeedHead';
              gh = 0.42 + varA * 0.32;
              gw = 0.64 + varA * 0.40;
            } else {
              gk = 'frostedGrass';
              gh = 0.30 + varA * 0.24;
              gw = 0.62 + varA * 0.42;
            }
          } else if (pnwFloor && effMoistTree >= 0.40 && varC > 0.34) {
            // Pacific Northwest coastal conifer floor: deep moss carpets, lush shade ferns, needle litter & decaying wood
            gk =
              varA > 0.68
                ? 'woodlandMoss'
                : varA > 0.42
                  ? 'fernShade'
                  : varA > 0.22
                    ? 'coniferLitter'
                    : varA > 0.10
                      ? 'fern'
                      : 'deadBranch';
            gh =
              gk === 'coniferLitter'
                ? 0.14 + varA * 0.08
                : gk === 'woodlandMoss'
                  ? 0.18 + varA * 0.10
                  : gk === 'deadBranch'
                    ? 0.24 + varA * 0.16
                    : 0.92 + varA * 0.94;
            gw =
              gk === 'coniferLitter'
                ? 1.44 + varA * 0.82
                : gk === 'woodlandMoss'
                  ? 1.24 + varA * 0.72
                  : gk === 'deadBranch'
                    ? 0.96 + varA * 0.68
                    : 1.32 + varA * 1.08;
          } else if (alpineFloor && varC > 0.44) {
            // Alpine & subalpine understory: low juniper, alpine moss cushions, lichen boulders & hardy heather
            gk = varA > 0.68 ? 'alpineMoss' : varA > 0.42 ? 'juniper' : varA > 0.20 ? 'lichenBoulder' : 'heather';
            gh = gk === 'alpineMoss' ? 0.18 + varA * 0.08 : gk === 'juniper' ? 0.42 + varA * 0.28 : 0.34 + varA * 0.24;
            gw = gk === 'alpineMoss' ? 1.10 + varA * 0.62 : 0.86 + varA * 0.54;
          } else if (
            sample.density > 0.48 &&
            effMoistTree >= 0.42 &&
            sSeason !== 'winter' &&
            (treeMushPatch > 0.46 || sample.nearRottingWood) &&
            varC > 0.66
          ) {
            // Ecological mushroom guild at shaded damp tree bases (mycorrhizal pairing)
            const mRoll = varA;
            const singleTreeM = varB > 0.66;
            const wFly = treeZone === 'boreal' || treeZone === 'pineHeath' ? 0.28 : 0.16;
            const wBrown = sample.nearRottingWood ? 0.36 : 0.26;
            const wChant = effMoistTree > 0.54 && treeZone !== 'pineHeath' ? 0.22 : 0.10;
            const wPale = treeZone === 'broadleaf' || treeZone === 'mixed' ? 0.18 : 0.10;
            const wFlat = 0.14;
            const wHoney = sample.nearRottingWood ? 0.26 : 0.14;
            const mSum = wFly + wBrown + wChant + wPale + wFlat + wHoney;
            let mPick = mRoll * mSum;
            if (mPick < wFly) {
              gk = singleTreeM ? 'mushroomSingle' : 'mushroom';
            } else if ((mPick -= wFly) < wBrown) {
              gk = singleTreeM ? 'mushroomBrownSingle' : 'mushroomBrown';
            } else if ((mPick -= wBrown) < wChant) {
              gk = singleTreeM ? 'mushroomChanterelleSingle' : 'mushroomChanterelle';
            } else if ((mPick -= wChant) < wPale) {
              gk = 'mushroomPale';
            } else if ((mPick -= wPale) < wFlat) {
              gk = 'mushroomFlat';
            } else {
              gk = 'mushroomHoney';
            }
            gh = singleTreeM ? 0.28 + varA * 0.18 : gk === 'mushroomPale' ? 0.34 + varA * 0.20 : 0.30 + varA * 0.20;
            gw = gh * (gk === 'mushroomFlat' ? 1.16 : gk === 'mushroomPale' ? 0.78 : singleTreeM ? 0.88 : 1.05);
          } else if (treeZone === 'pineHeath' && varC > 0.48) {
            gk = varA > 0.70 ? 'coniferLitter' : varA > 0.42 ? 'heather' : 'blueberry';
            gh = gk === 'coniferLitter' ? 0.14 + varA * 0.08 : 0.32 + varA * 0.24;
            gw = gk === 'coniferLitter' ? 1.35 + varA * 0.75 : 0.74 + varA * 0.50;
          } else if (treeZone === 'boreal' && varC > (regFloor && regFloor.ericaceous > 1.3 ? 0.56 : 0.66)) {
            // Visible moss cushions, needle/cone beds, bark debris, blueberry/heather, and fallen twigs around boreal trunks
            gk = varA > 0.74 ? 'coniferLitter' : varA > 0.50 ? 'woodlandMoss' : varA > 0.34 && regFloor && regFloor.ericaceous > 1.3 ? 'blueberry' : varA > 0.18 ? 'deadBranch' : 'alpineMoss';
            gh = gk === 'coniferLitter' ? 0.14 + varA * 0.08 : gk === 'woodlandMoss' ? 0.18 + varA * 0.10 : 0.26 + varA * 0.18;
            gw = gk === 'coniferLitter' ? 1.38 + varA * 0.82 : gk === 'woodlandMoss' ? 1.12 + varA * 0.68 : 0.86 + varA * 0.58;
          } else if (treeZone === 'wetland' && varC > 0.32) {
            gk = varA > 0.66 ? 'sedge' : varA > 0.38 ? 'woodlandMoss' : varA > 0.18 ? 'reed' : 'broadGrass';
            gh = gk === 'reed' ? 1.05 + varA * 0.85 : gk === 'woodlandMoss' ? 0.18 + varA * 0.10 : 0.56 + varA * 0.44;
            gw = gk === 'woodlandMoss' ? 1.15 + varA * 0.72 : 0.88 + varA * 0.62;
          } else if ((treeZone === 'broadleaf' || treeZone === 'mixed') && varC > 0.70) {
            gk = varA > 0.56 ? (treeZone === 'mixed' && varB > 0.58 ? 'coniferLitter' : 'leafLitter') : varA > 0.26 ? 'woodlandMoss' : 'woodlandClover';
            gh = gk === 'leafLitter' || gk === 'coniferLitter' ? 0.14 + varA * 0.08 : gk === 'woodlandMoss' ? 0.18 + varA * 0.10 : 0.28 + varA * 0.16;
            gw = gk === 'leafLitter' || gk === 'coniferLitter' ? 1.42 + varA * 0.86 : gk === 'woodlandMoss' ? 1.14 + varA * 0.68 : 0.80 + varA * 0.46;
          } else if (varC > 0.66) {
            gk = treeZone === 'pineHeath' ? 'dryTuft' : 'broadGrass';
            gh = 0.54 + varA * 0.44;
            gw = 0.88 + varA * 0.70;
          } else if (varC > 0.46) {
            gk = treeZone === 'pineHeath' ? 'grass' : 'tallGrass';
            gh = 0.68 + varA * 0.56;
            gw = 1.02 + varA * 0.82;
          } else if (varC < 0.22) {
            gk = 'bush';
            gh = 1.10 + varA * 1.15;
            gw = 1.60 + varA * 1.25;
          } else if (varC < 0.36 && effMoistTree >= 0.44) {
            gk = 'fernShade';
            gh = 0.86 + varA * 0.88;
            gw = 1.28 + varA * 1.02;
          } else {
            gk = effMoistTree >= 0.42 ? 'fern' : 'grass';
            gh = effMoistTree >= 0.42 ? 0.92 + varA * 1.0 : 0.42 + varA * 0.32;
            gw = effMoistTree >= 0.42 ? 1.32 + varA * 1.12 : 0.82 + varA * 0.54;
          }
          const tCtx = {
            season: sSeason,
            moisture: sMoist,
            density: sample.density,
            altRatio: sample.altRatio ?? 0.25,
            absLat: sample.absLat,
            tempNorm: sample.tempNorm,
            snowCoverage: sCov,
            snowDeep: sDeep,
            nearRottingWood: sample.nearRottingWood,
            isExcluded: sample.isExcluded,
          };
          if (isFloraAllowedInZone(gk, treeZone, tCtx)) {
            out.push({
              wx: wx + (jx - 0.5) * 1.6,
              wz: wz + (jz - 0.5) * 1.6,
              species: sample.species,
              heightM: gh,
              widthM: gw,
              trunkRadiusM: 0,
              yaw: (yaw + 1.1) % (Math.PI * 2),
              isUndergrowth: true,
              groundKind: gk,
              biomeZone: treeZone,
            });
          }
        }
      }
    }
  }

  return out;
}
