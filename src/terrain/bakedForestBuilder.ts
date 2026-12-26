/**
 * Pure biome-mask-to-ForestField builder shared by mapWorker (baking) and HeightfieldWorld (legacy/fallback).
 * ZERO Three.js or DOM imports.
 */

import { clamp, smoothstep } from '../core/math';
import { fbm2D } from '../core/noise';
import {
  computeAlpineZoneWeights,
  computeLocalTreeLineM,
  sampleKrummholzPatchNoise,
} from '../world/alpineZones';
import {
  computeBiomeScaleFactor,
  computeBiomeSeed,
  computeMapEcology,
  FOREST_TYPE_ALPINE,
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_MEDITERRANEAN,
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
  FOREST_WEIGHT_COUNT,
} from '../world/biomeEcology';
import { pickMediterraneanSpecies } from '../world/mediterraneanData';
import {
  pickPalmSpecies,
  pickRainforestSpecies,
  pickSavannaSpecies,
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
} from '../world/warmBiomeData';
import {
  computeOasisTreeDensityFactor,
  OASIS_OUTER_MARGIN_MAX_M,
} from '../world/oasisBiome';
import { estimateClimateWeights } from '../world/climate';
import {
  computeRegionalEcologyProfile,
  evaluateRegionalEcologyAt,
  pickRegionalIdentityForTree,
  pickRegionalTreeSpecies,
} from '../world/regionalEcology';
import {
  FOREST_FIELD_SIZE,
  SPECIES_ALDER,
  SPECIES_ASPEN,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DWARF_PINE,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_NONE,
  SPECIES_OLD_OAK,
  SPECIES_PINE,
  SPECIES_WILLOW,
  type ForestField,
} from '../world/forestField';
import type { SunnyGladeSite } from '../world/sunnyGlade';
import { sampleHeightfieldWorld } from './heightfield';
import {
  BANK_GRAVEL,
  BANK_MUD,
  BANK_REEDS,
  BANK_ROCK,
  BANK_SAND,
  BANK_SANDY_MUD,
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_SOIL,
  BIOME_WATER,
  type BankCode,
  type MapEcologySnapshot,
  type WaterTile,
  type WaterTileMeta,
} from './mapTypes';
import { sampleWaterSdfWorld } from './waterSdf';
import { indexWaterTiles, sampleWaterTilesWithMargin } from './waterTiles';

export interface BiomeForestInput {
  lat: number;
  lon?: number;
  sizeM: number;
  halfM: number;
  gridSize: number;
  spacingM: number;
  heights: Float32Array;
  activeWaterSurface: Float32Array;
  waterSdfSize: number;
  waterSdf?: Float32Array;
  waterTileMeta?: WaterTileMeta;
  waterTiles?: WaterTile[];
  waterTileMap?: Map<number, WaterTile>;
  biomeMask: Uint8Array;
  bankMask: Uint8Array;
  bankWeight: Uint8Array;
  treeLineM: number;
  /** Shared ecology snapshot produced once for 2D view, 3D preview, shader, and tree baking. */
  ecology?: MapEcologySnapshot;
  /** Optional baked Mountain Conifer glades used when recomputing ecology fallback. */
  mountainConiferGlades?: ReadonlyArray<SunnyGladeSite>;
  /** Optional rasterized OSM orchard/oasis mask (0=none, 1=olive, 2=orange, 3=oasis, 4=other). */
  orchardMask?: Uint8Array;
  orchardMaskSize?: number;
}

function speciesForForestType(fType: number, detail: number): number {
  if (fType === FOREST_TYPE_ALPINE) return SPECIES_DWARF_PINE;
  if (fType === FOREST_TYPE_MEDITERRANEAN) return pickMediterraneanSpecies(detail, (detail * 3.17) % 1);
  if (fType === FOREST_TYPE_OLIVE_GROVE) return SPECIES_OLIVE_TREE;
  if (fType === FOREST_TYPE_ORANGE_GROVE) return SPECIES_ORANGE_TREE;
  if (fType === FOREST_TYPE_PALM_COAST) return pickPalmSpecies(detail);
  if (fType === FOREST_TYPE_SAVANNA) return pickSavannaSpecies(detail);
  if (fType === FOREST_TYPE_HOT_DESERT) return SPECIES_NONE;
  if (fType === FOREST_TYPE_RAINFOREST) return pickRainforestSpecies(detail, (detail * 2.71) % 1);
  if (fType === FOREST_TYPE_MOUNTAIN_CONIFER) {
    if (detail < 0.28) return SPECIES_MTN_SPRUCE_NARROW;
    if (detail < 0.54) return SPECIES_MTN_SPRUCE_FULL;
    if (detail < 0.72) return SPECIES_MTN_FIR;
    if (detail < 0.85) return SPECIES_MTN_PINE;
    if (detail < 0.93) return SPECIES_LARCH;
    return SPECIES_MTN_SAPLING;
  }
  if (fType === FOREST_TYPE_RIPARIAN) {
    if (detail > 0.62) return SPECIES_WILLOW;
    if (detail > 0.30) return SPECIES_ALDER;
    return detail > 0.14 ? SPECIES_BIRCH : SPECIES_ASPEN;
  }
  if (fType === FOREST_TYPE_WETLAND) {
    if (detail < 0.36) return SPECIES_ALDER;
    if (detail < 0.64) return SPECIES_WILLOW;
    if (detail < 0.80) return SPECIES_BIRCH;
    if (detail < 0.90) return SPECIES_ASPEN;
    return SPECIES_CONIFER;
  }
  if (fType === FOREST_TYPE_BOREAL) {
    if (detail > 0.88) return SPECIES_BIRCH;
    if (detail > 0.82) return SPECIES_ASPEN;
    if (detail > 0.72) return SPECIES_LARCH;
    if (detail > 0.58) return SPECIES_PINE;
    return SPECIES_CONIFER;
  }
  if (fType === FOREST_TYPE_PINE_HEATH) {
    if (detail > 0.84) return SPECIES_BIRCH;
    if (detail > 0.76) return SPECIES_ASPEN;
    if (detail > 0.68) return SPECIES_LARCH;
    return SPECIES_PINE;
  }
  if (fType === FOREST_TYPE_BROADLEAF) {
    if (detail > 0.84) return SPECIES_BIRCH;
    if (detail > 0.76) return SPECIES_ASPEN;
    if (detail > 0.60) return SPECIES_MAPLE;
    if (detail > 0.34) return SPECIES_BEECH;
    return SPECIES_BROADLEAF;
  }
  // Mixed woods
  if (detail < 0.26) return SPECIES_CONIFER;
  if (detail < 0.36) return SPECIES_PINE;
  if (detail < 0.44) return SPECIES_LARCH;
  if (detail < 0.60) return SPECIES_BEECH;
  if (detail < 0.74) return SPECIES_BROADLEAF;
  if (detail < 0.84) return SPECIES_MAPLE;
  if (detail < 0.92) return SPECIES_BIRCH;
  return SPECIES_ASPEN;
}

export function buildForestFieldFromBiomeMaskPure(data: BiomeForestInput): ForestField {
  const n = FOREST_FIELD_SIZE;
  const total = n * n;
  const density = new Uint8Array(total);
  const species = new Uint8Array(total);
  const heightScale = new Uint8Array(total);
  const heightFactor = new Uint8Array(total);
  const shrubDensity = new Uint8Array(total);
  const forestType = new Uint8Array(total);
  const typeWeights = new Uint8Array(total * FOREST_WEIGHT_COUNT);

  const tileMap =
    data.waterTileMap ??
    (data.waterTileMeta && data.waterTiles && data.waterTiles.length > 0
      ? indexWaterTiles(data.waterTileMeta, data.waterTiles)
      : null);

  // Reuse the single shared ecology snapshot when available; otherwise compute it identically here.
  const eco =
    data.ecology ??
    computeMapEcology({
      heights: data.heights,
      gridSize: data.gridSize,
      sizeM: data.sizeM,
      biomeMask: data.biomeMask,
      bankMask: data.bankMask,
      bankWeight: data.bankWeight,
      activeWaterSurface: data.activeWaterSurface,
      waterSdf: data.waterSdf,
      waterSdfSize: data.waterSdfSize,
      lat: data.lat,
      lon: data.lon,
      treeLineM: data.treeLineM,
      mountainConiferGlades: data.mountainConiferGlades,
      orchardMask: data.orchardMask,
      orchardMaskSize: data.orchardMaskSize,
      outSize: n,
    });

  const es = eco.size;
  const gs = data.gridSize;
  const treeLineM = data.treeLineM;
  const slopeStepCells = Math.max(1, Math.round(8 / Math.max(1, data.spacingM)));
  const seed = computeBiomeSeed(data.lat, data.lon ?? 0);
  const scale = computeBiomeScaleFactor(data.sizeM);
  const regionalIdentity = computeRegionalEcologyProfile(data.lat, data.lon ?? 0);
  const regionalSpeciesCodes = {
    conifer: SPECIES_CONIFER,
    pine: SPECIES_PINE,
    larch: SPECIES_LARCH,
    broadleaf: SPECIES_BROADLEAF,
    beech: SPECIES_BEECH,
    maple: SPECIES_MAPLE,
    birch: SPECIES_BIRCH,
    aspen: SPECIES_ASPEN,
    alder: SPECIES_ALDER,
    willow: SPECIES_WILLOW,
    oldOak: SPECIES_OLD_OAK,
    dwarfPine: SPECIES_DWARF_PINE,
    mtnSpruceNarrow: SPECIES_MTN_SPRUCE_NARROW,
    mtnSpruceFull: SPECIES_MTN_SPRUCE_FULL,
    mtnFir: SPECIES_MTN_FIR,
    mtnPine: SPECIES_MTN_PINE,
    mtnSapling: SPECIES_MTN_SAPLING,
  };
  let sum = 0;

  for (let z = 0; z < n; z++) {
    const wz = -data.halfM + ((z + 0.5) / n) * data.sizeM;
    const sz = Math.min(gs - 1, Math.round((z / (n - 1)) * (gs - 1)));
    const szN = Math.max(0, sz - slopeStepCells);
    const szS = Math.min(gs - 1, sz + slopeStepCells);
    const dyFineM = Math.max(1, (szS - szN) * data.spacingM);
    const efz = (z / Math.max(1, n - 1)) * (es - 1);
    const ez0 = Math.min(es - 1, Math.floor(efz));
    const ez1 = Math.min(es - 1, ez0 + 1);
    const etz = efz - ez0;
    const ez = Math.min(es - 1, Math.round(efz));

    for (let x = 0; x < n; x++) {
      const wx = -data.halfM + ((x + 0.5) / n) * data.sizeM;
      const idx = z * n + x;
      const sx = Math.min(gs - 1, Math.round((x / (n - 1)) * (gs - 1)));
      const sIdx = sz * gs + sx;
      const efx = (x / Math.max(1, n - 1)) * (es - 1);
      const ex0 = Math.min(es - 1, Math.floor(efx));
      const ex1 = Math.min(es - 1, ex0 + 1);
      const etx = efx - ex0;
      const ex = Math.min(es - 1, Math.round(efx));
      const eIdx = ez * es + ex;
      const e00 = ez0 * es + ex0;
      const e10 = ez0 * es + ex1;
      const e01 = ez1 * es + ex0;
      const e11 = ez1 * es + ex1;
      const ecoBilerp = (arr: Uint8Array) =>
        ((arr[e00] * (1 - etx) + arr[e10] * etx) * (1 - etz) +
          (arr[e01] * (1 - etx) + arr[e11] * etx) * etz) /
        255;

      const wSurf = data.activeWaterSurface[sIdx];
      const elev = sampleHeightfieldWorld(data.heights, gs, data.sizeM, wx, wz);
      const sdfD =
        data.waterTileMeta && tileMap
          ? sampleWaterTilesWithMargin(data.waterTileMeta, tileMap, wx, wz, 24)
          : data.waterSdf && data.waterSdfSize >= 8
            ? sampleWaterSdfWorld(data.waterSdf, data.waterSdfSize, data.sizeM, wx, wz)
            : Infinity;

      const sxW = Math.max(0, sx - slopeStepCells);
      const sxE = Math.min(gs - 1, sx + slopeStepCells);
      const dxFineM = Math.max(1, (sxE - sxW) * data.spacingM);
      const dhdx = (data.heights[sz * gs + sxE] - data.heights[sz * gs + sxW]) / dxFineM;
      const dhdz = (data.heights[szS * gs + sx] - data.heights[szN * gs + sx]) / dyFineM;
      const slopeDeg = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;

      const b = eco.warpedBiomeMask[eIdx];
      const fType = eco.forestTypes[eIdx];
      const ecoEdge = ecoBilerp(eco.edgeFactor);
      const ecoHeight = ecoBilerp(eco.heightFactor);
      const ecoShrub = ecoBilerp(eco.shrubFactor);
      const bank = data.bankMask[sIdx] as BankCode;
      const bw = data.bankWeight[sIdx];

      // Bilinearly interpolate shared 6-channel weights so tree species mix smoothly with zero grid jumps
      const dstWOff = idx * FOREST_WEIGHT_COUNT;
      const w00 = e00 * FOREST_WEIGHT_COUNT;
      const w10 = e10 * FOREST_WEIGHT_COUNT;
      const w01 = e01 * FOREST_WEIGHT_COUNT;
      const w11 = e11 * FOREST_WEIGHT_COUNT;
      for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) {
        const v0 = eco.typeWeights[w00 + k] * (1 - etx) + eco.typeWeights[w10 + k] * etx;
        const v1 = eco.typeWeights[w01 + k] * (1 - etx) + eco.typeWeights[w11 + k] * etx;
        typeWeights[dstWOff + k] = Math.round(clamp(v0 * (1 - etz) + v1 * etz, 0, 255));
      }

      // Wavy local treeline & alpine zones (low mountains below treeline stay completely untouched)
      const tlBase = Math.max(120, treeLineM);
      const tlAmp = Math.min(115, Math.max(24, tlBase * 0.085));
      const mayBeAlpine = elev >= (tlBase - tlAmp) * 0.74;
      const localTl = mayBeAlpine ? computeLocalTreeLineM(wx, wz, treeLineM, seed) : tlBase;
      const kz = mayBeAlpine
        ? computeAlpineZoneWeights(elev, localTl, sampleKrummholzPatchNoise(wx, wz, seed))
        : computeAlpineZoneWeights(elev, localTl, 0.5);

      const cw = estimateClimateWeights(data.lat, data.lon ?? 0, kz.altRatio);
      const warmClimateActive = 1 - cw.temperate >= 0.25;
      const isWarmFType =
        fType === FOREST_TYPE_MEDITERRANEAN ||
        fType === FOREST_TYPE_OLIVE_GROVE ||
        fType === FOREST_TYPE_ORANGE_GROVE ||
        fType === FOREST_TYPE_PALM_COAST ||
        fType === FOREST_TYPE_SAVANNA ||
        fType === FOREST_TYPE_HOT_DESERT ||
        fType === FOREST_TYPE_RAINFOREST;
      const isDesertOrOasis =
        cw.hotDesert >= 0.25 ||
        fType === FOREST_TYPE_HOT_DESERT ||
        fType === FOREST_TYPE_PALM_COAST;

      // Hard safety guards: never spawn inside real water, confirmed ocean, or steep cliffs;
      // above the wavy treeline only subalpine dwarf mountain pine patches are allowed (never in warm/desert zones).
      const isConfirmedOcean = eco.oceanMask?.[eIdx] === 1;
      if (Number.isFinite(wSurf) || isConfirmedOcean || b === BIOME_WATER || slopeDeg >= 50) {
        continue;
      }
      if (!kz.allowTallTrees && (kz.dwarfPinePatch < 0.16 || isWarmFType || warmClimateActive)) {
        shrubDensity[idx] = Math.round(clamp(Math.max(0.45, ecoShrub), 0.40, 0.88) * 255);
        continue;
      }

      // Sunny Glade clearing: open wildflower meadow (no canopy trees, temperate only)
      if (fType === FOREST_TYPE_SUNNY_GLADE && !warmClimateActive) {
        forestType[idx] = FOREST_TYPE_SUNNY_GLADE;
        density[idx] = 0;
        heightFactor[idx] = 0;
        shrubDensity[idx] = Math.round(clamp(ecoShrub, 0.35, 0.85) * 255);
        continue;
      }

      // Organic shoreline noise so forest clearings around ponds/lakes/rivers never form uniform rings
      const shoreWobble =
        (fbm2D(wx * 0.013, wz * 0.013, 2, seed + 6143) - 0.5) * 8.0 +
        (fbm2D(wx * 0.031, wz * 0.031, 2, seed + 7919) - 0.5) * 4.0;
      const isSandyMudShore = bank === BANK_SANDY_MUD;
      const isMoistBank = bank === BANK_MUD || bank === BANK_REEDS || bank === BANK_SAND || isSandyMudShore;
      const isRiparianForest = fType === FOREST_TYPE_WETLAND || fType === FOREST_TYPE_RIPARIAN;

      // Sparse riparian willow/alder/birch fringe along moist river/lake/pond banks (temperate zones only)
      // (pushed well behind the wide open sand/mudflat & reed belt on BANK_SANDY_MUD)
      const ripMinSdf = (isSandyMudShore ? 26.0 : 4.2) + shoreWobble * 0.25;
      const ripMaxSdf = (isSandyMudShore ? 56.0 : 24.0) + shoreWobble * 0.5;
      if (
        !isDesertOrOasis &&
        !isWarmFType &&
        !warmClimateActive &&
        Number.isFinite(sdfD) &&
        sdfD >= ripMinSdf &&
        sdfD <= ripMaxSdf &&
        bw > 0 &&
        elev < treeLineM * 0.72 &&
        isMoistBank &&
        ecoEdge < 0.34
      ) {
        const rn = fbm2D(wx * 0.011, wz * 0.011, 2, seed + 6143);
        const shoreFade = clamp((sdfD - (ripMinSdf - 0.2)) / (isSandyMudShore ? 10.0 : 5.5), 0, 1);
        const outerFade = clamp((ripMaxSdf + 1.0 - sdfD) / (isSandyMudShore ? 14.0 : 9.0), 0, 1);
        const ripGate = shoreFade * outerFade;
        if (rn > 0.44 && ripGate > 0.08) {
          const rd = clamp((rn - 0.44) * 0.82 * ripGate, 0.05, 0.30);
          density[idx] = Math.round(rd * 255);
          species[idx] = rn > 0.72 ? SPECIES_WILLOW : rn > 0.58 ? SPECIES_ALDER : SPECIES_BIRCH;
          forestType[idx] = FOREST_TYPE_RIPARIAN;
          heightScale[idx] = Math.round(clamp(0.45 + rn * 0.35, 0.25, 0.85) * 255);
          heightFactor[idx] = Math.round(clamp(0.55 + rn * 0.35, 0.40, 0.90) * 255);
          shrubDensity[idx] = Math.round(clamp(0.46 + rn * 0.34, 0.25, 0.85) * 255);
          sum += rd;
          continue;
        }
      }

      // Smooth organic water-proximity density ramp (replaces hard knife-edge wall around ponds/lakes/rivers)
      const nearClearM = (isSandyMudShore ? 28.0 : isRiparianForest ? 4.2 : 6.2) + shoreWobble * (isSandyMudShore ? 0.65 : 0.32);
      const fullForestM = (isSandyMudShore ? 58.0 : isRiparianForest ? 13.5 : 22.0) + shoreWobble * (isSandyMudShore ? 1.1 : 0.65);
      const sdfRampT = Number.isFinite(sdfD)
        ? clamp((sdfD - nearClearM) / Math.max(4.0, fullForestM - nearClearM), 0, 1)
        : 1.0;
      const sdfDensityMult = sdfRampT * sdfRampT * (3 - 2 * sdfRampT);
      const isStonyShore = bank === BANK_ROCK || bank === BANK_GRAVEL;
      const bankSoftLimit = isSandyMudShore ? 58 : isStonyShore ? 82 : isRiparianForest ? 175 : 135;
      const bankFullLimit = isSandyMudShore ? 14 : isStonyShore ? 18 : isRiparianForest ? 80 : 48;
      const bankRampT = clamp((bankSoftLimit - bw) / Math.max(16, bankSoftLimit - bankFullLimit), 0, 1);
      const bankDensityMult = bankRampT * bankRampT * (3 - 2 * bankRampT);
      const waterEdgeMult = Math.min(sdfDensityMult, bankDensityMult);
      if (waterEdgeMult <= 0.01) {
        // Keep stony/rocky beaches bare; keep reeds/shrubs behind bare sand/mudflat aprons
        if (isStonyShore) {
          shrubDensity[idx] = bw > 95 ? 0 : Math.round(clamp((95 - bw) / 95, 0, 0.22) * 255);
        } else if (isSandyMudShore) {
          shrubDensity[idx] = bw > 88 ? 0 : Math.round(clamp((88 - bw) / 88, 0.0, 0.52) * 255);
        } else {
          shrubDensity[idx] = Math.round(clamp(Math.max(0.32, ecoShrub * 0.85), 0.22, 0.82) * 255);
        }
        continue;
      }

      const detail = fbm2D(wx * (0.0065 / Math.max(0.35, scale)), wz * (0.0065 / Math.max(0.35, scale)), 2, seed + 5237);
      const standNoise = fbm2D(wx * (0.0024 / Math.max(0.35, scale)), wz * (0.0024 / Math.max(0.35, scale)), 3, seed + 5119);
      const slopeEase = slopeDeg > 41 ? clamp((50 - slopeDeg) / 9, 0, 1) : 1;

      if (!kz.allowTallTrees && kz.dwarfPinePatch >= 0.16 && !isWarmFType && !warmClimateActive) {
        // Patchy subalpine krummholz dwarf mountain pine hugging & slightly crossing wavy treeline
        const d = clamp(kz.dwarfPinePatch * 0.56 * slopeEase * waterEdgeMult, 0.04, 0.58);
        density[idx] = Math.round(d * 255);
        forestType[idx] = FOREST_TYPE_ALPINE;
        species[idx] = SPECIES_DWARF_PINE;
        heightScale[idx] = Math.round(clamp(0.24 + kz.dwarfPinePatch * 0.34, 0.22, 0.58) * 255);
        heightFactor[idx] = Math.round(clamp(0.32 + kz.dwarfPinePatch * 0.35, 0.28, 0.65) * 255);
        shrubDensity[idx] = Math.round(clamp(0.58 + kz.subalpine * 0.32, 0.48, 0.92) * 255);
        sum += d;
      } else if (fType === FOREST_TYPE_HOT_DESERT) {
        // Hot desert dunes & gravel plains: strictly zero trees away from oasis water
        density[idx] = 0;
        forestType[idx] = FOREST_TYPE_HOT_DESERT;
        shrubDensity[idx] = Math.round(0.08 * 255);
      } else if (b === BIOME_FOREST || ecoEdge >= 0.01) {
        const edgeCoreT = clamp((ecoEdge - 0.08) / 0.38, 0, 1);
        const edgeCoreBlend = edgeCoreT * edgeCoreT * (3 - 2 * edgeCoreT);
        const rawCoreVar = clamp(0.72 + standNoise * 0.26 + (detail - 0.5) * 0.14, 0.52, 0.98);
        const coreVar = 1.0 + (rawCoreVar - 1.0) * edgeCoreBlend;
        const zoneDensityMult = fType === FOREST_TYPE_ALPINE ? 1.0 : kz.tallTreeDensityScale;
        // Woodland wetlands open into natural marshy clearings mixed with dense alder/willow copses
        const wetlandGapMod =
          fType === FOREST_TYPE_WETLAND
            ? standNoise < 0.44
              ? 0.24
              : clamp(0.45 + (standNoise - 0.44) * 1.15, 0.45, 0.86)
            : 1.0;
        const isPalmOasis = fType === FOREST_TYPE_PALM_COAST;
        const oasisRingMult =
          isPalmOasis && Number.isFinite(sdfD) && sdfD < OASIS_OUTER_MARGIN_MAX_M
            ? computeOasisTreeDensityFactor(sdfD)
            : 1.0;
        const regionalActive =
          !isDesertOrOasis &&
          !isWarmFType &&
          !warmClimateActive &&
          regionalIdentity.dominantId !== 'temperate_default' &&
          fType !== FOREST_TYPE_ALPINE &&
          fType !== FOREST_TYPE_WETLAND &&
          fType !== FOREST_TYPE_RIPARIAN &&
          fType !== FOREST_TYPE_MOUNTAIN_CONIFER;
        const regDenseMod = regionalActive ? regionalIdentity.densityMult : 1.0;
        const d = isPalmOasis
          ? clamp((0.68 + standNoise * 0.28) * slopeEase * Math.max(0.45, oasisRingMult), 0.14, 0.96)
          : clamp(ecoEdge * coreVar * slopeEase * zoneDensityMult * wetlandGapMod * waterEdgeMult * regDenseMod, 0, 0.98);
        const blendToRiparian =
          isMoistBank &&
          waterEdgeMult < 0.72 &&
          elev < treeLineM * 0.72 &&
          !isDesertOrOasis &&
          !isWarmFType &&
          !warmClimateActive;
        density[idx] = Math.round(d * 255);
        forestType[idx] = blendToRiparian && detail > 0.32 ? FOREST_TYPE_RIPARIAN : fType;
        let pickedSp =
          blendToRiparian && detail > 0.28
            ? (detail > 0.74 ? SPECIES_WILLOW : detail > 0.50 ? SPECIES_ALDER : detail > 0.38 ? SPECIES_BIRCH : SPECIES_ASPEN)
            : fType === FOREST_TYPE_NONE
              ? isDesertOrOasis
                ? SPECIES_NONE
                : warmClimateActive
                  ? cw.mediterranean > 0.25
                    ? pickMediterraneanSpecies(detail, (detail * 3.17) % 1)
                    : cw.savanna > 0.25
                      ? pickSavannaSpecies(detail)
                      : cw.tropicalRainforest > 0.25
                        ? pickRainforestSpecies(detail, (detail * 2.71) % 1)
                        : cw.tropicalParadise > 0.25
                          ? SPECIES_NONE
                          : SPECIES_NONE
                  : kz.altRatio > 0.78
                    ? SPECIES_DWARF_PINE
                    : detail > 0.5
                      ? SPECIES_BIRCH
                      : SPECIES_BROADLEAF
              : kz.upperForest > 0.35 && fType !== FOREST_TYPE_ALPINE && !isWarmFType && !warmClimateActive
                ? (detail > 0.78
                    ? SPECIES_DWARF_PINE
                    : fType === FOREST_TYPE_MOUNTAIN_CONIFER
                      ? speciesForForestType(fType, detail)
                      : SPECIES_CONIFER)
                : cw.tropicalParadise > 0.25
                  ? SPECIES_NONE
                  : speciesForForestType(fType, detail);
        if (regionalActive && !blendToRiparian && pickedSp !== SPECIES_NONE && pickedSp !== SPECIES_DWARF_PINE) {
          const localRegW = evaluateRegionalEcologyAt(regionalIdentity, kz.altRatio, 0);
          const regId = pickRegionalIdentityForTree(localRegW, (detail * 1.73 + standNoise * 0.41) % 1);
          if (regId !== 'temperate_default') {
            pickedSp = pickRegionalTreeSpecies({
              identity: regId,
              groveNoise: standNoise,
              varC: detail,
              varD: (detail * 3.17 + standNoise * 1.37) % 1,
              altRatio: kz.altRatio,
              moisture: clamp(0.42 + regionalIdentity.moistureBias + (Number.isFinite(sdfD) && sdfD < 45 ? 0.22 : 0), 0, 1),
              waterDistM: Number.isFinite(sdfD) ? sdfD : 999,
              isRegrowth: d < 0.38,
              isEdge: ecoEdge < 0.35,
              eurasianBoreal01: regionalIdentity.eurasianBoreal01,
              speciesCodes: regionalSpeciesCodes,
            });
          }
        }
        species[idx] = pickedSp;

        // Mature height variation in cores; trees near water margins naturally taper slightly younger/shorter
        const shoreHeightTaper = isPalmOasis ? 0.84 + 0.16 * waterEdgeMult : 0.72 + 0.28 * waterEdgeMult;
        const regHeightMod = regionalActive ? regionalIdentity.heightMult : 1.0;
        const baseVar = (b === BIOME_FOREST ? 0.56 + standNoise * 0.42 : 0.48 + standNoise * 0.38) * shoreHeightTaper * regHeightMod;
        const spScale =
          species[idx] === SPECIES_DWARF_PINE
            ? clamp(0.24 + kz.dwarfPinePatch * 0.34, 0.22, 0.58)
            : clamp(baseVar, 0.30, 1.0);
        heightScale[idx] = Math.round(spScale * 255);
        heightFactor[idx] = Math.round(
          clamp(
            isPalmOasis ? 0.94 : ecoHeight * shoreHeightTaper * (fType === FOREST_TYPE_ALPINE ? 1.0 : kz.spruceHeightScale),
            0.16,
            1.0,
          ) * 255,
        );
        shrubDensity[idx] = Math.round(
          clamp(
            isPalmOasis
              ? 0.84 + (detail - 0.5) * 0.16
              : Math.max(ecoShrub, kz.subalpine * 0.78, (1 - waterEdgeMult) * 0.58) * slopeEase + (detail - 0.5) * 0.14,
            0.12,
            0.96,
          ) * 255,
        );
        sum += d;
      } else if (b === BIOME_GRASS || b === BIOME_SOIL) {
        if (fType === FOREST_TYPE_OLIVE_GROVE && kz.allowTallTrees && slopeDeg <= 14 && waterEdgeMult > 0.25) {
          density[idx] = Math.round(clamp(0.72 * waterEdgeMult, 0.2, 0.85) * 255);
          forestType[idx] = FOREST_TYPE_OLIVE_GROVE;
          species[idx] = SPECIES_OLIVE_TREE;
          heightScale[idx] = Math.round(clamp(0.45 + detail * 0.35, 0.3, 0.85) * 255);
          heightFactor[idx] = Math.round(0.85 * 255);
          shrubDensity[idx] = Math.round(0.32 * 255);
          sum += 0.72;
        } else if (fType === FOREST_TYPE_ORANGE_GROVE && kz.allowTallTrees && slopeDeg <= 14 && waterEdgeMult > 0.25) {
          density[idx] = Math.round(clamp(0.78 * waterEdgeMult, 0.2, 0.88) * 255);
          forestType[idx] = FOREST_TYPE_ORANGE_GROVE;
          species[idx] = SPECIES_ORANGE_TREE;
          heightScale[idx] = Math.round(clamp(0.48 + detail * 0.30, 0.35, 0.82) * 255);
          heightFactor[idx] = Math.round(0.88 * 255);
          shrubDensity[idx] = Math.round(0.38 * 255);
          sum += 0.78;
        } else if (fType === FOREST_TYPE_PALM_COAST && kz.allowTallTrees) {
          const oasisRingMult =
            Number.isFinite(sdfD) && sdfD < OASIS_OUTER_MARGIN_MAX_M
              ? computeOasisTreeDensityFactor(sdfD)
              : waterEdgeMult > 0.15
                ? 1.0
                : 0.0;
          const pd = clamp((0.46 + standNoise * 0.36) * slopeEase * oasisRingMult, 0, 0.84);
          if (pd > 0.04) {
            density[idx] = Math.round(pd * 255);
            forestType[idx] = FOREST_TYPE_PALM_COAST;
            species[idx] = pickPalmSpecies(detail);
            heightScale[idx] = Math.round(clamp(0.42 + detail * 0.52, 0.28, 0.96) * 255);
            heightFactor[idx] = Math.round(0.92 * 255);
            shrubDensity[idx] = Math.round(clamp(0.48 + oasisRingMult * 0.38, 0.32, 0.92) * 255);
            sum += pd;
          }
        } else if (fType === FOREST_TYPE_SAVANNA && kz.allowTallTrees && waterEdgeMult > 0.14) {
          // Wide sweeping open golden plains: sparse clusters & lone acacias (rarely exceeding 12% even in groves),
          // plus slightly richer riparian fever-tree edge right along real water.
          const isRiparian = Number.isFinite(sdfD) && sdfD < 28;
          const openGate = isRiparian ? 1.0 : smoothstep(0.46, 0.78, standNoise);
          const riparianBoost = isRiparian ? 0.06 : 0;
          const rawSav = (0.012 + openGate * (0.055 + standNoise * 0.065) + riparianBoost) * slopeEase * waterEdgeMult;
          const sd = isRiparian || openGate > 0.18 ? clamp(rawSav, 0.05, 0.15) : 0;
          density[idx] = Math.round(sd * 255);
          forestType[idx] = FOREST_TYPE_SAVANNA;
          species[idx] = pickSavannaSpecies(detail);
          heightScale[idx] = Math.round(clamp(0.46 + detail * 0.38, 0.32, 0.88) * 255);
          heightFactor[idx] = Math.round(0.84 * 255);
          shrubDensity[idx] = Math.round(0.82 * 255);
          sum += sd;
        } else if (fType === FOREST_TYPE_HOT_DESERT) {
          // Hot desert: zero trees away from water (palms placed strictly at oases)
          density[idx] = 0;
          forestType[idx] = FOREST_TYPE_HOT_DESERT;
          shrubDensity[idx] = Math.round(0.10 * 255);
        } else if (fType === FOREST_TYPE_RAINFOREST && kz.allowTallTrees && waterEdgeMult > 0.20) {
          // Dense layered rainforest canopy even over open satellite tiles
          const rd = clamp((0.76 + standNoise * 0.20) * slopeEase * waterEdgeMult, 0.42, 0.96);
          density[idx] = Math.round(rd * 255);
          forestType[idx] = FOREST_TYPE_RAINFOREST;
          species[idx] = pickRainforestSpecies(standNoise, detail);
          heightScale[idx] = Math.round(clamp(0.55 + detail * 0.42, 0.38, 0.98) * 255);
          heightFactor[idx] = Math.round(0.96 * 255);
          shrubDensity[idx] = Math.round(0.92 * 255);
          sum += rd;
        } else if (fType === FOREST_TYPE_MEDITERRANEAN && standNoise > 0.50 && kz.allowTallTrees && waterEdgeMult > 0.25) {
          // Scattered sunlit Mediterranean holm/cork oak, pine & sentinel cypress woodland
          const md = clamp((standNoise - 0.50) * 0.62 * slopeEase * waterEdgeMult, 0.04, 0.28);
          density[idx] = Math.round(md * 255);
          forestType[idx] = FOREST_TYPE_MEDITERRANEAN;
          species[idx] = pickMediterraneanSpecies(standNoise, detail);
          heightScale[idx] = Math.round(clamp(0.42 + detail * 0.44, 0.30, 0.90) * 255);
          heightFactor[idx] = Math.round(clamp(0.60 + standNoise * 0.30, 0.48, 0.95) * 255);
          shrubDensity[idx] = Math.round(clamp(Math.max(0.42, ecoShrub) * slopeEase, 0.30, 0.92) * 255);
          sum += md;
        } else {
          // Open meadow ground: keep grass/shrubs lively even where trees are absent
          shrubDensity[idx] = Math.round(clamp(Math.max(0.20, ecoShrub, kz.subalpine * 0.72) * slopeEase, 0.16, 0.85) * 255);
          heightFactor[idx] = Math.round(clamp(ecoHeight, 0.18, 0.75) * 255);
        }
      }
    }
  }

  return {
    tile: { z: 13, x: 0, y: 0 },
    size: n,
    density,
    species,
    heightScale,
    heightFactor,
    shrubDensity,
    forestType,
    typeWeights,
    regionalIdentity,
    coverage: sum / total,
  };
}
