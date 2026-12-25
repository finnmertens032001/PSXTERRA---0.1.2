/**
 * Pure Tropical Palm Paradise (Hawaii / Polynesia / Seychelles / Caribbean) biome rules:
 *  - Geographic lat/lon detection with feathered borders & dry-coast exclusion
 *  - Young volcanic coast factor (black sand & lava rock vs golden-white coral sand)
 *  - Sea-only distance transform + ocean-facing shore gradient (NEVER includes lakes/rivers)
 *  - 6-zone noisy-edge classification (Lagoon -> Wet Sand -> Dry Beach -> Back of Beach -> Lowland Grove -> Wet Valleys/Slopes)
 *  - Static beach prop selectors (shells, coral bits, seaweed line, driftwood, fallen coconuts, black lava rocks)
 *
 * ZERO Three.js or DOM imports (fully unit-testable in Node).
 */

import { clamp, lerp, smoothstep } from '../core/math';
import { fbm2D } from '../core/noise';

/** Canonical coastal zone progression from the sea inland. */
export type TropicalZone =
  | 'lagoon'
  | 'wetSand'
  | 'dryBeach'
  | 'backBeach'
  | 'lowlandGrove'
  | 'wetValley';

/** Static beach props rendered in Phase 1 (zero wind sway). */
export type TropicalBeachPropKind =
  | 'shell'
  | 'coralBit'
  | 'seaweed'
  | 'driftwood'
  | 'fallenCoconut'
  | 'lavaRock';

/** Exact distance & elevation thresholds from the Tropical Palm Paradise spec. */
export const TROPICAL_LAGOON_MAX_DEPTH_M = 8.5 as const;
export const TROPICAL_WET_SAND_MAX_M = 3.0 as const;
export const TROPICAL_DRY_BEACH_MAX_M = 20.0 as const;
export const TROPICAL_BACK_BEACH_MIN_M = 10.0 as const;
export const TROPICAL_BACK_BEACH_MAX_M = 50.0 as const;
export const TROPICAL_LOWLAND_MAX_ELEV_M = 150.0 as const;
export const TROPICAL_COCONUT_MAX_ELEV_M = 300.0 as const;
/** Upper distance encoded into the sea-only beach proximity shader channel (m). */
export const TROPICAL_BEACH_MAP_MAX_DIST_M = 55.0 as const;
/** Steep slope guard (degrees) — no beach props or flora on bare cliffs. */
export const TROPICAL_BEACH_PROP_MAX_SLOPE_DEG = 22.0 as const;

interface RegionBox {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
  featherDeg: number;
  strength?: number;
}

/**
 * Humid tropical island & coastal paradise regions (soft feathered borders).
 * Carefully avoids temperate zones (Europe/Alps/Carpathians/US mainland) and arid tropical coasts
 * (Baja, Atacama, Namib, Red Sea, Horn of Africa, NW Australia, Sahara, Arabia, Outback).
 */
export const TROPICAL_PARADISE_BOXES: readonly RegionBox[] = [
  // Hawaiian Islands (Kauai, Oahu, Molokai, Lanai, Maui, Big Island)
  { latMin: 18.7, latMax: 22.4, lonMin: -160.5, lonMax: -154.6, featherDeg: 2.2 },
  // French Polynesia, Cook Islands, Tahiti, Bora Bora, Tuamotu, Marquesas
  { latMin: -22.5, latMax: -13.5, lonMin: -161.5, lonMax: -138.0, featherDeg: 2.5 },
  { latMin: -10.8, latMax: -7.5, lonMin: -141.5, lonMax: -138.0, featherDeg: 1.8 },
  // Samoa, Tonga, Niue (east of antimeridian)
  { latMin: -22.0, latMax: -12.8, lonMin: -176.5, lonMax: -168.5, featherDeg: 2.2 },
  // Fiji & Vanuatu (west of antimeridian)
  { latMin: -21.2, latMax: -14.5, lonMin: 166.5, lonMax: 179.9, featherDeg: 2.2 },
  // Seychelles
  { latMin: -5.6, latMax: -3.5, lonMin: 54.6, lonMax: 56.9, featherDeg: 1.8 },
  // Mauritius & Réunion
  { latMin: -21.7, latMax: -19.6, lonMin: 54.8, lonMax: 58.2, featherDeg: 1.6 },
  // Maldives / Chagos coral atolls
  { latMin: -0.9, latMax: 7.4, lonMin: 72.3, lonMax: 74.1, featherDeg: 1.4 },
  // Caribbean (Greater & Lesser Antilles, Bahamas, Virgin Islands, Belize Cayes)
  { latMin: 11.4, latMax: 26.2, lonMin: -84.8, lonMax: -59.2, featherDeg: 2.0 },
];

/**
 * Young volcanic island zones producing black sand beaches & black lava rock outcrops.
 * Coral atolls / older islands (Bahamas, Maldives, Seychelles, Bora Bora, Tuamotu) stay golden-white sand.
 */
export const TROPICAL_VOLCANIC_BOXES: readonly RegionBox[] = [
  // Hawaii Big Island (Kīlauea, Mauna Loa, Punaluʻu, Kalapana)
  { latMin: 18.9, latMax: 20.3, lonMin: -156.1, lonMax: -154.7, featherDeg: 0.45, strength: 0.96 },
  // East Maui (Hāna / Haleakalā coast)
  { latMin: 20.6, latMax: 20.95, lonMin: -156.45, lonMax: -155.95, featherDeg: 0.35, strength: 0.68 },
  // Kauai / Oahu slight basalt pocket influence (mostly golden sand)
  { latMin: 21.25, latMax: 21.72, lonMin: -158.3, lonMax: -157.65, featherDeg: 0.3, strength: 0.22 },
  // Réunion (Piton de la Fournaise black basalt beaches)
  { latMin: -21.45, latMax: -20.85, lonMin: 55.2, lonMax: 55.88, featherDeg: 0.35, strength: 0.88 },
  // Tahiti Nui basalt coast (east/north black sand bays)
  { latMin: -17.85, latMax: -17.48, lonMin: -149.65, lonMax: -149.1, featherDeg: 0.35, strength: 0.62 },
  // Volcanic Lesser Antilles (St. Lucia, Dominica, Martinique, St. Vincent, Grenada)
  { latMin: 12.0, latMax: 15.65, lonMin: -61.55, lonMax: -60.8, featherDeg: 0.45, strength: 0.58 },
];

function wrapLonDeg(lon: number): number {
  let l = lon;
  while (l > 180) l -= 360;
  while (l < -180) l += 360;
  return l;
}

function intervalDistDeg(v: number, lo: number, hi: number): number {
  if (v < lo) return lo - v;
  if (v > hi) return v - hi;
  return 0;
}

function maxBoxWeight(lat: number, lon: number, boxes: readonly RegionBox[]): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  const nLon = wrapLonDeg(lon);
  let best = 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const d = Math.hypot(intervalDistDeg(lat, b.latMin, b.latMax), intervalDistDeg(nLon, b.lonMin, b.lonMax));
    if (d >= b.featherDeg) continue;
    const s = b.strength ?? 1;
    const w = d <= 0 ? s : s * (1 - smoothstep(0, b.featherDeg, d));
    if (w > best) best = w;
  }
  return clamp(best, 0, 1);
}

/** Soft-bordered geographic Tropical Palm Paradise weight in [0..1]. */
export function lookupTropicalParadiseWeight(lat: number, lon: number): number {
  return maxBoxWeight(lat, lon, TROPICAL_PARADISE_BOXES);
}

/** Regional young volcanic island factor in [0..1] (black sand & lava rock likelihood). */
export function lookupTropicalVolcanicFactor(lat: number, lon: number): number {
  return maxBoxWeight(lat, lon, TROPICAL_VOLCANIC_BOXES);
}

/**
 * Dry-coast exclusion check: ensures arid tropical climates (hot desert / dry savanna)
 * never turn into humid palm paradise jungle.
 */
export function isDryTropicalCoastBlocked(weights: {
  hotDesert: number;
  savanna: number;
}): boolean {
  return weights.hotDesert >= 0.35 || weights.savanna >= 0.55;
}

/** Deterministic organic noise (metres) used to break up straight coastal zone boundaries. */
export function computeTropicalSeaEdgeNoiseM(wx: number, wz: number, seed: number): number {
  const macro = fbm2D(wx * 0.011, wz * 0.011, 2, seed + 19001) - 0.5;
  const micro = fbm2D(wx * 0.036 + 7.3, wz * 0.036 - 5.1, 2, seed + 19013) - 0.5;
  return macro * 9.0 + micro * 3.5;
}

/**
 * Local volcanic sand & lava rock factor in [0..1] at world position (wx, wz).
 * Blends regional young-volcanic flag with organic coastal pocket noise and steepness.
 */
export function computeTropicalVolcanicSandFactor(
  lat: number,
  lon: number,
  wx: number,
  wz: number,
  slopeDeg: number,
  seed: number,
): number {
  const base = lookupTropicalVolcanicFactor(lat, lon);
  if (base <= 0.02) return 0;
  const pocket = fbm2D(wx * 0.0048, wz * 0.0048, 2, seed + 19037);
  const fine = fbm2D(wx * 0.021 + 11.4, wz * 0.021 - 8.2, 2, seed + 19051);
  const n = clamp(pocket * 0.7 + fine * 0.3, 0, 1);
  const slopeBoost = smoothstep(8, 24, slopeDeg) * 0.28;
  // On strongly volcanic islands (Big Island ~0.96, Réunion ~0.88), most shores are black sand/lava;
  // on moderate volcanic islands (Tahiti ~0.62), coves alternate black and golden-white sand.
  const threshold = lerp(0.86, 0.14, base);
  return clamp(smoothstep(threshold - 0.18, threshold + 0.18, n + slopeBoost), 0, 1);
}

/**
 * Classifies a point into one of the 6 Tropical Palm Paradise zones using
 * **sea-only** distance (inland lakes/rivers pass `Infinity`) and height above sea level.
 */
export function classifyTropicalZone(params: {
  seaDistM: number;
  elevAboveSeaM: number;
  depthM?: number;
  noiseM?: number;
}): TropicalZone {
  const { seaDistM, elevAboveSeaM, depthM = 0, noiseM = 0 } = params;
  if (depthM > 0.02 || seaDistM < 0) return 'lagoon';
  if (elevAboveSeaM > TROPICAL_LOWLAND_MAX_ELEV_M) return 'wetValley';
  const d = Number.isFinite(seaDistM) ? seaDistM + noiseM * 0.45 : Infinity;
  if (d <= TROPICAL_WET_SAND_MAX_M) return 'wetSand';
  if (d <= TROPICAL_DRY_BEACH_MAX_M) return 'dryBeach';
  if (d <= TROPICAL_BACK_BEACH_MAX_M) return 'backBeach';
  return 'lowlandGrove';
}

export interface TropicalBeachWeights {
  wetSand: number;
  dryBeach: number;
  backBeach: number;
  lowland: number;
  valley: number;
}

/** Continuous smooth weights across the 5 land zones (for blending textures & flora). */
export function computeTropicalBeachWeights(
  seaDistM: number,
  elevAboveSeaM: number,
  noiseM = 0,
): TropicalBeachWeights {
  const valley = smoothstep(TROPICAL_LOWLAND_MAX_ELEV_M - 30, TROPICAL_LOWLAND_MAX_ELEV_M + 45, elevAboveSeaM);
  const notValley = 1 - valley;
  if (!Number.isFinite(seaDistM) || seaDistM < 0) {
    return {
      wetSand: 0,
      dryBeach: 0,
      backBeach: 0,
      lowland: notValley,
      valley,
    };
  }
  const d = Math.max(0, seaDistM + noiseM * 0.4);
  const wetSand = (1 - smoothstep(1.8, 3.8, d)) * notValley;
  const dryBeach = smoothstep(1.6, 3.4, d) * (1 - smoothstep(15.5, 22.5, d)) * notValley;
  const backBeach = smoothstep(9.0, 14.5, d) * (1 - smoothstep(42.0, 54.0, d)) * notValley;
  const lowland = smoothstep(40.0, 58.0, d) * notValley;
  return { wetSand, dryBeach, backBeach, lowland, valley };
}

/**
 * Sea-only distance transform + ocean-facing unit direction field.
 * Built strictly from `oceanMask` (`=== 1`), never inland rivers or lakes.
 */
export interface SeaOnlyDistanceField {
  size: number;
  hasOcean: boolean;
  /** Unsigned distance to nearest ocean pixel (m). `0` inside ocean, `Infinity` if no ocean exists. */
  distM: Float32Array;
  /** Unit vector X pointing toward the nearest ocean pixel (0 inside ocean or if no ocean). */
  dirX: Float32Array;
  /** Unit vector Z pointing toward the nearest ocean pixel (0 inside ocean or if no ocean). */
  dirZ: Float32Array;
}

/**
 * Fast two-pass nearest-feature distance transform strictly from `oceanMask` (1 = sea, 0 = land/lake/river).
 * Gives exact sea-only distances AND exact ocean-facing vectors for leaning beach palms in Phase 2.
 */
export function computeSeaOnlyDistanceField(
  oceanMask: Uint8Array | undefined,
  maskSize: number,
  worldSizeM: number,
): SeaOnlyDistanceField {
  const n = Math.max(2, maskSize | 0);
  const total = n * n;
  const distM = new Float32Array(total);
  const dirX = new Float32Array(total);
  const dirZ = new Float32Array(total);

  if (!oceanMask || oceanMask.length < total) {
    distM.fill(Infinity);
    return { size: n, hasOcean: false, distM, dirX, dirZ };
  }

  const nearX = new Int16Array(total);
  const nearZ = new Int16Array(total);
  let anyOcean = false;
  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const idx = row + x;
      if (oceanMask[idx] === 1) {
        anyOcean = true;
        nearX[idx] = x;
        nearZ[idx] = z;
      } else {
        nearX[idx] = -1;
        nearZ[idx] = -1;
      }
    }
  }

  if (!anyOcean) {
    distM.fill(Infinity);
    return { size: n, hasOcean: false, distM, dirX, dirZ };
  }

  const tryNeighbor = (idx: number, x: number, z: number, nIdx: number, bestSq: number): number => {
    const sx = nearX[nIdx];
    if (sx < 0) return bestSq;
    const sz = nearZ[nIdx];
    const dx = x - sx;
    const dz = z - sz;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestSq) {
      nearX[idx] = sx;
      nearZ[idx] = sz;
      return dSq;
    }
    return bestSq;
  };

  // Pass 1: top-left -> bottom-right
  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const idx = row + x;
      if (oceanMask[idx] === 1) continue;
      let bestSq = Infinity;
      if (nearX[idx] >= 0) {
        const dx = x - nearX[idx];
        const dz = z - nearZ[idx];
        bestSq = dx * dx + dz * dz;
      }
      if (x > 0) bestSq = tryNeighbor(idx, x, z, idx - 1, bestSq);
      if (z > 0) {
        bestSq = tryNeighbor(idx, x, z, idx - n, bestSq);
        if (x > 0) bestSq = tryNeighbor(idx, x, z, idx - n - 1, bestSq);
        if (x < n - 1) bestSq = tryNeighbor(idx, x, z, idx - n + 1, bestSq);
      }
    }
  }

  // Pass 2: bottom-right -> top-left
  for (let z = n - 1; z >= 0; z--) {
    const row = z * n;
    for (let x = n - 1; x >= 0; x--) {
      const idx = row + x;
      if (oceanMask[idx] === 1) continue;
      let bestSq = Infinity;
      if (nearX[idx] >= 0) {
        const dx = x - nearX[idx];
        const dz = z - nearZ[idx];
        bestSq = dx * dx + dz * dz;
      }
      if (x < n - 1) bestSq = tryNeighbor(idx, x, z, idx + 1, bestSq);
      if (z < n - 1) {
        bestSq = tryNeighbor(idx, x, z, idx + n, bestSq);
        if (x > 0) bestSq = tryNeighbor(idx, x, z, idx + n - 1, bestSq);
        if (x < n - 1) bestSq = tryNeighbor(idx, x, z, idx + n + 1, bestSq);
      }
    }
  }

  const cellM = worldSizeM / Math.max(1, n - 1);
  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const idx = row + x;
      if (oceanMask[idx] === 1) {
        distM[idx] = 0;
        continue;
      }
      const sx = nearX[idx];
      if (sx < 0) {
        distM[idx] = Infinity;
        continue;
      }
      const dx = sx - x;
      const dz = nearZ[idx] - z;
      const cellDist = Math.hypot(dx, dz);
      distM[idx] = cellDist * cellM;
      if (cellDist > 1e-4) {
        dirX[idx] = dx / cellDist;
        dirZ[idx] = dz / cellDist;
      }
    }
  }

  return { size: n, hasOcean: true, distM, dirX, dirZ };
}

/** Samples sea-only distance (m) and ocean-facing unit direction at world (wx, wz). */
export function sampleSeaOnlyField(
  field: SeaOnlyDistanceField | null | undefined,
  worldSizeM: number,
  halfM: number,
  wx: number,
  wz: number,
): { distM: number; dirX: number; dirZ: number } {
  if (!field || !field.hasOcean) {
    return { distM: Infinity, dirX: 0, dirZ: 0 };
  }
  const n = field.size;
  const fx = clamp(((wx + halfM) / worldSizeM) * (n - 1), 0, n - 1.0001);
  const fz = clamp(((wz + halfM) / worldSizeM) * (n - 1), 0, n - 1.0001);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const u = fx - x0;
  const v = fz - z0;
  const r0 = z0 * n;
  const r1 = r0 + n;

  const w00 = (1 - u) * (1 - v);
  const w10 = u * (1 - v);
  const w01 = (1 - u) * v;
  const w11 = u * v;

  const d =
    field.distM[r0 + x0] * w00 +
    field.distM[r0 + x0 + 1] * w10 +
    field.distM[r1 + x0] * w01 +
    field.distM[r1 + x0 + 1] * w11;

  const gx =
    field.dirX[r0 + x0] * w00 +
    field.dirX[r0 + x0 + 1] * w10 +
    field.dirX[r1 + x0] * w01 +
    field.dirX[r1 + x0 + 1] * w11;
  const gz =
    field.dirZ[r0 + x0] * w00 +
    field.dirZ[r0 + x0 + 1] * w10 +
    field.dirZ[r1 + x0] * w01 +
    field.dirZ[r1 + x0 + 1] * w11;
  const len = Math.hypot(gx, gz);
  return {
    distM: d,
    dirX: len > 1e-4 ? gx / len : 0,
    dirZ: len > 1e-4 ? gz / len : 0,
  };
}

/**
 * Deterministic static beach prop selector (Phase 1).
 * Strictly returns `null` in water, on steep cliffs, or outside the coastal beach belt.
 */
export function pickTropicalBeachPropKind(params: {
  zone: TropicalZone;
  volcanic01: number;
  roll01: number;
  subRoll01: number;
  slopeDeg: number;
  inWater: boolean;
  seaDistM: number;
}): TropicalBeachPropKind | null {
  const { zone, volcanic01, roll01, subRoll01, slopeDeg, inWater, seaDistM } = params;
  if (inWater || !Number.isFinite(seaDistM) || seaDistM < 0.3) return null;
  if (slopeDeg > TROPICAL_BEACH_PROP_MAX_SLOPE_DEG) return null;

  if (zone === 'wetSand') {
    if (volcanic01 > 0.55 && roll01 > 0.80) return 'lavaRock';
    if (roll01 > 0.88) return 'seaweed';
    if (roll01 > 0.72) return subRoll01 < 0.52 ? 'shell' : 'coralBit';
    return null;
  }

  if (zone === 'dryBeach') {
    if (volcanic01 > 0.42 && roll01 > 0.86) return 'lavaRock';
    if (roll01 > 0.945) return 'driftwood';
    if (roll01 > 0.895) return 'fallenCoconut';
    if (roll01 > 0.83 && volcanic01 < 0.5) return subRoll01 < 0.55 ? 'shell' : 'coralBit';
    return null;
  }

  if (zone === 'backBeach') {
    if (volcanic01 > 0.38 && roll01 > 0.90) return 'lavaRock';
    if (roll01 > 0.935) return 'fallenCoconut';
    if (roll01 > 0.975) return 'driftwood';
    return null;
  }

  return null;
}

/**
 * Encodes sea-only beach distance into a 0..255 shader byte (255 at shore, 0 at >= 55 m or inland lake).
 */
export function encodeSeaBeachProxByte(seaDistM: number): number {
  if (!Number.isFinite(seaDistM) || seaDistM >= TROPICAL_BEACH_MAP_MAX_DIST_M) return 0;
  if (seaDistM <= 0) return 255;
  return clamp(Math.round((1 - seaDistM / TROPICAL_BEACH_MAP_MAX_DIST_M) * 255), 0, 255);
}
