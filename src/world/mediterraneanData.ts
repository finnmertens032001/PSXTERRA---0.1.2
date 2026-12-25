/**
 * Mediterranean scrub & woodland biome constants, species codes, and helpers.
 *
 * Pure data module (zero Three.js / DOM dependencies).
 *
 * Tree species (crossed planes with 2-3 procedural variants via billboard rows + tint/scale jitter):
 *  - Holm oak (Quercus ilex)         — dense dark evergreen rounded dome
 *  - Cork oak (Quercus suber)        — spreading crown + thick ridged ochre-grey cork bark
 *  - Aleppo pine (Pinus halepensis)  — airy, windswept pale-bark Mediterranean pine
 *  - Umbrella pine (Pinus pinea)     — tall straight trunk + flat dome stone-pine crown
 *  - Cypress (Cupressus sempervirens)— tall narrow columnar dark flame silhouette
 *
 * Ground flora / undergrowth:
 *  - maquisBush  — evergreen sage-olive garrigue/maquis shrub
 *  - rosemary    — woody upright stems with grey-green needles and subtle violet blooms
 */

export const FOREST_TYPE_MEDITERRANEAN = 10 as const;

export const SPECIES_HOLM_OAK = 21 as const;
export const SPECIES_CORK_OAK = 22 as const;
export const SPECIES_ALEPPO_PINE = 23 as const;
export const SPECIES_UMBRELLA_PINE = 24 as const;
export const SPECIES_CYPRESS = 25 as const;

export type MediterraneanSpeciesCode =
  | typeof SPECIES_HOLM_OAK
  | typeof SPECIES_CORK_OAK
  | typeof SPECIES_ALEPPO_PINE
  | typeof SPECIES_UMBRELLA_PINE
  | typeof SPECIES_CYPRESS;

export const MEDITERRANEAN_SPECIES_LIST: readonly MediterraneanSpeciesCode[] = [
  SPECIES_HOLM_OAK,
  SPECIES_CORK_OAK,
  SPECIES_ALEPPO_PINE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_CYPRESS,
] as const;

/** Billboard atlas row indices (placed immediately after existing rows 0..19). */
export const MED_BILLBOARD_ROW = {
  holmOak: 20,
  corkOak: 21,
  aleppoPine: 22,
  umbrellaPine: 23,
  cypress: 24,
} as const;

/** Biome-map RGB color for Mediterranean scrub/woodland (warm olive-sage). */
export const MEDITERRANEAN_MAP_COLOR: readonly [number, number, number] = [126, 140, 88];

/** Ground tint for pale rocky limestone Mediterranean soil (r/g kept <= 1.18 to pass shader clamp). */
export const MEDITERRANEAN_GROUND_TINT: readonly [number, number, number] = [1.06, 1.02, 0.88];

/** Legend swatch hex string matching map color. */
export const MEDITERRANEAN_SWATCH_HEX = '#7e8c58';

export function isMediterraneanSpecies(species: number): species is MediterraneanSpeciesCode {
  return (
    species === SPECIES_HOLM_OAK ||
    species === SPECIES_CORK_OAK ||
    species === SPECIES_ALEPPO_PINE ||
    species === SPECIES_UMBRELLA_PINE ||
    species === SPECIES_CYPRESS
  );
}

export function isMediterraneanConifer(species: number): boolean {
  return (
    species === SPECIES_ALEPPO_PINE ||
    species === SPECIES_UMBRELLA_PINE ||
    species === SPECIES_CYPRESS
  );
}

export function isMediterraneanBroadleaf(species: number): boolean {
  return species === SPECIES_HOLM_OAK || species === SPECIES_CORK_OAK;
}

export function medSpeciesToBillboardRow(species: number): number {
  switch (species) {
    case SPECIES_HOLM_OAK:
      return MED_BILLBOARD_ROW.holmOak;
    case SPECIES_CORK_OAK:
      return MED_BILLBOARD_ROW.corkOak;
    case SPECIES_ALEPPO_PINE:
      return MED_BILLBOARD_ROW.aleppoPine;
    case SPECIES_UMBRELLA_PINE:
      return MED_BILLBOARD_ROW.umbrellaPine;
    case SPECIES_CYPRESS:
      return MED_BILLBOARD_ROW.cypress;
    default:
      return MED_BILLBOARD_ROW.holmOak;
  }
}

export function medSpeciesBaseWidthRatio(species: number): number {
  switch (species) {
    case SPECIES_HOLM_OAK:
      return 0.78;
    case SPECIES_CORK_OAK:
      return 0.86;
    case SPECIES_ALEPPO_PINE:
      return 0.72;
    case SPECIES_UMBRELLA_PINE:
      return 0.90;
    case SPECIES_CYPRESS:
      return 0.24;
    default:
      return 0.76;
  }
}

export function medSpeciesTrunkRadius(species: number, heightM: number): number {
  switch (species) {
    case SPECIES_HOLM_OAK:
      return Math.max(0.24, Math.min(0.62, heightM * 0.036));
    case SPECIES_CORK_OAK:
      return Math.max(0.28, Math.min(0.72, heightM * 0.042));
    case SPECIES_ALEPPO_PINE:
      return Math.max(0.20, Math.min(0.48, heightM * 0.028));
    case SPECIES_UMBRELLA_PINE:
      return Math.max(0.26, Math.min(0.60, heightM * 0.032));
    case SPECIES_CYPRESS:
      return Math.max(0.18, Math.min(0.38, heightM * 0.022));
    default:
      return Math.max(0.22, Math.min(0.55, heightM * 0.032));
  }
}

export function medSpeciesCanopyColorRgb(species: number): [number, number, number] {
  switch (species) {
    case SPECIES_HOLM_OAK:
      return [62, 78, 48];
    case SPECIES_CORK_OAK:
      return [86, 98, 56];
    case SPECIES_ALEPPO_PINE:
      return [78, 98, 54];
    case SPECIES_UMBRELLA_PINE:
      return [56, 82, 46];
    case SPECIES_CYPRESS:
      return [40, 56, 38];
    default:
      return [68, 84, 52];
  }
}

export function medSpeciesHeightBounds(species: number): { min: number; max: number } {
  switch (species) {
    case SPECIES_HOLM_OAK:
      return { min: 6.5, max: 14.5 };
    case SPECIES_CORK_OAK:
      return { min: 7.0, max: 15.0 };
    case SPECIES_ALEPPO_PINE:
      return { min: 8.5, max: 17.5 };
    case SPECIES_UMBRELLA_PINE:
      return { min: 10.5, max: 21.0 };
    case SPECIES_CYPRESS:
      return { min: 8.0, max: 18.5 };
    default:
      return { min: 7.0, max: 15.0 };
  }
}

/**
 * Deterministic species picker producing realistic mixed Mediterranean stands:
 * holm oak & Aleppo pine dominant, cork oak in patches, umbrella pine groves,
 * and scattered sentinel cypress accents.
 */
export function pickMediterraneanSpecies(
  groveNoise: number,
  varC: number,
): MediterraneanSpeciesCode {
  if (groveNoise > 0.68) {
    if (varC < 0.42) return SPECIES_UMBRELLA_PINE;
    if (varC < 0.72) return SPECIES_CYPRESS;
    return SPECIES_ALEPPO_PINE;
  }
  if (groveNoise < 0.28) {
    if (varC < 0.46) return SPECIES_CORK_OAK;
    if (varC < 0.84) return SPECIES_HOLM_OAK;
    return SPECIES_CYPRESS;
  }
  if (varC < 0.30) return SPECIES_HOLM_OAK;
  if (varC < 0.52) return SPECIES_CORK_OAK;
  if (varC < 0.74) return SPECIES_ALEPPO_PINE;
  if (varC < 0.90) return SPECIES_UMBRELLA_PINE;
  return SPECIES_CYPRESS;
}
