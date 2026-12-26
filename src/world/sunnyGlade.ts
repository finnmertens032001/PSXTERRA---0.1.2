/**
 * Pure Sunny Glade biome logic, Golden Hour curve, rare site generation,
 * and biome teleport targeting. ZERO Three.js or DOM imports.
 */

import { clamp, lerp, smoothstep } from '../core/math';
import { hash2D } from '../core/noise';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_WATER,
  type BiomeCode,
} from '../terrain/mapTypes';
import {
  computeBiomeScaleFactor,
  computeIrregularGladeNormDist,
  FOREST_TYPE_ALPINE,
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_MEDITERRANEAN,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_TYPE_NONE,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_RAINFOREST,
  FOREST_TYPE_RIPARIAN,
  FOREST_TYPE_SAVANNA,
  FOREST_TYPE_SUNNY_GLADE,
  FOREST_TYPE_WETLAND,
  type ForestTypeCode,
} from './biomeEcology';
import { MEDITERRANEAN_SWATCH_HEX } from './mediterraneanData';
import {
  HOT_DESERT_SWATCH_HEX,
  OLIVE_GROVE_SWATCH_HEX,
  ORANGE_GROVE_SWATCH_HEX,
  PALM_COAST_SWATCH_HEX,
  RAINFOREST_SWATCH_HEX,
  SAVANNA_SWATCH_HEX,
} from './warmBiomeData';
import { computeCelestialState } from './celestial';
import { estimateClimateWeights } from './climate';
import {
  TROPICAL_BACK_BEACH_MAX_M,
  TROPICAL_LOWLAND_MAX_ELEV_M,
} from './tropicalParadiseBiome';
import {
  PARADISE_BEACH_SWATCH_HEX,
  PARADISE_GROVE_SWATCH_HEX,
  RAINFOREST_VALLEY_SWATCH_HEX,
} from './tropicalParadiseFlora';

export const MAX_ACTIVE_GLADES = 4;

export interface SunnyGladeSite {
  id: number;
  cx: number;
  cz: number;
  radiusM: number;
  /** Elongation ratio (1.0 = circle, >1.0 = organic meadow oval) */
  aspect: number;
  angle: number;
  /** True if spawned organically as a rare site; false if forced for teleport fallback */
  organic: boolean;
}

export interface SunnyGladeSample {
  /** 0..1 inside the open sunny meadow clearing */
  clearing: number;
  /** 0..1 along the framing forest rim / golden leaf edge */
  rim: number;
  /** 0..1 combined aura strength (1 inside clearing, smooth falloff outside framing trees) */
  aura: number;
  /** Closest active glade site, if within range */
  site: SunnyGladeSite | null;
}

/**
 * Returns 0..1 Golden Hour activation factor based on real solar elevation angle.
 * - Strictly 0 during midday (sun >= 22°), twilight below horizon (sun <= -2°), and night.
 * - Peaks at 1.0 during Golden Hour (sun ~3°..13°, both sunrise and sunset every day).
 */
export function computeGoldenHourFactor(sunElevationDeg: number): number {
  if (!Number.isFinite(sunElevationDeg)) return 0;
  const rise = smoothstep(-2.0, 3.0, sunElevationDeg);
  const fall = 1.0 - smoothstep(13.0, 22.0, sunElevationDeg);
  return clamp(rise * fall, 0, 1);
}

/**
 * Finds the exact local clock hour today closest to peak Golden Hour (~9° sun elevation).
 * Defaults to evening (afternoon) golden hour for maximum warm nostalgia, or morning if preferEvening = false.
 */
export function findGoldenHourHour(
  latDeg: number,
  lonDeg: number,
  date: Date,
  preferEvening = true,
  targetElevDeg = 9.0,
): number {
  const startH = preferEvening ? 12.0 : 0.0;
  const endH = preferEvening ? 23.75 : 12.0;
  let bestH = preferEvening ? 17.5 : 7.0;
  let bestErr = Infinity;

  for (let h = startH; h <= endH; h += 0.25) {
    const cel = computeCelestialState(latDeg, lonDeg, date, h);
    const err = Math.abs(cel.sunElevationDeg - targetElevDeg);
    if (err < bestErr) {
      bestErr = err;
      bestH = h;
    }
  }
  // Refine with small step around best coarse hour
  const refineStart = Math.max(startH, bestH - 0.35);
  const refineEnd = Math.min(endH, bestH + 0.35);
  for (let h = refineStart; h <= refineEnd; h += 0.02) {
    const cel = computeCelestialState(latDeg, lonDeg, date, h);
    const err = Math.abs(cel.sunElevationDeg - targetElevDeg);
    if (err < bestErr) {
      bestErr = err;
      bestH = h;
    }
  }
  return bestH;
}

/**
 * Normalized elliptical distance from glade center with domain-warped organic irregularity.
 * < 1.0 is inside the open clearing; 1.0..1.45 is the framing forest rim.
 */
export function computeGladeNormDist(wx: number, wz: number, site: SunnyGladeSite): number {
  return computeIrregularGladeNormDist(wx, wz, site);
}

/**
 * Evaluates clearing, forest-rim leaf bed, and overall aura strength across active glades.
 */
export function sampleSunnyGladeBlend(
  wx: number,
  wz: number,
  sites: ReadonlyArray<SunnyGladeSite>,
): SunnyGladeSample {
  let bestClearing = 0;
  let bestRim = 0;
  let bestAura = 0;
  let bestSite: SunnyGladeSite | null = null;

  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    const nd = computeGladeNormDist(wx, wz, s);
    if (nd > 2.2) continue;

    // Wide flat-topped clearing floor fading gently at the framing trees
    const clearing = 1.0 - smoothstep(0.66, 1.08, nd);
    // Warm amber leaf-litter & sun-dappled ring right under the framing tree trunks
    const rimIn = smoothstep(0.58, 0.92, nd);
    const rimOut = 1.0 - smoothstep(1.06, 1.48, nd);
    const rim = rimIn * rimOut;
    // Calming golden aura felt throughout the clearing and just inside the surrounding trees
    const aura = 1.0 - smoothstep(0.85, 1.95, nd);

    if (aura > bestAura) {
      bestAura = aura;
      bestSite = s;
    }
    if (clearing > bestClearing) bestClearing = clearing;
    if (rim > bestRim) bestRim = rim;
  }

  return { clearing: bestClearing, rim: bestRim, aura: bestAura, site: bestSite };
}

export interface FindGladeSitesOptions {
  halfM: number;
  seedLat: number;
  seedLon: number;
  treeLineM: number;
  getHeight: (x: number, z: number) => number | null;
  getWaterDistM: (x: number, z: number) => number;
  getSlopeDeg: (x: number, z: number) => number;
  isForestOrGrass?: (x: number, z: number) => boolean;
  /** Returns true if snow covers world coordinate (x, z); Sunny Glades never spawn on snow. */
  isSnowy?: (x: number, z: number) => boolean;
  maxSites?: number;
  /** If true and no organic rare glade rolled on this map, guarantees one rare site exists for discovery/teleport */
  ensureOneFallback?: boolean;
}

/**
 * Deterministically places rare Sunny Glade clearings across a map.
 * Rarity rule: ~35% chance on a small 1-2km map, typically 0..2 glades across a 4-7km map.
 */
export function findSunnyGladeSites(opts: FindGladeSitesOptions): SunnyGladeSite[] {
  // Hard cap: at most 1–2 Sunny Glades across the entire map regardless of map size
  const maxSites = Math.min(2, MAX_ACTIVE_GLADES, opts.maxSites ?? 2);
  const seedA = Math.round(opts.seedLat * 1000);
  const seedB = Math.round(opts.seedLon * 1000);
  const margin = Math.min(220, opts.halfM * 0.25);
  const searchHalf = Math.max(40, opts.halfM - margin);
  const sizeKm = (opts.halfM * 2) / 1000;

  // Strictly forbid Sunny Glades on Tropical Palm Paradise maps (even on fallback)
  const baseCw = estimateClimateWeights(opts.seedLat, opts.seedLon, 0.1);
  if (baseCw.tropicalParadise > 0.25) return [];

  // Reduced rarity rate: maximum 1–2 spots per map regardless of map size
  const absLat = Math.abs(opts.seedLat);
  const isColdNorthRegion = absLat >= 58;
  const rarityRoll = hash2D(seedA, seedB, 9403);
  // Very rare in cold/northern biomes (~8% chance, max 1)
  const spawnThreshold = isColdNorthRegion
    ? 0.08
    : clamp(0.18 + sizeKm * 0.03, 0.18, 0.42);
  const targetCount =
    rarityRoll <= spawnThreshold
      ? !isColdNorthRegion && sizeKm >= 5.0 && hash2D(seedA + 13, seedB + 7, 9419) > 0.78
        ? 2
        : 1
      : 0;

  const sites: SunnyGladeSite[] = [];
  const candidates: Array<{ x: number; z: number; score: number; r1: number; r2: number; idx: number }> = [];
  const gridSteps = Math.max(7, Math.min(13, Math.round(sizeKm * 2.5)));

  for (let gz = 0; gz < gridSteps; gz++) {
    for (let gx = 0; gx < gridSteps; gx++) {
      const idx = gz * gridSteps + gx;
      const r1 = hash2D(seedA + gx * 17, seedB + gz * 29, 9431);
      const r2 = hash2D(seedA + gx * 31, seedB + gz * 13, 9443);
      const x = lerp(-searchHalf, searchHalf, (gx + 0.2 + r1 * 0.6) / gridSteps);
      const z = lerp(-searchHalf, searchHalf, (gz + 0.2 + r2 * 0.6) / gridSteps);

      const h = opts.getHeight(x, z);
      if (h === null || h >= opts.treeLineM * 0.84) continue;

      // Sunny Glades belong strictly in temperate forests & mountain/hill sides
      // (plus very rarely cold/northern biomes). Never in deserts, savannas, rainforests, Med lowlands, or Tropical Palm Paradise.
      const altRatio = clamp(h / Math.max(120, opts.treeLineM), 0, 1.2);
      const cw = estimateClimateWeights(opts.seedLat, opts.seedLon, altRatio);
      if (
        cw.hotDesert > 0.08 ||
        cw.savanna > 0.10 ||
        cw.tropicalRainforest > 0.10 ||
        cw.tropicalParadise > 0.10 ||
        cw.mediterranean > 0.35
      ) {
        continue;
      }

      const wDist = opts.getWaterDistM(x, z);
      if (wDist < 34) continue;

      const slope = opts.getSlopeDeg(x, z);
      if (slope > 14.5) continue;

      if (opts.isSnowy) {
        const ring = 48;
        if (
          opts.isSnowy(x, z) ||
          opts.isSnowy(x + ring, z) ||
          opts.isSnowy(x - ring, z) ||
          opts.isSnowy(x, z + ring) ||
          opts.isSnowy(x, z - ring)
        ) {
          continue;
        }
      }

      // Prefer sheltered gentle hollows surrounded by forest/grass rather than bare peaks
      const forestBonus = opts.isForestOrGrass && opts.isForestOrGrass(x, z) ? 1.0 : 0.45;
      const centerPref = 1.0 - clamp(Math.hypot(x, z) / Math.max(100, opts.halfM), 0, 1) * 0.4;
      const score = (14.5 - slope) * 1.4 + forestBonus * 14 + centerPref * 8 + r1 * 6;
      candidates.push({ x, z, score, r1, r2, idx });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const biomeScale = computeBiomeScaleFactor(opts.halfM * 2);
  const minSeparationM = Math.max(320, 640 * biomeScale);

  const tryPlace = (c: { x: number; z: number; r1: number; r2: number; idx: number }, organic: boolean): SunnyGladeSite | null => {
    for (const existing of sites) {
      if (Math.hypot(existing.cx - c.x, existing.cz - c.z) < minSeparationM) return null;
    }
    // Sunny Glade radius: 80-220 m at full scale, scaled down sensibly on 1-2 km maps
    const radiusM = lerp(80, 220, c.r1) * biomeScale;
    const aspect = lerp(1.12, 1.62, c.r2);
    const angle = hash2D(seedA + c.idx, seedB - c.idx, 9473) * Math.PI;
    return {
      id: 1 + sites.length,
      cx: c.x,
      cz: c.z,
      radiusM,
      aspect,
      angle,
      organic,
    };
  };

  for (let i = 0; i < candidates.length && sites.length < Math.min(maxSites, targetCount); i++) {
    const s = tryPlace(candidates[i], true);
    if (s) sites.push(s);
  }

  // Fallback for biome teleport/preview: pick the single calmest flat site if rare roll produced 0
  if (sites.length === 0 && opts.ensureOneFallback && candidates.length > 0) {
    const fallback = tryPlace(candidates[0], false);
    if (fallback) sites.push(fallback);
  }

  return sites;
}

/**
 * Guaranteed Sunny Glade site for streamed world tiles (uses deterministic world seed near origin if none nearby).
 */
export function findStreamedSunnyGladeNear(
  originLat: number,
  originLon: number,
  getHeight: (x: number, z: number) => number | null,
  treeLineM: number,
): SunnyGladeSite | null {
  const sites = findSunnyGladeSites({
    halfM: 1200,
    seedLat: originLat,
    seedLon: originLon,
    treeLineM,
    getHeight,
    getWaterDistM: () => 200,
    getSlopeDeg: (x, z) => {
      const e = 8;
      const hW = getHeight(x - e, z);
      const hE = getHeight(x + e, z);
      const hN = getHeight(x, z - e);
      const hS = getHeight(x, z + e);
      if (hW === null || hE === null || hN === null || hS === null) return 99;
      const gx = (hE - hW) / (2 * e);
      const gz = (hS - hN) / (2 * e);
      return (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
    },
    maxSites: 1,
    ensureOneFallback: true,
  });
  return sites[0] ?? null;
}

export interface FindMountainConiferGladeOptions {
  halfM: number;
  seedLat: number;
  seedLon: number;
  treeLineM: number;
  getHeight: (x: number, z: number) => number | null;
  getWaterDistM: (x: number, z: number) => number;
  getSlopeDeg: (x: number, z: number) => number;
  /** Returns true if (x, z) is inside forest suitable for Mountain Conifer stands (or mountain forest terrain). */
  isMountainForest: (x: number, z: number) => boolean;
  /** Optional exclusion against existing Sunny Glades so clearings never overlap. */
  existingGlades?: ReadonlyArray<SunnyGladeSite>;
}

/**
 * Deterministically places rare irregular glades inside Mountain Conifer Forest:
 * - Target density: ~1–3 glades per 4 km² (scaled proportionally by map area)
 * - Diameter: 60–200 m (radiusM = 30..100)
 * - Irregular domain-warped organic shapes
 * - Strictly on gentle slopes (<= 13°) well below treeline and away from water.
 */
export function findMountainConiferGladeSites(opts: FindMountainConiferGladeOptions): SunnyGladeSite[] {
  const seedA = Math.round(opts.seedLat * 1000) + 173;
  const seedB = Math.round(opts.seedLon * 1000) - 91;
  const sizeKm = (opts.halfM * 2) / 1000;
  const areaKm2 = sizeKm * sizeKm;
  // Rare: ~1–3 glades per 4 km² (0.25..0.75 per km²)
  const densityRoll = hash2D(seedA, seedB, 14207);
  const per4Km2 = lerp(1.0, 3.0, densityRoll);
  const rawTarget = Math.round((areaKm2 / 4.0) * per4Km2);
  const targetCount = Math.max(areaKm2 >= 2.0 ? 1 : 0, Math.min(12, rawTarget));
  if (targetCount === 0) return [];

  const margin = Math.min(180, opts.halfM * 0.16);
  const searchHalf = Math.max(40, opts.halfM - margin);
  const gridSteps = Math.max(9, Math.min(20, Math.round(sizeKm * 4.2)));
  const minElevForMtn = opts.treeLineM * 0.34;
  const maxElevForMtn = opts.treeLineM * 0.90;

  const candidates: Array<{ x: number; z: number; score: number; r1: number; r2: number; idx: number }> = [];
  for (let gz = 0; gz < gridSteps; gz++) {
    for (let gx = 0; gx < gridSteps; gx++) {
      const idx = gz * gridSteps + gx;
      const r1 = hash2D(seedA + gx * 23, seedB + gz * 37, 14221);
      const r2 = hash2D(seedA + gx * 41, seedB + gz * 19, 14243);
      const x = lerp(-searchHalf, searchHalf, (gx + 0.18 + r1 * 0.64) / gridSteps);
      const z = lerp(-searchHalf, searchHalf, (gz + 0.18 + r2 * 0.64) / gridSteps);

      const h = opts.getHeight(x, z);
      if (h === null || !Number.isFinite(h)) continue;
      if (h < minElevForMtn || h >= maxElevForMtn) continue;
      const altRatio = clamp(h / Math.max(120, opts.treeLineM), 0, 1.2);
      const cw = estimateClimateWeights(opts.seedLat, opts.seedLon, altRatio);
      if (cw.hotDesert > 0.08 || cw.savanna > 0.10 || cw.tropicalRainforest > 0.10 || cw.mediterranean > 0.35) {
        continue;
      }
      if (!opts.isMountainForest(x, z)) continue;

      const wDist = opts.getWaterDistM(x, z);
      if (wDist < 36) continue;

      // Gentle slopes ONLY (check center and four nearby ring points so glade sits on calm ground)
      const slopeC = opts.getSlopeDeg(x, z);
      if (slopeC > 13.0) continue;
      const ringD = 28;
      const slopeMax = Math.max(
        slopeC,
        opts.getSlopeDeg(x + ringD, z),
        opts.getSlopeDeg(x - ringD, z),
        opts.getSlopeDeg(x, z + ringD),
        opts.getSlopeDeg(x, z - ringD),
      );
      if (slopeMax > 17.5) continue;

      // Prefer surrounding forest cover in cardinal directions
      let forestNbs = 0;
      if (opts.isMountainForest(x + 48, z)) forestNbs++;
      if (opts.isMountainForest(x - 48, z)) forestNbs++;
      if (opts.isMountainForest(x, z + 48)) forestNbs++;
      if (opts.isMountainForest(x, z - 48)) forestNbs++;
      if (forestNbs < 3) continue;

      const score = (13.0 - slopeC) * 1.8 + forestNbs * 6 + r1 * 7;
      candidates.push({ x, z, score, r1, r2, idx });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const sites: SunnyGladeSite[] = [];
  const existing = opts.existingGlades ?? [];
  const minSepM = 360;

  for (let i = 0; i < candidates.length && sites.length < targetCount; i++) {
    const c = candidates[i];
    // Diameter 60–200 m -> radius 30–100 m
    const radiusM = lerp(32, 92, c.r1);
    const aspect = lerp(1.15, 1.58, c.r2);
    let tooClose = false;
    for (const s of existing) {
      if (Math.hypot(s.cx - c.x, s.cz - c.z) < s.radiusM * s.aspect + radiusM * aspect + 140) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    for (const s of sites) {
      if (Math.hypot(s.cx - c.x, s.cz - c.z) < Math.max(minSepM, s.radiusM + radiusM + 180)) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    sites.push({
      id: 1001 + sites.length,
      cx: c.x,
      cz: c.z,
      radiusM,
      aspect,
      angle: hash2D(seedA + c.idx, seedB - c.idx, 14251) * Math.PI,
      organic: true,
    });
  }

  return sites;
}

export type BiomeTeleportId =
  | 'sunnyGlade'
  | 'meadow'
  | 'dryGrassland'
  | 'shrubland'
  | 'mountainMeadow'
  | 'wetland'
  | 'broadleaf'
  | 'mixed'
  | 'pineHeath'
  | 'mountainConifer'
  | 'boreal'
  | 'alpine'
  | 'mediterranean'
  | 'oliveGrove'
  | 'orangeGrove'
  | 'palmCoast'
  | 'savanna'
  | 'hotDesert'
  | 'rainforest'
  | 'paradiseBeach'
  | 'paradiseGrove'
  | 'rainforestValley'
  | 'riparian'
  | 'shore'
  | 'rock';

export interface BiomeTeleportOption {
  id: BiomeTeleportId;
  label: string;
  subtitle: string;
  swatchHex: string;
  rare?: boolean;
}

export const BIOME_TELEPORT_OPTIONS: ReadonlyArray<BiomeTeleportOption> = [
  {
    id: 'sunnyGlade',
    label: 'Sunny Glade',
    subtitle: 'Rare clearing · transforms at Golden Hour',
    swatchHex: '#d8e068',
    rare: true,
  },
  { id: 'wetland', label: 'Wetland / Marsh', subtitle: 'Damp moss, reeds, alder & willow', swatchHex: '#4c6e48' },
  { id: 'meadow', label: 'Meadow / Clearing', subtitle: 'Open grassy ground', swatchHex: '#849a52' },
  { id: 'dryGrassland', label: 'Dry Grassland', subtitle: 'Sparse tufts, earth & hardy blooms', swatchHex: '#848e4e' },
  { id: 'shrubland', label: 'Heath / Shrubland', subtitle: 'Heather, juniper & blueberry scrub', swatchHex: '#6a6c48' },
  { id: 'mountainMeadow', label: 'Mountain Meadow', subtitle: 'Subalpine turf below the treeline', swatchHex: '#628e5c' },
  { id: 'mediterranean', label: 'Mediterranean Scrub', subtitle: 'Holm oak, umbrella pine, cypress & maquis', swatchHex: MEDITERRANEAN_SWATCH_HEX },
  { id: 'oliveGrove', label: 'Olive Grove', subtitle: 'Gnarled olive trees in rows on red-tan soil', swatchHex: OLIVE_GROVE_SWATCH_HEX },
  { id: 'orangeGrove', label: 'Orange Grove', subtitle: 'Citrus trees with oranges on irrigated soil', swatchHex: ORANGE_GROVE_SWATCH_HEX },
  { id: 'palmCoast', label: 'Palm Coast & Oasis', subtitle: 'Date & fan palms, reeds & warm sand', swatchHex: PALM_COAST_SWATCH_HEX },
  { id: 'savanna', label: 'African Savanna', subtitle: 'Acacia, rare baobab, golden grass & mounds', swatchHex: SAVANNA_SWATCH_HEX },
  { id: 'hotDesert', label: 'Hot Desert', subtitle: 'Dunes, gravel plains & oasis palms', swatchHex: HOT_DESERT_SWATCH_HEX },
  { id: 'rainforest', label: 'Tropical Rainforest', subtitle: 'Tall layered canopy, lianas, palms & ferns', swatchHex: RAINFOREST_SWATCH_HEX },
  { id: 'paradiseBeach', label: 'Paradise Beach', subtitle: 'Golden/black sand, leaning palms & turquoise lagoon', swatchHex: PARADISE_BEACH_SWATCH_HEX },
  { id: 'paradiseGrove', label: 'Paradise Grove', subtitle: 'Coconut groves, bananas, hibiscus & plumeria', swatchHex: PARADISE_GROVE_SWATCH_HEX },
  { id: 'rainforestValley', label: 'Rainforest Valley', subtitle: 'Tree ferns, giant taro, vines & mossy basalt', swatchHex: RAINFOREST_VALLEY_SWATCH_HEX },
  { id: 'broadleaf', label: 'Broadleaf Forest', subtitle: 'Warm oak & birch woods', swatchHex: '#60762e' },
  { id: 'mixed', label: 'Mixed Woods', subtitle: 'Conifer & broadleaf canopy', swatchHex: '#406a34' },
  { id: 'pineHeath', label: 'Dry Pine Heath', subtitle: 'High-trunk sunlit pines', swatchHex: '#4c6638' },
  { id: 'mountainConifer', label: 'Mountain Conifer', subtitle: 'Pure upland spruce & pine forest', swatchHex: '#2f593c' },
  { id: 'boreal', label: 'Boreal Taiga', subtitle: 'Dense spruce & cold slopes', swatchHex: '#2e543a' },
  { id: 'alpine', label: 'Alpine Krummholz', subtitle: 'High treeline dwarf pines', swatchHex: '#486858' },
  { id: 'riparian', label: 'Riparian Fringe', subtitle: 'Willows & reeds by water', swatchHex: '#587e4c' },
  { id: 'shore', label: 'Beach / Shore', subtitle: 'Sand, gravel & water edge', swatchHex: '#c6b27e' },
  { id: 'rock', label: 'Rock / Ridge', subtitle: 'Exposed stone & high view', swatchHex: '#86827c' },
];

export interface BiomeTeleportTarget {
  id: BiomeTeleportId;
  label: string;
  x: number;
  z: number;
  y: number;
  distanceM: number;
  exactMatch: boolean;
  /** Optional suggested view direction toward glade center / open view */
  lookX?: number;
  lookZ?: number;
}

export interface BiomeSearchEnv {
  halfM: number;
  playerX: number;
  playerZ: number;
  glades: ReadonlyArray<SunnyGladeSite>;
  getHeight: (x: number, z: number) => number | null;
  isInWater: (x: number, z: number) => boolean;
  getWaterDistM: (x: number, z: number) => number;
  getBiomeCode?: (x: number, z: number) => BiomeCode;
  getForestType?: (x: number, z: number) => ForestTypeCode;
  getForestDensity?: (x: number, z: number) => number;
  /** Optional [wetland, dryGrassland, shrubland, mountainMeadow] 0..1 surface ecology weights */
  getSurfaceEcology?: (x: number, z: number) => readonly [number, number, number, number] | null;
  /** Optional Tropical Palm Paradise sea-only distance/direction & weight helpers */
  getSeaDistM?: (x: number, z: number) => number;
  getSeaDir?: (x: number, z: number) => readonly [number, number];
  getParadiseWeight?: () => number;
  getSeaLvl?: () => number;
}

function matchesTeleportBiome(
  id: BiomeTeleportId,
  b: BiomeCode | undefined,
  fType: ForestTypeCode,
  fDens: number,
  wDist: number,
  surf: readonly [number, number, number, number] | null,
): boolean {
  const surfWet = surf ? surf[0] : 0;
  const surfDry = surf ? surf[1] : 0;
  const surfHeath = surf ? surf[2] : 0;
  const surfMtn = surf ? surf[3] : 0;
  switch (id) {
    case 'sunnyGlade':
      return fType === FOREST_TYPE_SUNNY_GLADE;
    case 'wetland':
      return (
        fType === FOREST_TYPE_WETLAND ||
        (surfWet >= 0.48 && (b === undefined || b !== BIOME_WATER))
      );
    case 'meadow':
      return (b === undefined || b === BIOME_GRASS) && fType === FOREST_TYPE_NONE && fDens < 0.2 && wDist > 12;
    case 'dryGrassland':
      return (b === undefined || b === BIOME_GRASS) && fType === FOREST_TYPE_NONE && surfDry >= 0.45 && wDist > 8;
    case 'shrubland':
      return (b === undefined || b === BIOME_GRASS) && fType === FOREST_TYPE_NONE && surfHeath >= 0.45 && wDist > 8;
    case 'mountainMeadow':
      return (b === undefined || b === BIOME_GRASS) && fType === FOREST_TYPE_NONE && surfMtn >= 0.45 && wDist > 8;
    case 'broadleaf':
      return fType === FOREST_TYPE_BROADLEAF && fDens > 0.28;
    case 'mixed':
      return fType === FOREST_TYPE_MIXED && fDens > 0.28;
    case 'pineHeath':
      return fType === FOREST_TYPE_PINE_HEATH && fDens > 0.16;
    case 'mountainConifer':
      return fType === FOREST_TYPE_MOUNTAIN_CONIFER && fDens > 0.22;
    case 'boreal':
      return fType === FOREST_TYPE_BOREAL && fDens > 0.22;
    case 'alpine':
      return fType === FOREST_TYPE_ALPINE;
    case 'mediterranean':
      return fType === FOREST_TYPE_MEDITERRANEAN && (b === undefined || b !== BIOME_WATER);
    case 'oliveGrove':
      return fType === FOREST_TYPE_OLIVE_GROVE && (b === undefined || b !== BIOME_WATER);
    case 'orangeGrove':
      return fType === FOREST_TYPE_ORANGE_GROVE && (b === undefined || b !== BIOME_WATER);
    case 'palmCoast':
      return fType === FOREST_TYPE_PALM_COAST && (b === undefined || b !== BIOME_WATER);
    case 'savanna':
      return fType === FOREST_TYPE_SAVANNA && (b === undefined || b !== BIOME_WATER);
    case 'hotDesert':
      return fType === FOREST_TYPE_HOT_DESERT && (b === undefined || b !== BIOME_WATER);
    case 'rainforest':
      return fType === FOREST_TYPE_RAINFOREST && (b === undefined || b !== BIOME_WATER);
    case 'paradiseBeach':
    case 'paradiseGrove':
    case 'rainforestValley':
      return false; // handled by specialized sea/elevation search below
    case 'riparian':
      return fType === FOREST_TYPE_RIPARIAN || (wDist >= 4 && wDist <= 18 && b !== BIOME_WATER);
    case 'shore':
      return wDist >= 1.5 && wDist <= 9.5 && (b === undefined || b !== BIOME_WATER);
    case 'rock':
      return b === BIOME_ROCK || b === BIOME_SAND;
  }
}

/**
 * Finds the best dry, walkable teleport target for any biome id on the active map.
 */
export function findBiomeTeleportTarget(
  id: BiomeTeleportId,
  env: BiomeSearchEnv,
): BiomeTeleportTarget | null {
  const opt = BIOME_TELEPORT_OPTIONS.find((o) => o.id === id);
  const label = opt?.label ?? id;

  // Sunny Glade: spawn just inside the southern/outer edge looking across the sunny meadow
  if (id === 'sunnyGlade' && env.glades.length > 0) {
    let bestSite = env.glades[0];
    let bestD = Infinity;
    for (const s of env.glades) {
      const d = Math.hypot(s.cx - env.playerX, s.cz - env.playerZ);
      if (d < bestD) {
        bestD = d;
        bestSite = s;
      }
    }
    const spawnDist = bestSite.radiusM * 0.56;
    const sx = bestSite.cx - Math.cos(bestSite.angle) * spawnDist;
    const sz = bestSite.cz - Math.sin(bestSite.angle) * spawnDist;
    const y = env.getHeight(sx, sz) ?? env.getHeight(bestSite.cx, bestSite.cz) ?? 0;
    return {
      id,
      label,
      x: sx,
      z: sz,
      y,
      distanceM: Math.hypot(sx - env.playerX, sz - env.playerZ),
      exactMatch: true,
      lookX: bestSite.cx,
      lookZ: bestSite.cz,
    };
  }

  // Tropical Palm Paradise specialized sea-distance & elevation zone search
  if (id === 'paradiseBeach' || id === 'paradiseGrove' || id === 'rainforestValley') {
    const tpW = env.getParadiseWeight ? env.getParadiseWeight() : 0;
    if (tpW <= 0.25) return null;
    const seaLvl = env.getSeaLvl ? env.getSeaLvl() : 0;
    const limitTp = Math.max(40, env.halfM - 28);
    const stepTp = Math.max(18, Math.min(56, env.halfM / 28));
    let bestTp: { x: number; z: number; y: number; dist: number; score: number; lookX?: number; lookZ?: number } | null = null;

    for (let z = -limitTp; z <= limitTp; z += stepTp) {
      for (let x = -limitTp; x <= limitTp; x += stepTp) {
        if (env.isInWater(x, z)) continue;
        const y = env.getHeight(x, z);
        if (y === null || !Number.isFinite(y)) continue;
        const elev = y - seaLvl;
        const seaD = env.getSeaDistM ? env.getSeaDistM(x, z) : Infinity;

        let match = false;
        let idealPenalty = 0;
        if (id === 'paradiseBeach') {
          match = Number.isFinite(seaD) && seaD >= 4 && seaD <= 28 && elev >= 0.3 && elev <= 12;
          idealPenalty = Math.abs(seaD - 12) * 8;
        } else if (id === 'paradiseGrove') {
          match =
            (!Number.isFinite(seaD) || seaD >= TROPICAL_BACK_BEACH_MAX_M * 0.72) &&
            elev >= 3 &&
            elev <= TROPICAL_LOWLAND_MAX_ELEV_M - 10;
          idealPenalty = Math.abs(elev - 38) * 3;
        } else {
          match = elev >= TROPICAL_LOWLAND_MAX_ELEV_M + 10;
          idealPenalty = Math.abs(elev - 220) * 1.5;
        }
        if (!match) continue;

        const dist = Math.hypot(x - env.playerX, z - env.playerZ);
        const tooClosePenalty = dist < 18 ? 4000 : 0;
        const score = dist + idealPenalty + tooClosePenalty;
        if (!bestTp || score < bestTp.score) {
          let lookX: number | undefined;
          let lookZ: number | undefined;
          if (id === 'paradiseBeach' && env.getSeaDir) {
            const [dx, dz] = env.getSeaDir(x, z);
            if (Math.hypot(dx, dz) > 0.1) {
              lookX = x + dx * 45;
              lookZ = z + dz * 45;
            }
          }
          bestTp = { x, z, y, dist, score, lookX, lookZ };
        }
      }
    }

    if (!bestTp) return null;
    return {
      id,
      label,
      x: bestTp.x,
      z: bestTp.z,
      y: bestTp.y,
      distanceM: bestTp.dist,
      exactMatch: true,
      lookX: bestTp.lookX,
      lookZ: bestTp.lookZ,
    };
  }

  const limit = Math.max(40, env.halfM - 32);
  const step = Math.max(24, Math.min(96, env.halfM / 22));
  let best: { x: number; z: number; y: number; dist: number; score: number } | null = null;

  for (let z = -limit; z <= limit; z += step) {
    for (let x = -limit; x <= limit; x += step) {
      if (env.isInWater(x, z)) continue;
      const y = env.getHeight(x, z);
      if (y === null || !Number.isFinite(y)) continue;
      const wDist = env.getWaterDistM(x, z);
      const b = env.getBiomeCode ? env.getBiomeCode(x, z) : undefined;
      const fType = env.getForestType ? env.getForestType(x, z) : FOREST_TYPE_NONE;
      const fDens = env.getForestDensity ? env.getForestDensity(x, z) : 0;
      const surf = env.getSurfaceEcology ? env.getSurfaceEcology(x, z) : null;

      if (!matchesTeleportBiome(id, b, fType, fDens, wDist, surf)) continue;
      const dist = Math.hypot(x - env.playerX, z - env.playerZ);
      // Avoid teleporting right onto the exact same spot (<18m) if a better spot exists
      const tooClosePenalty = dist < 18 ? 4000 : 0;
      const score = dist + tooClosePenalty;
      if (!best || score < best.score) {
        best = { x, z, y, dist, score };
      }
    }
  }

  if (!best) return null;
  return {
    id,
    label,
    x: best.x,
    z: best.z,
    y: best.y,
    distanceM: best.dist,
    exactMatch: true,
  };
}
