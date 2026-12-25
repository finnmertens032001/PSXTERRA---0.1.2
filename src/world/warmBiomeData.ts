/**
 * Warm-belt biome constants, species codes, and pure ecology helpers for:
 *  - Olive groves        (FOREST_TYPE_OLIVE_GROVE = 11)
 *  - Orange groves       (FOREST_TYPE_ORANGE_GROVE = 12)
 *  - Palm coast & oasis  (FOREST_TYPE_PALM_COAST = 13)
 *  - African savanna     (FOREST_TYPE_SAVANNA = 14)
 *  - Hot desert          (FOREST_TYPE_HOT_DESERT = 15)
 *  - Tropical rainforest (FOREST_TYPE_RAINFOREST = 16)
 *
 * Pure data module (zero Three.js / DOM dependencies).
 * Follows the exact modular convention established in ./mediterraneanData.ts.
 */

export const FOREST_TYPE_OLIVE_GROVE = 11 as const;
export const FOREST_TYPE_ORANGE_GROVE = 12 as const;
export const FOREST_TYPE_PALM_COAST = 13 as const;
export const FOREST_TYPE_SAVANNA = 14 as const;
export const FOREST_TYPE_HOT_DESERT = 15 as const;
export const FOREST_TYPE_RAINFOREST = 16 as const;

export const SPECIES_OLIVE_TREE = 26 as const;
export const SPECIES_ORANGE_TREE = 27 as const;
export const SPECIES_DATE_PALM = 28 as const;
export const SPECIES_FAN_PALM = 29 as const;
export const SPECIES_ACACIA = 30 as const;
export const SPECIES_BAOBAB = 31 as const;
export const SPECIES_CANOPY_TREE = 32 as const;
export const SPECIES_JUNGLE_PALM = 33 as const;

export type WarmBiomeSpeciesCode =
  | typeof SPECIES_OLIVE_TREE
  | typeof SPECIES_ORANGE_TREE
  | typeof SPECIES_DATE_PALM
  | typeof SPECIES_FAN_PALM
  | typeof SPECIES_ACACIA
  | typeof SPECIES_BAOBAB
  | typeof SPECIES_CANOPY_TREE
  | typeof SPECIES_JUNGLE_PALM;

export const WARM_BIOME_SPECIES_LIST: readonly WarmBiomeSpeciesCode[] = [
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
  SPECIES_DATE_PALM,
  SPECIES_FAN_PALM,
  SPECIES_ACACIA,
  SPECIES_BAOBAB,
  SPECIES_CANOPY_TREE,
  SPECIES_JUNGLE_PALM,
] as const;

/** Billboard atlas row indices (placed immediately after Mediterranean rows 20..24). */
export const WARM_BILLBOARD_ROW = {
  oliveTree: 25,
  orangeTree: 26,
  datePalm: 27,
  fanPalm: 28,
  acacia: 29,
  baobab: 30,
  canopyTree: 31,
  junglePalm: 32,
} as const;

/** Biome-map RGB colors (distinct, PS1-friendly muted tones). */
export const OLIVE_GROVE_MAP_COLOR: readonly [number, number, number] = [138, 134, 86];
export const ORANGE_GROVE_MAP_COLOR: readonly [number, number, number] = [112, 138, 62];
export const PALM_COAST_MAP_COLOR: readonly [number, number, number] = [174, 162, 102];
export const SAVANNA_MAP_COLOR: readonly [number, number, number] = [182, 152, 76];
export const HOT_DESERT_MAP_COLOR: readonly [number, number, number] = [208, 184, 128];
export const RAINFOREST_MAP_COLOR: readonly [number, number, number] = [34, 86, 44];

/** Ground tints (RGB centered near 1.0, each component <= 1.18 to match shader clamp). */
export const OLIVE_GROVE_GROUND_TINT: readonly [number, number, number] = [1.08, 0.90, 0.72]; // bare red-tan soil
export const ORANGE_GROVE_GROUND_TINT: readonly [number, number, number] = [0.84, 0.92, 0.68]; // rich irrigated soil
export const PALM_COAST_GROUND_TINT: readonly [number, number, number] = [1.12, 1.06, 0.80]; // warm sand
export const SAVANNA_GROUND_TINT: readonly [number, number, number] = [1.12, 0.88, 0.60]; // red earth & dry grass
export const HOT_DESERT_GROUND_TINT: readonly [number, number, number] = [1.14, 1.02, 0.76]; // dune sand / gravel
export const RAINFOREST_GROUND_TINT: readonly [number, number, number] = [0.66, 0.84, 0.58]; // dark wet floor

/** Legend & teleport swatch hex colors matching map colors. */
export const OLIVE_GROVE_SWATCH_HEX = '#8a8656';
export const ORANGE_GROVE_SWATCH_HEX = '#708a3e';
export const PALM_COAST_SWATCH_HEX = '#aea266';
export const SAVANNA_SWATCH_HEX = '#b6984c';
export const HOT_DESERT_SWATCH_HEX = '#d0b880';
export const RAINFOREST_SWATCH_HEX = '#22562c';

export function isWarmBiomeSpecies(species: number): species is WarmBiomeSpeciesCode {
  return (
    species === SPECIES_OLIVE_TREE ||
    species === SPECIES_ORANGE_TREE ||
    species === SPECIES_DATE_PALM ||
    species === SPECIES_FAN_PALM ||
    species === SPECIES_ACACIA ||
    species === SPECIES_BAOBAB ||
    species === SPECIES_CANOPY_TREE ||
    species === SPECIES_JUNGLE_PALM
  );
}

export function isWarmPalmSpecies(species: number): boolean {
  return (
    species === SPECIES_DATE_PALM ||
    species === SPECIES_FAN_PALM ||
    species === SPECIES_JUNGLE_PALM
  );
}

export function isWarmBroadleafSpecies(species: number): boolean {
  return (
    species === SPECIES_OLIVE_TREE ||
    species === SPECIES_ORANGE_TREE ||
    species === SPECIES_ACACIA ||
    species === SPECIES_BAOBAB ||
    species === SPECIES_CANOPY_TREE
  );
}

export function warmSpeciesToBillboardRow(species: number): number {
  switch (species) {
    case SPECIES_OLIVE_TREE:
      return WARM_BILLBOARD_ROW.oliveTree;
    case SPECIES_ORANGE_TREE:
      return WARM_BILLBOARD_ROW.orangeTree;
    case SPECIES_DATE_PALM:
      return WARM_BILLBOARD_ROW.datePalm;
    case SPECIES_FAN_PALM:
      return WARM_BILLBOARD_ROW.fanPalm;
    case SPECIES_ACACIA:
      return WARM_BILLBOARD_ROW.acacia;
    case SPECIES_BAOBAB:
      return WARM_BILLBOARD_ROW.baobab;
    case SPECIES_CANOPY_TREE:
      return WARM_BILLBOARD_ROW.canopyTree;
    case SPECIES_JUNGLE_PALM:
      return WARM_BILLBOARD_ROW.junglePalm;
    default:
      return WARM_BILLBOARD_ROW.oliveTree;
  }
}

export function warmSpeciesBaseWidthRatio(species: number): number {
  switch (species) {
    case SPECIES_OLIVE_TREE:
      return 0.92;
    case SPECIES_ORANGE_TREE:
      return 0.88;
    case SPECIES_DATE_PALM:
      return 0.52;
    case SPECIES_FAN_PALM:
      return 0.58;
    case SPECIES_ACACIA:
      return 1.38;
    case SPECIES_BAOBAB:
      return 0.95;
    case SPECIES_CANOPY_TREE:
      return 0.84;
    case SPECIES_JUNGLE_PALM:
      return 0.72;
    default:
      return 0.82;
  }
}

export function warmSpeciesTrunkRadius(species: number, heightM: number): number {
  switch (species) {
    case SPECIES_OLIVE_TREE:
      return Math.max(0.24, Math.min(0.56, heightM * 0.052));
    case SPECIES_ORANGE_TREE:
      return Math.max(0.16, Math.min(0.32, heightM * 0.036));
    case SPECIES_DATE_PALM:
      return Math.max(0.20, Math.min(0.42, heightM * 0.022));
    case SPECIES_FAN_PALM:
      return Math.max(0.22, Math.min(0.48, heightM * 0.028));
    case SPECIES_ACACIA:
      return Math.max(0.22, Math.min(0.50, heightM * 0.032));
    case SPECIES_BAOBAB:
      return Math.max(0.95, Math.min(2.60, heightM * 0.12));
    case SPECIES_CANOPY_TREE:
      return Math.max(0.38, Math.min(1.05, heightM * 0.030));
    case SPECIES_JUNGLE_PALM:
      return Math.max(0.18, Math.min(0.40, heightM * 0.022));
    default:
      return Math.max(0.22, Math.min(0.55, heightM * 0.032));
  }
}

export function warmSpeciesCanopyColorRgb(species: number): [number, number, number] {
  switch (species) {
    case SPECIES_OLIVE_TREE:
      return [112, 122, 86];
    case SPECIES_ORANGE_TREE:
      return [62, 98, 42];
    case SPECIES_DATE_PALM:
      return [92, 114, 60];
    case SPECIES_FAN_PALM:
      return [84, 112, 58];
    case SPECIES_ACACIA:
      return [102, 108, 54];
    case SPECIES_BAOBAB:
      return [108, 104, 72];
    case SPECIES_CANOPY_TREE:
      return [38, 78, 36];
    case SPECIES_JUNGLE_PALM:
      return [48, 96, 44];
    default:
      return [76, 102, 52];
  }
}

export function warmSpeciesHeightBounds(species: number): { min: number; max: number } {
  switch (species) {
    case SPECIES_OLIVE_TREE:
      return { min: 4.5, max: 8.5 };
    case SPECIES_ORANGE_TREE:
      return { min: 3.8, max: 6.8 };
    case SPECIES_DATE_PALM:
      return { min: 10.0, max: 22.0 };
    case SPECIES_FAN_PALM:
      return { min: 7.5, max: 18.0 };
    case SPECIES_ACACIA:
      return { min: 6.5, max: 14.0 };
    case SPECIES_BAOBAB:
      return { min: 11.0, max: 21.0 };
    case SPECIES_CANOPY_TREE:
      return { min: 18.0, max: 38.0 };
    case SPECIES_JUNGLE_PALM:
      return { min: 8.0, max: 18.0 };
    default:
      return { min: 6.0, max: 14.0 };
  }
}

export function pickPalmSpecies(varC: number): typeof SPECIES_DATE_PALM | typeof SPECIES_FAN_PALM {
  return varC < 0.62 ? SPECIES_DATE_PALM : SPECIES_FAN_PALM;
}

export function pickSavannaSpecies(varC: number): typeof SPECIES_ACACIA | typeof SPECIES_BAOBAB {
  return varC > 0.88 ? SPECIES_BAOBAB : SPECIES_ACACIA;
}

export function pickRainforestSpecies(
  groveNoise: number,
  varC: number,
): typeof SPECIES_CANOPY_TREE | typeof SPECIES_JUNGLE_PALM | typeof SPECIES_FAN_PALM {
  if (groveNoise > 0.64 && varC > 0.56) return SPECIES_JUNGLE_PALM;
  if (varC > 0.86) return SPECIES_FAN_PALM;
  if (varC > 0.66) return SPECIES_JUNGLE_PALM;
  return SPECIES_CANOPY_TREE;
}

/**
 * Row-snapping helper for planted olive & orange groves.
 * Returns true if (wx, wz) lies near a planted orchard row position on a rotated grid.
 */
export function isOnPlantedGroveRow(
  wx: number,
  wz: number,
  rowSpacingM: number,
  treeSpacingM: number,
  angleRad: number,
  snapHalfWidthM: number,
): boolean {
  const ca = Math.cos(angleRad);
  const sa = Math.sin(angleRad);
  const lx = wx * ca + wz * sa;
  const lz = -wx * sa + wz * ca;
  const dx = Math.abs(lx - Math.round(lx / rowSpacingM) * rowSpacingM);
  const dz = Math.abs(lz - Math.round(lz / treeSpacingM) * treeSpacingM);
  return dx <= snapHalfWidthM && dz <= snapHalfWidthM;
}

/**
 * Satellite-color heuristic fallback for orchard groves when OSM Overpass data is absent.
 * Returns [oliveLikelihood, orangeLikelihood] in [0..1].
 * Strictly ignores water, steep slopes, rock, and dark forest canopies.
 */
export function estimateOrchardFromGroundColor(
  r: number,
  g: number,
  b: number,
  slopeDeg: number,
  isWater: boolean,
  isBuiltUp: boolean,
): [number, number] {
  if (isWater || isBuiltUp || slopeDeg > 14) return [0, 0];
  const lum = r * 0.299 + g * 0.587 + b * 0.114;
  if (lum < 42 || lum > 205) return [0, 0];
  const slopeKeep = slopeDeg <= 8 ? 1 : Math.max(0, 1 - (slopeDeg - 8) / 6);

  // Olive grove signature: pale red-tan soil mixed with muted grey-green crowns
  const isWarmTan = r > b + 16 && g >= b + 10 && r >= g * 0.96 && lum >= 92 && lum <= 185;
  const olive = isWarmTan ? 0.65 * slopeKeep : 0;

  // Orange grove signature: brighter lush green irrigated canopy over dark moist soil
  const isIrrigatedGreen = g > r + 8 && g > b + 18 && lum >= 58 && lum <= 132;
  const orange = isIrrigatedGreen ? 0.60 * slopeKeep : 0;

  return [olive, orange];
}
