/**
 * Offline Köppen-inspired warm-belt climate lookup from latitude and longitude.
 *
 * Pure data/math module (zero Three.js / DOM dependencies).
 *
 * Regions:
 *  - temperate           (default cool/temperate: Central/Northern Europe, Transylvania, Alps, Eastern US, etc.)
 *  - mediterranean       (Csa/Csb: Mediterranean basin, coastal California, central Chile, SW Australia, Cape Town)
 *  - savanna             (Aw: African savannas, Brazilian Cerrado, Northern Australia savanna, Indian Deccan/Sahel edge)
 *  - hotDesert           (BWh: Sahara, Arabia, Iran/Thar edge, Sonoran/Mojave, Atacama, Namib/Kalahari, Outback)
 *  - tropicalRainforest  (Af/Am: Amazon, Congo, Maritime SE Asia / Borneo / Sumatra / New Guinea, Central America lowlands)
 *
 * Strict parity guarantee:
 *  Cool/temperate regions (including Transylvania ~46.5°N 24°E, Alps ~46.5°N 10°E,
 *  Carpathians, Northern/Central Europe, UK, Pacific NW, Eastern US, Japan north)
 *  evaluate to EXACTLY { temperate: 1, mediterranean: 0, savanna: 0, hotDesert: 0, tropicalRainforest: 0 }.
 *
 * Altitude override:
 *  High elevation inside warm countries smoothly shifts climate weights back toward temperate/cold.
 */

import { lookupTropicalParadiseWeight } from './tropicalParadiseBiome';

export type ClimateKind =
  | 'temperate'
  | 'mediterranean'
  | 'savanna'
  | 'hotDesert'
  | 'tropicalRainforest'
  | 'tropicalParadise';

export interface ClimateWeights {
  temperate: number;
  mediterranean: number;
  savanna: number;
  hotDesert: number;
  tropicalRainforest: number;
  tropicalParadise: number;
}

interface ClimateBox {
  kind: Exclude<ClimateKind, 'temperate' | 'tropicalParadise'>;
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
  /** Soft falloff width (degrees) outside the core box. */
  featherDeg: number;
  /** Optional relative strength multiplier (default 1). */
  strength?: number;
}

/**
 * Simplified Köppen-inspired regional boxes with soft borders.
 * Core boxes intentionally stop well south/away from the Alps (~45–48°N)
 * and Transylvania (~45.5–48°N, 22–26°E) so temperate parity is exact.
 */
const CLIMATE_BOXES: readonly ClimateBox[] = [
  // ---------------------------------------------------------------------------
  // MEDITERRANEAN (Csa / Csb)
  // ---------------------------------------------------------------------------
  // Iberian Peninsula (south, central & east coast; keeps Pyrenees/northern Basque cool)
  { kind: 'mediterranean', latMin: 35.8, latMax: 41.8, lonMin: -9.8, lonMax: 4.5, featherDeg: 1.8 },
  // Southern France (Provence / Languedoc / Corsica; strictly below Alps)
  { kind: 'mediterranean', latMin: 41.2, latMax: 43.9, lonMin: 2.0, lonMax: 9.8, featherDeg: 1.2 },
  // Italy (Tuscany south through Sicily & Sardinia; Po valley / Alps excluded)
  { kind: 'mediterranean', latMin: 36.4, latMax: 44.1, lonMin: 8.0, lonMax: 18.8, featherDeg: 1.1 },
  // Adriatic coast (Dalmatia, Montenegro, Albania — narrow coastal belt, well west/south of Carpathians)
  { kind: 'mediterranean', latMin: 39.5, latMax: 43.8, lonMin: 14.5, lonMax: 20.6, featherDeg: 1.2, strength: 0.9 },
  // Greece, Aegean, Crete & Cyprus
  { kind: 'mediterranean', latMin: 34.4, latMax: 41.4, lonMin: 19.2, lonMax: 34.8, featherDeg: 1.4 },
  // Western & southern Anatolia (Turkey coast)
  { kind: 'mediterranean', latMin: 36.0, latMax: 40.6, lonMin: 26.0, lonMax: 36.5, featherDeg: 1.4 },
  // Levant coast (Lebanon, coastal Syria, northern/coastal Israel)
  { kind: 'mediterranean', latMin: 31.2, latMax: 36.2, lonMin: 34.0, lonMax: 36.8, featherDeg: 1.2 },
  // North Africa Mediterranean coast (Morocco/Algeria/Tunisia coastal Tell & Atlas fringe)
  { kind: 'mediterranean', latMin: 32.0, latMax: 37.5, lonMin: -9.8, lonMax: 11.8, featherDeg: 1.5 },
  // Coastal California (San Diego to Mendocino)
  { kind: 'mediterranean', latMin: 32.2, latMax: 40.0, lonMin: -124.8, lonMax: -117.0, featherDeg: 1.8 },
  // Central Chile
  { kind: 'mediterranean', latMin: -37.5, latMax: -30.5, lonMin: -73.0, lonMax: -70.0, featherDeg: 1.6 },
  // South-West & South Australia (Perth & Adelaide belts)
  { kind: 'mediterranean', latMin: -35.8, latMax: -30.5, lonMin: 114.5, lonMax: 119.5, featherDeg: 1.6 },
  { kind: 'mediterranean', latMin: -37.2, latMax: -33.0, lonMin: 135.0, lonMax: 141.5, featherDeg: 1.6 },
  // Cape Town / Western Cape fynbos
  { kind: 'mediterranean', latMin: -35.0, latMax: -31.5, lonMin: 17.6, lonMax: 23.0, featherDeg: 1.4 },

  // ---------------------------------------------------------------------------
  // HOT DESERT (BWh)
  // ---------------------------------------------------------------------------
  // Sahara
  { kind: 'hotDesert', latMin: 16.0, latMax: 31.5, lonMin: -17.0, lonMax: 35.5, featherDeg: 2.5 },
  // Arabian Peninsula & southern Mesopotamia
  { kind: 'hotDesert', latMin: 12.5, latMax: 31.5, lonMin: 35.0, lonMax: 60.0, featherDeg: 2.2 },
  // Iran / Thar / Balochistan arid belt
  { kind: 'hotDesert', latMin: 23.0, latMax: 32.5, lonMin: 55.0, lonMax: 73.0, featherDeg: 2.2 },
  // Sonoran / Mojave / Baja California
  { kind: 'hotDesert', latMin: 22.5, latMax: 36.2, lonMin: -118.0, lonMax: -108.5, featherDeg: 2.0 },
  // Atacama / coastal Peru
  { kind: 'hotDesert', latMin: -28.0, latMax: -8.0, lonMin: -77.5, lonMax: -68.5, featherDeg: 1.8 },
  // Namib & Kalahari
  { kind: 'hotDesert', latMin: -29.5, latMax: -18.5, lonMin: 12.0, lonMax: 25.0, featherDeg: 2.2 },
  // Australian Outback
  { kind: 'hotDesert', latMin: -29.2, latMax: -19.5, lonMin: 116.5, lonMax: 141.0, featherDeg: 2.2 },

  // ---------------------------------------------------------------------------
  // SAVANNA (Aw)
  // ---------------------------------------------------------------------------
  // West/Central African savanna (Sahel south edge)
  { kind: 'savanna', latMin: 6.5, latMax: 14.5, lonMin: -17.0, lonMax: 38.0, featherDeg: 2.2 },
  // East & Southern African savanna (Serengeti, Kenya, Tanzania, Mozambique, Zimbabwe, Botswana)
  { kind: 'savanna', latMin: -25.0, latMax: 5.5, lonMin: 26.0, lonMax: 42.0, featherDeg: 2.2 },
  // Miombo / Angola / Zambia woodland savanna
  { kind: 'savanna', latMin: -19.5, latMax: -6.0, lonMin: 13.0, lonMax: 32.0, featherDeg: 2.0 },
  // Brazilian Cerrado & Venezuelan Llanos
  { kind: 'savanna', latMin: -20.5, latMax: -4.5, lonMin: -58.0, lonMax: -38.5, featherDeg: 2.2 },
  { kind: 'savanna', latMin: 3.5, latMax: 10.5, lonMin: -72.0, lonMax: -60.0, featherDeg: 2.0 },
  // Northern Australia tropical savanna
  { kind: 'savanna', latMin: -19.0, latMax: -11.0, lonMin: 122.0, lonMax: 146.5, featherDeg: 2.2 },
  // Indian Deccan / dry monsoon savanna
  { kind: 'savanna', latMin: 9.0, latMax: 22.0, lonMin: 73.0, lonMax: 86.0, featherDeg: 2.2 },

  // ---------------------------------------------------------------------------
  // TROPICAL RAINFOREST (Af / Am)
  // ---------------------------------------------------------------------------
  // Amazon Basin
  { kind: 'tropicalRainforest', latMin: -12.0, latMax: 5.5, lonMin: -78.0, lonMax: -46.0, featherDeg: 2.5 },
  // Congo Basin & West African Gulf of Guinea rainforest
  { kind: 'tropicalRainforest', latMin: -4.8, latMax: 6.2, lonMin: -11.0, lonMax: 29.0, featherDeg: 2.2 },
  // Central America / Panama / Chocó
  { kind: 'tropicalRainforest', latMin: 0.0, latMax: 16.0, lonMin: -92.0, lonMax: -75.0, featherDeg: 2.0 },
  // Maritime SE Asia (Sumatra, Borneo, Malay Peninsula, Sulawesi, Java, New Guinea)
  { kind: 'tropicalRainforest', latMin: -9.0, latMax: 14.0, lonMin: 95.0, lonMax: 150.0, featherDeg: 2.4 },
  // Eastern Madagascar rainforest
  { kind: 'tropicalRainforest', latMin: -23.0, latMax: -12.5, lonMin: 47.0, lonMax: 50.8, featherDeg: 1.5 },
];

function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/** Distance from value v to closed interval [lo, hi]; 0 when inside. */
function intervalDist(v: number, lo: number, hi: number): number {
  if (v < lo) return lo - v;
  if (v > hi) return v - hi;
  return 0;
}

function wrapLon(lon: number): number {
  let l = lon;
  while (l > 180) l -= 360;
  while (l < -180) l += 360;
  return l;
}

function boxInfluence(lat: number, lon: number, box: ClimateBox): number {
  const dLat = intervalDist(lat, box.latMin, box.latMax);
  const dLon = intervalDist(lon, box.lonMin, box.lonMax);
  const d = Math.hypot(dLat, dLon);
  if (d <= 0) return box.strength ?? 1;
  if (d >= box.featherDeg) return 0;
  return (box.strength ?? 1) * smoothstep01(1 - d / box.featherDeg);
}

/**
 * Pure geographic Köppen-inspired climate weights at (lat, lon) before altitude adjustment.
 * Weights always sum to 1.0.
 */
export function lookupClimateWeights(lat: number, lon: number): ClimateWeights {
  if (!Number.isFinite(lat)) {
    return {
      temperate: 1,
      mediterranean: 0,
      savanna: 0,
      hotDesert: 0,
      tropicalRainforest: 0,
      tropicalParadise: 0,
    };
  }
  const normLon = Number.isFinite(lon) ? wrapLon(lon) : 0;

  let med = 0;
  let sav = 0;
  let des = 0;
  let trf = 0;

  for (let i = 0; i < CLIMATE_BOXES.length; i++) {
    const box = CLIMATE_BOXES[i];
    const inf = boxInfluence(lat, normLon, box);
    if (inf <= 0) continue;
    switch (box.kind) {
      case 'mediterranean':
        if (inf > med) med = inf;
        break;
      case 'savanna':
        if (inf > sav) sav = inf;
        break;
      case 'hotDesert':
        if (inf > des) des = inf;
        break;
      case 'tropicalRainforest':
        if (inf > trf) trf = inf;
        break;
    }
  }

  // Rainforest slightly suppresses overlapping savanna edges; core hot desert excludes feathered Mediterranean fringes.
  if (trf > 0) sav *= 1 - trf * 0.65;
  if (des >= 0.95) med = 0;
  else if (des > 0) med *= 1 - des * 0.55;

  // Tropical Palm Paradise (Hawaii, Polynesia, Seychelles, Caribbean) — excluded on dry hot-desert/savanna coasts.
  let tp = lookupTropicalParadiseWeight(lat, normLon);
  if (tp > 0) {
    if (des >= 0.35) {
      tp = 0;
    } else if (des > 0) {
      tp *= 1 - des / 0.35;
    }
    if (sav >= 0.55) {
      tp = 0;
    } else if (sav > 0.25) {
      tp *= 1 - (sav - 0.25) / 0.30;
    }
    // Paradise overrides mainland rainforest overlap softly along humid island coasts.
    if (tp > 0 && trf > 0) trf *= 1 - tp * 0.72;
  }

  const warmSum = med + sav + des + trf + tp;
  if (warmSum <= 0) {
    return {
      temperate: 1,
      mediterranean: 0,
      savanna: 0,
      hotDesert: 0,
      tropicalRainforest: 0,
      tropicalParadise: 0,
    };
  }

  // Softly blend warm vs. temperate when near outer border; normalize to 1.0 when saturated.
  const warmTotal = warmSum >= 1 ? 1 : warmSum;
  const inv = warmTotal / warmSum;
  med *= inv;
  sav *= inv;
  des *= inv;
  trf *= inv;
  tp *= inv;
  const temperate = Math.max(0, 1 - warmTotal);

  return {
    temperate,
    mediterranean: med,
    savanna: sav,
    hotDesert: des,
    tropicalRainforest: trf,
    tropicalParadise: tp,
  };
}

/**
 * Altitude override: cold mountains inside warm regions (e.g., Atlas, Sierra Nevada,
 * Taurus, Kilimanjaro, Andes) progressively revert toward temperate/alpine climate.
 *
 * @param base      Geographic climate weights from `lookupClimateWeights`.
 * @param altRatio  Normalized local elevation ratio in [0..1] (e.g. map altitude or sea-level scaled).
 */
export function applyAltitudeClimateOverride(
  base: ClimateWeights,
  altRatio: number,
): ClimateWeights {
  if (base.temperate >= 1) return base;
  const a = Number.isFinite(altRatio) ? altRatio : 0;
  // Below 0.36 stays pure warm-belt; 0.36 -> 0.72 smoothly fades Mediterranean/savanna/rainforest back toward temperate.
  const keepDefault = a <= 0.36 ? 1 : 1 - smoothstep01((a - 0.36) / 0.36);
  // Hot desert plateaus (e.g. Sahara / Erg Chebbi ~700m, Mojave, Outback) stay arid longer (0.52 -> 0.86).
  const keepDesert = a <= 0.52 ? 1 : 1 - smoothstep01((a - 0.52) / 0.34);
  // Tropical Palm Paradise overrides temperate/conifer/alpine classification in lowlands and slopes.
  const keepParadise = a <= 0.88 ? 1 : 1 - smoothstep01((a - 0.88) / 0.25);
  if (keepDefault <= 0 && keepDesert <= 0 && keepParadise <= 0) {
    return {
      temperate: 1,
      mediterranean: 0,
      savanna: 0,
      hotDesert: 0,
      tropicalRainforest: 0,
      tropicalParadise: 0,
    };
  }
  const med = base.mediterranean * keepDefault;
  const sav = base.savanna * keepDefault;
  const des = base.hotDesert * keepDesert;
  const trf = base.tropicalRainforest * keepDefault;
  const tp = base.tropicalParadise * keepParadise;
  return {
    temperate: Math.max(0, 1 - (med + sav + des + trf + tp)),
    mediterranean: med,
    savanna: sav,
    hotDesert: des,
    tropicalRainforest: trf,
    tropicalParadise: tp,
  };
}

/**
 * Convenience combined lookup: geographic Köppen region with altitude override.
 * Pass `altRatio = 0` when querying pure lowland climate.
 */
export function estimateClimateWeights(
  lat: number,
  lon: number,
  altRatio = 0,
): ClimateWeights {
  return applyAltitudeClimateOverride(lookupClimateWeights(lat, lon), altRatio);
}

/** Returns the dominant climate kind for a weight vector. */
export function dominantClimateKind(w: ClimateWeights): ClimateKind {
  let best: ClimateKind = 'temperate';
  let bestV = w.temperate;
  if (w.mediterranean > bestV) {
    best = 'mediterranean';
    bestV = w.mediterranean;
  }
  if (w.savanna > bestV) {
    best = 'savanna';
    bestV = w.savanna;
  }
  if (w.hotDesert > bestV) {
    best = 'hotDesert';
    bestV = w.hotDesert;
  }
  if (w.tropicalRainforest > bestV) {
    best = 'tropicalRainforest';
    bestV = w.tropicalRainforest;
  }
  if (w.tropicalParadise > bestV) {
    best = 'tropicalParadise';
  }
  return best;
}
