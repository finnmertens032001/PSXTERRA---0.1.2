/**
 * Regional ecological identity layer sitting between Geography/Climate and Species Composition:
 *   Geography (lat, lon) -> Climate -> Biome -> Regional Ecological Identity -> Species -> Forest Structure
 *
 * Pure deterministic data & math module (zero Three.js / DOM dependencies).
 *
 * Priority regional identities:
 *  - Pacific Northwest coastal conifer forest (Forks WA, Olympic Peninsula, WA/OR/BC/SE Alaska coast)
 *    Species: Western hemlock, Douglas-fir, Sitka spruce, Western redcedar, Red alder (wet/edge)
 *  - Central European temperate mixed forest (Hungary, Carpathian foothills, Central Europe)
 *    Species: European beech, oak, European spruce, silver fir, birch, maple, aspen
 *  - Boreal & northern conifer forest (Alaska, Canada, Scandinavia, Siberia)
 *    Species: Norway spruce, Scots pine, Siberian spruce (Eurasia only), larch, birch, aspen
 *  - Alpine & subalpine forest (Slovakia High Tatras, Alps, Carpathians high-elevation massifs)
 *    Species: mountain pine, spruce, fir, larch, juniper, alpine shrubs, sparse treeline transition
 *
 * Every transition blends smoothly across geographic degrees & elevation ratios with zero hard borders.
 * Never overrides warm-belt biomes (Mediterranean, savanna, desert, palm oasis, tropical rainforest).
 */

import { clamp, lerp, smoothstep } from '../core/math';

// ── New regional tree species codes (appended after warmBiomeData 26..33) ───────────
export const SPECIES_WESTERN_HEMLOCK = 34 as const;
export const SPECIES_DOUGLAS_FIR = 35 as const;
export const SPECIES_SITKA_SPRUCE = 36 as const;
export const SPECIES_WESTERN_REDCEDAR = 37 as const;
export const SPECIES_RED_ALDER = 38 as const;
export const SPECIES_SIBERIAN_SPRUCE = 39 as const;

export type RegionalSpeciesCode =
  | typeof SPECIES_WESTERN_HEMLOCK
  | typeof SPECIES_DOUGLAS_FIR
  | typeof SPECIES_SITKA_SPRUCE
  | typeof SPECIES_WESTERN_REDCEDAR
  | typeof SPECIES_RED_ALDER
  | typeof SPECIES_SIBERIAN_SPRUCE;

export const REGIONAL_SPECIES_LIST: readonly RegionalSpeciesCode[] = [
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_DOUGLAS_FIR,
  SPECIES_SITKA_SPRUCE,
  SPECIES_WESTERN_REDCEDAR,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
] as const;

/** Billboard atlas row indices (placed immediately after warm rows 25..32). */
export const REGIONAL_BILLBOARD_ROW = {
  westernHemlock: 33,
  douglasFir: 34,
  sitkaSpruce: 35,
  westernRedcedar: 36,
  redAlder: 37,
  siberianSpruce: 38,
} as const;

export function isRegionalSpecies(species: number): species is RegionalSpeciesCode {
  return (
    species === SPECIES_WESTERN_HEMLOCK ||
    species === SPECIES_DOUGLAS_FIR ||
    species === SPECIES_SITKA_SPRUCE ||
    species === SPECIES_WESTERN_REDCEDAR ||
    species === SPECIES_RED_ALDER ||
    species === SPECIES_SIBERIAN_SPRUCE
  );
}

export function isRegionalConifer(species: number): boolean {
  return (
    species === SPECIES_WESTERN_HEMLOCK ||
    species === SPECIES_DOUGLAS_FIR ||
    species === SPECIES_SITKA_SPRUCE ||
    species === SPECIES_WESTERN_REDCEDAR ||
    species === SPECIES_SIBERIAN_SPRUCE
  );
}

export function isRegionalBroadleaf(species: number): boolean {
  return species === SPECIES_RED_ALDER;
}

export function isPnwSpecies(species: number): boolean {
  return (
    species === SPECIES_WESTERN_HEMLOCK ||
    species === SPECIES_DOUGLAS_FIR ||
    species === SPECIES_SITKA_SPRUCE ||
    species === SPECIES_WESTERN_REDCEDAR ||
    species === SPECIES_RED_ALDER
  );
}

export function regionalSpeciesToBillboardRow(species: number): number {
  switch (species) {
    case SPECIES_WESTERN_HEMLOCK:
      return REGIONAL_BILLBOARD_ROW.westernHemlock;
    case SPECIES_DOUGLAS_FIR:
      return REGIONAL_BILLBOARD_ROW.douglasFir;
    case SPECIES_SITKA_SPRUCE:
      return REGIONAL_BILLBOARD_ROW.sitkaSpruce;
    case SPECIES_WESTERN_REDCEDAR:
      return REGIONAL_BILLBOARD_ROW.westernRedcedar;
    case SPECIES_RED_ALDER:
      return REGIONAL_BILLBOARD_ROW.redAlder;
    case SPECIES_SIBERIAN_SPRUCE:
      return REGIONAL_BILLBOARD_ROW.siberianSpruce;
    default:
      return REGIONAL_BILLBOARD_ROW.westernHemlock;
  }
}

/** Distinct height-to-width ratio per regional species (strong recognizable silhouettes). */
export function regionalSpeciesBaseWidthRatio(species: number): number {
  switch (species) {
    case SPECIES_WESTERN_HEMLOCK:
      return 0.40; // slender graceful spire with nodding top
    case SPECIES_DOUGLAS_FIR:
      return 0.44; // massive tall column-cone with thick visible trunk
    case SPECIES_SITKA_SPRUCE:
      return 0.46; // broad-based bristly tiered blue-green spruce
    case SPECIES_WESTERN_REDCEDAR:
      return 0.49; // flared fluted buttress trunk & draping foliage curtains
    case SPECIES_RED_ALDER:
      return 0.58; // airy rounded broadleaf pioneer crown
    case SPECIES_SIBERIAN_SPRUCE:
      return 0.28; // ultra-narrow snow-shedding boreal needle spire
    default:
      return 0.44;
  }
}

export function regionalSpeciesTrunkRadius(species: number, heightM: number): number {
  switch (species) {
    case SPECIES_WESTERN_HEMLOCK:
      return clamp(heightM * 0.022, 0.22, 0.72);
    case SPECIES_DOUGLAS_FIR:
      return clamp(heightM * 0.028, 0.28, 0.92);
    case SPECIES_SITKA_SPRUCE:
      return clamp(heightM * 0.027, 0.26, 0.88);
    case SPECIES_WESTERN_REDCEDAR:
      return clamp(heightM * 0.032, 0.30, 1.05);
    case SPECIES_RED_ALDER:
      return clamp(heightM * 0.020, 0.18, 0.44);
    case SPECIES_SIBERIAN_SPRUCE:
      return clamp(heightM * 0.020, 0.18, 0.56);
    default:
      return clamp(heightM * 0.024, 0.22, 0.68);
  }
}

/**
 * Canonical normalized [0..1] RGB canopy palette matching src/textures/regionalFoliage.ts.
 * Kept distinct across all 6 new species & distinct from the existing 33 species.
 */
export function regionalSpeciesCanopyColorRgb(species: number): readonly [number, number, number] {
  switch (species) {
    case SPECIES_WESTERN_HEMLOCK:
      return [0.14, 0.27, 0.18]; // cool deep coastal hemlock green
    case SPECIES_DOUGLAS_FIR:
      return [0.18, 0.30, 0.15]; // rich dark olive-evergreen fir
    case SPECIES_SITKA_SPRUCE:
      return [0.15, 0.31, 0.26]; // blue-green glaucous coastal spruce
    case SPECIES_WESTERN_REDCEDAR:
      return [0.21, 0.32, 0.18]; // warm bronze-emerald cedar curtains
    case SPECIES_RED_ALDER:
      return [0.35, 0.53, 0.23]; // fresh pale-bark edge broadleaf green
    case SPECIES_SIBERIAN_SPRUCE:
      return [0.12, 0.25, 0.21]; // dark cold blue-emerald taiga spire
    default:
      return [0.16, 0.29, 0.19];
  }
}

export function regionalSpeciesHeightBounds(species: number): { min: number; max: number } {
  switch (species) {
    case SPECIES_WESTERN_HEMLOCK:
      return { min: 14.0, max: 40.0 };
    case SPECIES_DOUGLAS_FIR:
      return { min: 18.0, max: 45.0 };
    case SPECIES_SITKA_SPRUCE:
      return { min: 16.0, max: 44.0 };
    case SPECIES_WESTERN_REDCEDAR:
      return { min: 14.0, max: 42.0 };
    case SPECIES_RED_ALDER:
      return { min: 8.0, max: 21.0 };
    case SPECIES_SIBERIAN_SPRUCE:
      return { min: 12.0, max: 34.0 };
    default:
      return { min: 12.0, max: 36.0 };
  }
}

// ── Regional ecological identity definitions & smooth blending ─────────────────────

export type RegionalEcologyId =
  | 'pacific_northwest'
  | 'central_european_mixed'
  | 'boreal_taiga'
  | 'alpine_subalpine'
  | 'temperate_default';

export interface RegionalEcologyWeights {
  pacificNorthwest: number;
  centralEuropeanMixed: number;
  borealTaiga: number;
  alpineSubalpine: number;
  temperateDefault: number;
}

/**
 * Static map-level regional identity computed once from (lat, lon).
 * Stored optionally on ForestField so baking, streaming undergrowth, and tests all agree.
 */
export interface RegionalEcologyProfile {
  lat: number;
  lon: number;
  /** Dominant regional identity at valley/lowland elevations. */
  dominantId: RegionalEcologyId;
  /** Blended geographic weights (sum = 1.0). */
  weights: RegionalEcologyWeights;
  /** 0..1 Eurasian vs North American boreal selector (Siberian spruce restricted to Eurasian belt). */
  eurasianBoreal01: number;
  /** 0..1 coastal oceanic affinity (highest on WA/OR/BC Olympic coast, fades inland). */
  oceanicMoisture01: number;
  /** Additive moisture offset applied during computeMapEcology (0 for inland/default). */
  moistureBias: number;
  /** Multiplicative stand density adjustment (always bounded so weak-PC FPS stays flat). */
  densityMult: number;
  /** Multiplicative mature tree height factor (tallest in PNW, leaner in boreal taiga). */
  heightMult: number;
  /** Relative probability [0..1] of old-growth pockets inside dense mature cores. */
  oldGrowthBias: number;
  /** Regional forest-floor flora multipliers (moss/ferns/litter/deadwood/shrubs/lichen). */
  floorAffinity: {
    moss: number;
    fern: number;
    coniferLitter: number;
    leafLitter: number;
    deadwood: number;
    ericaceous: number; // heather & blueberry
    alpine: number; // juniper, alpineMoss, lichenBoulder
  };
}

/**
 * Computes a smooth, feathered 2D geographic weight inside a lat/lon box
 * with independent fade margins (zero hard rectangular snaps).
 */
function smoothGeoBox(
  lat: number,
  lon: number,
  latMin: number,
  latMax: number,
  lonMin: number,
  lonMax: number,
  latFade: number,
  lonFade: number,
): number {
  const latIn =
    smoothstep(latMin - latFade, latMin + latFade, lat) *
    (1 - smoothstep(latMax - latFade, latMax + latFade, lat));
  const lonIn =
    smoothstep(lonMin - lonFade, lonMin + lonFade, lon) *
    (1 - smoothstep(lonMax - lonFade, lonMax + lonFade, lon));
  return latIn * lonIn;
}

/**
 * Computes the regional ecological identity profile from geographic coordinates (lat, lon).
 * Safe for any global coordinate; smooth transitions across borders.
 */
export function computeRegionalEcologyProfile(lat: number, lon = 0): RegionalEcologyProfile {
  const nLon = ((lon + 180) % 360 + 360) % 360 - 180;
  const absLat = Math.abs(lat);

  // 1. Pacific Northwest Coastal Conifer Belt (Northern CA -> OR -> WA / Olympic Peninsula -> BC -> SE Alaska)
  // Core maritime corridor follows the Pacific coast west of the Cascade crest.
  // At Forks, WA (47.95, -124.385), weight is ~1.0; smoothly fades eastward across Cascades into inland forests.
  const coastLonCenter =
    lat < 49
      ? -124.2 + (49 - clamp(lat, 40, 49)) * 0.08 // ~-124.3 at 47.95°N
      : lerp(-124.2, -135.0, clamp((lat - 49) / 10, 0, 1));
  const eastInlandFade = 1 - smoothstep(coastLonCenter + 1.8, coastLonCenter + 6.2, nLon);
  const westOceanMask = smoothstep(coastLonCenter - 6.0, coastLonCenter - 1.5, nLon);
  const pnwLatMask = smoothstep(39.0, 43.2, lat) * (1 - smoothstep(55.0, 61.5, lat));
  const pnwRaw = lat > 0 ? pnwLatMask * eastInlandFade * westOceanMask : 0;

  // Stronger coastal fog/rainforest peak right on the Olympic/Vancouver Island maritime strip
  const olympicCore =
    lat > 0
      ? Math.exp(
          -(
            Math.pow((lat - 47.8) / 4.2, 2) +
            Math.pow((nLon - -124.4) / 2.9, 2)
          ),
        )
      : 0;
  const oceanicMoisture01 = clamp(Math.max(pnwRaw * 0.85, olympicCore), 0, 1);

  // 2. Boreal & Northern Conifer Forest (Alaska, Canada, Fennoscandia, Northern Russia, Siberia)
  // Slightly lower latitude threshold in interior continental regions; softer near warm oceanic coasts.
  const borealLatStart = pnwRaw > 0.3 ? 58.0 : 53.5;
  const borealRaw = smoothstep(borealLatStart, borealLatStart + 7.5, absLat) * (1 - pnwRaw * 0.65);

  // Siberian spruce (Picea obovata) geographic range: Urals/Siberia/Far East (~48°E .. 170°E)
  const eurasianBoreal01 =
    lat > 0
      ? smoothstep(42, 62, nLon) * (1 - smoothstep(162, 178, nLon))
      : 0;

  // 3. Central European Temperate Mixed Forest (Germany/Czech/Austria/Poland/Hungary/Slovakia/Carpathians)
  const ceBox =
    lat > 0
      ? smoothGeoBox(lat, nLon, 44.0, 54.0, 5.5, 29.0, 3.2, 5.5)
      : 0;
  // Attenuate where boreal dominates
  const ceRaw = ceBox * (1 - borealRaw * 0.78) * (1 - pnwRaw);

  // 4. Mountain-belt geographic affinity (Tatras/Carpathians/Alps/Rockies)
  // Note: actual alpine/subalpine weight rises strongly with elevation via evaluateRegionalEcologyAt().
  const tatraCarpathian =
    lat > 0 ? smoothGeoBox(lat, nLon, 45.2, 50.2, 16.5, 26.8, 1.5, 2.2) : 0;
  const alps =
    lat > 0 ? smoothGeoBox(lat, nLon, 44.2, 48.2, 6.0, 16.2, 1.4, 2.0) : 0;
  const mountainBeltHint = clamp(Math.max(tatraCarpathian, alps) * 0.22, 0, 0.22);

  // Normalize geographic base weights (alpine starts modest at sea level, climbs with altitude)
  const defaultRaw = Math.max(0.0, 1.0 - Math.min(1.0, pnwRaw + borealRaw + ceRaw + mountainBeltHint));
  const sum = Math.max(1e-6, pnwRaw + borealRaw + ceRaw + mountainBeltHint + defaultRaw);
  const weights: RegionalEcologyWeights = {
    pacificNorthwest: pnwRaw / sum,
    centralEuropeanMixed: ceRaw / sum,
    borealTaiga: borealRaw / sum,
    alpineSubalpine: mountainBeltHint / sum,
    temperateDefault: defaultRaw / sum,
  };

  let dominantId: RegionalEcologyId = 'temperate_default';
  let bestW = weights.temperateDefault;
  if (weights.pacificNorthwest > bestW) {
    bestW = weights.pacificNorthwest;
    dominantId = 'pacific_northwest';
  }
  if (weights.centralEuropeanMixed > bestW) {
    bestW = weights.centralEuropeanMixed;
    dominantId = 'central_european_mixed';
  }
  if (weights.borealTaiga > bestW) {
    bestW = weights.borealTaiga;
    dominantId = 'boreal_taiga';
  }
  if (weights.alpineSubalpine > bestW) {
    dominantId = 'alpine_subalpine';
  }

  // Regional ecological parameter blends
  const moistureBias = clamp(
    weights.pacificNorthwest * 0.26 +
      weights.borealTaiga * 0.04 +
      weights.alpineSubalpine * 0.05 +
      oceanicMoisture01 * 0.06,
    0,
    0.32,
  );
  // Subtle density adjustment (never explodes instance budget on weak PCs)
  const densityMult = clamp(
    weights.pacificNorthwest * 1.06 +
      weights.centralEuropeanMixed * 1.0 +
      weights.borealTaiga * 0.94 +
      weights.alpineSubalpine * 0.88 +
      weights.temperateDefault * 1.0,
    0.82,
    1.08,
  );
  const heightMult = clamp(
    weights.pacificNorthwest * 1.24 +
      weights.centralEuropeanMixed * 1.0 +
      weights.borealTaiga * 0.86 +
      weights.alpineSubalpine * 0.84 +
      weights.temperateDefault * 1.0,
    0.78,
    1.28,
  );
  const oldGrowthBias = clamp(
    weights.pacificNorthwest * 0.34 +
      weights.centralEuropeanMixed * 0.14 +
      weights.borealTaiga * 0.10 +
      weights.alpineSubalpine * 0.08 +
      weights.temperateDefault * 0.12,
    0.05,
    0.40,
  );

  const floorAffinity = {
    moss:
      weights.pacificNorthwest * 2.2 +
      weights.borealTaiga * 1.55 +
      weights.alpineSubalpine * 1.35 +
      weights.centralEuropeanMixed * 0.95 +
      weights.temperateDefault * 1.0,
    fern:
      weights.pacificNorthwest * 2.1 +
      weights.centralEuropeanMixed * 1.15 +
      weights.borealTaiga * 0.60 +
      weights.alpineSubalpine * 0.55 +
      weights.temperateDefault * 1.0,
    coniferLitter:
      weights.pacificNorthwest * 1.85 +
      weights.borealTaiga * 1.70 +
      weights.alpineSubalpine * 1.40 +
      weights.centralEuropeanMixed * 0.95 +
      weights.temperateDefault * 1.0,
    leafLitter:
      weights.centralEuropeanMixed * 1.50 +
      weights.temperateDefault * 1.0 +
      weights.pacificNorthwest * 0.42 +
      weights.borealTaiga * 0.45 +
      weights.alpineSubalpine * 0.25,
    deadwood:
      weights.pacificNorthwest * 1.85 +
      weights.borealTaiga * 1.25 +
      weights.alpineSubalpine * 1.0 +
      weights.centralEuropeanMixed * 1.05 +
      weights.temperateDefault * 1.0,
    ericaceous:
      weights.borealTaiga * 1.80 +
      weights.alpineSubalpine * 1.50 +
      weights.centralEuropeanMixed * 0.70 +
      weights.pacificNorthwest * 0.65 +
      weights.temperateDefault * 1.0,
    alpine:
      weights.alpineSubalpine * 2.20 +
      weights.borealTaiga * 1.20 +
      weights.pacificNorthwest * 0.45 +
      weights.centralEuropeanMixed * 0.50 +
      weights.temperateDefault * 1.0,
  };

  return {
    lat,
    lon: nLon,
    dominantId,
    weights,
    eurasianBoreal01,
    oceanicMoisture01,
    moistureBias,
    densityMult,
    heightMult,
    oldGrowthBias,
    floorAffinity,
  };
}

/**
 * Evaluates local blended regional weights at a specific terrain cell, smoothly lifting
 * `alpineSubalpine` as elevation approaches subalpine/treeline (e.g. Tatras, Alps, Cascades).
 */
export function evaluateRegionalEcologyAt(
  profile: RegionalEcologyProfile,
  altRatio: number,
  mountainTerrain01 = 0,
): RegionalEcologyWeights {
  // Below ~0.28 treeline, lowland/regional identity dominates; above ~0.58 treeline, alpine takes over smoothly.
  const elevAlpine = smoothstep(0.28, 0.62, altRatio);
  const reliefAlpine = smoothstep(0.35, 0.85, mountainTerrain01) * smoothstep(0.18, 0.40, altRatio) * 0.55;
  const alpineBoost = clamp(Math.max(elevAlpine, reliefAlpine), 0, 1);

  if (alpineBoost <= 0.001) return profile.weights;

  const stay = 1 - alpineBoost * 0.88;
  const w: RegionalEcologyWeights = {
    pacificNorthwest: profile.weights.pacificNorthwest * stay,
    centralEuropeanMixed: profile.weights.centralEuropeanMixed * stay,
    borealTaiga: profile.weights.borealTaiga * stay,
    alpineSubalpine: Math.max(profile.weights.alpineSubalpine * stay, alpineBoost),
    temperateDefault: profile.weights.temperateDefault * stay,
  };
  const s = Math.max(
    1e-6,
    w.pacificNorthwest + w.centralEuropeanMixed + w.borealTaiga + w.alpineSubalpine + w.temperateDefault,
  );
  return {
    pacificNorthwest: w.pacificNorthwest / s,
    centralEuropeanMixed: w.centralEuropeanMixed / s,
    borealTaiga: w.borealTaiga / s,
    alpineSubalpine: w.alpineSubalpine / s,
    temperateDefault: w.temperateDefault / s,
  };
}

/**
 * Picks which regional ecological identity governs a single tree slot deterministically.
 * Smooth regional borders emerge naturally from stochastic selection proportional to blended weights.
 */
export function pickRegionalIdentityForTree(
  weights: RegionalEcologyWeights,
  roll01: number,
): RegionalEcologyId {
  let r = clamp(roll01, 0, 0.999999);
  if (r < weights.pacificNorthwest) return 'pacific_northwest';
  r -= weights.pacificNorthwest;
  if (r < weights.centralEuropeanMixed) return 'central_european_mixed';
  r -= weights.centralEuropeanMixed;
  if (r < weights.borealTaiga) return 'boreal_taiga';
  r -= weights.borealTaiga;
  if (r < weights.alpineSubalpine) return 'alpine_subalpine';
  return 'temperate_default';
}

export interface RegionalSpeciesPickInput {
  identity: RegionalEcologyId;
  /** Coherent sub-stand patch noise [0..1]. */
  groveNoise: number;
  /** Independent tree species hash roll [0..1]. */
  varC: number;
  /** Secondary independent roll [0..1]. */
  varD: number;
  /** Normalized elevation relative to local treeline [0..1.2]. */
  altRatio: number;
  /** Local moisture [0..1]. */
  moisture: number;
  /** Distance to nearest water in meters. */
  waterDistM: number;
  /** True inside young regrowth or edge pockets. */
  isRegrowth: boolean;
  /** True near forest edge (low canopy density). */
  isEdge: boolean;
  /** 0..1 Eurasian boreal affinity (restricts Siberian spruce to Siberia/Urals/NE Asia). */
  eurasianBoreal01: number;
  /** Optional canopy code override (passed in as plain numbers to avoid circular imports). */
  speciesCodes: {
    conifer: number;
    pine: number;
    larch: number;
    broadleaf: number;
    beech: number;
    maple: number;
    birch: number;
    aspen: number;
    alder: number;
    willow: number;
    oldOak: number;
    dwarfPine: number;
    mtnSpruceNarrow: number;
    mtnSpruceFull: number;
    mtnFir: number;
    mtnPine: number;
    mtnSapling: number;
  };
}

/**
 * Selects a geographically and ecologically appropriate tree species for the given
 * regional identity and local site conditions (moisture, water edge, elevation, grove noise).
 */
export function pickRegionalTreeSpecies(input: RegionalSpeciesPickInput): number {
  const {
    identity,
    groveNoise,
    varC,
    varD,
    altRatio,
    moisture,
    waterDistM,
    isRegrowth,
    isEdge,
    eurasianBoreal01,
    speciesCodes: s,
  } = input;

  const isRiparian = waterDistM < 22;
  const isMoist = moisture >= 0.56 || waterDistM < 45;

  if (identity === 'pacific_northwest') {
    // Red alder strictly in moist edges, riparian corridors, clearings, & young disturbance pockets
    if (isRiparian) {
      if (varC < 0.42) return SPECIES_RED_ALDER;
      if (varC < 0.72) return SPECIES_SITKA_SPRUCE;
      if (varC < 0.90) return SPECIES_WESTERN_REDCEDAR;
      return SPECIES_WESTERN_HEMLOCK;
    }
    if ((isEdge || isRegrowth) && moisture >= 0.44 && varC > 0.70) {
      return SPECIES_RED_ALDER;
    }
    // High-elevation PNW transition shifts gently toward hemlock & subalpine spruce/fir
    if (altRatio > 0.64) {
      if (varC < 0.42) return SPECIES_WESTERN_HEMLOCK;
      if (varC < 0.66) return s.mtnFir;
      if (varC < 0.84) return SPECIES_SITKA_SPRUCE;
      if (varC < 0.94) return s.mtnSpruceNarrow;
      return s.mtnSapling;
    }
    // Shade-tolerant regeneration saplings underneath mature canopy pockets
    if (isRegrowth && varC < 0.24) {
      return s.mtnSapling;
    }
    // Coherent sub-stand colonies (not random salt-and-pepper)
    if (groveNoise < 0.34) {
      // Moist coastal Sitka spruce / cedar / hemlock hollow
      if (varC < 0.36) return SPECIES_SITKA_SPRUCE;
      if (varC < 0.66) return SPECIES_WESTERN_HEMLOCK;
      if (varC < 0.90) return SPECIES_WESTERN_REDCEDAR;
      return varD > 0.55 && isMoist ? SPECIES_RED_ALDER : SPECIES_DOUGLAS_FIR;
    }
    if (groveNoise > 0.68) {
      // Towering Douglas-fir / hemlock ridge & old-growth stand
      if (varC < 0.52) return SPECIES_DOUGLAS_FIR;
      if (varC < 0.82) return SPECIES_WESTERN_HEMLOCK;
      if (varC < 0.94) return SPECIES_WESTERN_REDCEDAR;
      return SPECIES_SITKA_SPRUCE;
    }
    // Classic Forks/Olympic Peninsula mixed conifer rainforest
    if (varC < 0.34) return SPECIES_WESTERN_HEMLOCK;
    if (varC < 0.62) return SPECIES_DOUGLAS_FIR;
    if (varC < 0.80) return SPECIES_SITKA_SPRUCE;
    if (varC < 0.94) return SPECIES_WESTERN_REDCEDAR;
    return isMoist ? SPECIES_RED_ALDER : SPECIES_WESTERN_HEMLOCK;
  }

  if (identity === 'boreal_taiga') {
    // Pioneer birch & aspen in disturbance/regrowth/edges
    if (isRegrowth && varC > 0.54) {
      return varC > 0.78 ? s.aspen : s.birch;
    }
    if (isRiparian && varC > 0.56) {
      return varC > 0.78 ? s.alder : s.birch;
    }
    // Eurasian Siberian taiga introduces Siberian spruce alongside larch & Scots pine
    const useSiberian = eurasianBoreal01 > 0.25 && varD < eurasianBoreal01 * 0.68;
    if (groveNoise > 0.72 && varC > 0.36) return s.larch;
    if (groveNoise < 0.26 && varC > 0.34) return s.pine;
    if (varC > 0.86) return varD > 0.44 ? s.birch : s.aspen;
    if (varC > 0.72) return s.larch;
    if (varC > 0.56) return s.pine;
    if (useSiberian) return SPECIES_SIBERIAN_SPRUCE;
    return varC > 0.28 ? s.conifer : s.mtnSpruceNarrow;
  }

  if (identity === 'alpine_subalpine') {
    if (altRatio >= 0.86) {
      return varC < 0.76 ? s.dwarfPine : s.mtnPine;
    }
    if (groveNoise > 0.74 && varC < 0.38) return s.larch;
    if (isRegrowth && varC < 0.20) return s.mtnSapling;
    if (varC < 0.28) return s.mtnSpruceNarrow;
    if (varC < 0.52) return s.mtnSpruceFull;
    if (varC < 0.72) return s.mtnFir;
    if (varC < 0.88) return s.mtnPine;
    if (varC < 0.94) return s.larch;
    return s.mtnSapling;
  }

  if (identity === 'central_european_mixed') {
    // Moist banks & wet hollows -> alder/willow/birch
    if (isRiparian) {
      if (varC < 0.42) return s.alder;
      if (varC < 0.70) return s.willow;
      if (varC < 0.88) return s.birch;
      return s.aspen;
    }
    if (isRegrowth && varC > 0.54) {
      return varC > 0.78 ? s.aspen : s.birch;
    }
    // Cooler upper foothills favour European spruce + silver fir
    if (altRatio > 0.42) {
      if (varC < 0.34) return s.conifer;
      if (varC < 0.56) return s.mtnFir;
      if (varC < 0.74) return s.beech;
      if (varC < 0.86) return s.larch;
      return varC > 0.93 ? s.birch : s.maple;
    }
    // Lowland/hill mosaic: beech groves, oak-maple colonies, European spruce & silver fir pockets
    if (groveNoise < 0.34) {
      if (varC < 0.42) return s.beech;
      if (varC < 0.68) return s.broadleaf;
      if (varC < 0.82) return s.maple;
      return varC > 0.92 ? s.aspen : s.birch;
    }
    if (groveNoise > 0.70) {
      if (varC < 0.36) return s.conifer;
      if (varC < 0.54) return s.mtnFir;
      if (varC < 0.70) return s.pine;
      if (varC < 0.84) return s.beech;
      return varC > 0.92 ? s.larch : s.birch;
    }
    if (varC < 0.24) return s.beech;
    if (varC < 0.46) return s.broadleaf;
    if (varC < 0.60) return s.conifer;
    if (varC < 0.72) return s.maple;
    if (varC < 0.82) return s.mtnFir;
    if (varC < 0.90) return s.birch;
    if (varC < 0.96) return s.aspen;
    return s.pine;
  }

  // temperate_default fallback
  if (groveNoise < 0.40) {
    return varC < 0.46 ? s.conifer : varC < 0.68 ? s.pine : varC < 0.84 ? s.birch : s.aspen;
  }
  return varC < 0.38 ? s.broadleaf : varC < 0.64 ? s.beech : varC < 0.80 ? s.maple : s.birch;
}
