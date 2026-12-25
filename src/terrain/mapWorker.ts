/**
 * Stateful Web Worker for heightmap-only automatic hydrology + interactive water edits:
 * 1. initArea: builds coarse 35x35 km FlowAnalysis, resamples fine 4m heightfield,
 *    filters satellite imagery for biome & colour template, returns initial preview +
 *    CoarseReliefData for the top-down 2D map editor.
 * 2. recomputePreview: fast live preview update (<300ms target) for slider OR water edit changes.
 * 3. materializeFull: applies the EXACT SAME rivers, lakes, and water levels to the full 4m world.
 */

import { clamp } from '../core/math';
import type { DemTile, RgbaImage } from '../data/types';
import { computeMapEcology, estimateTreeLineM } from '../world/biomeEcology';
import { evaluateSnowAt, resolveMapSnowConfig } from '../world/snowZones';
import { findMountainConiferGladeSites, findSunnyGladeSites } from '../world/sunnyGlade';
import { buildForestFieldFromBiomeMaskPure } from './bakedForestBuilder';
import {
  bakeTreesForMap,
  collectBakedTreeTransfers,
  computeMapTreeSeed,
  TREE_SPACING_M,
} from './bakedTrees';
import { computeSuggestedSeaLevel } from './autoSeaLevel';
import { buildBiomeAndColorTemplate } from './biomeMask';
import { buildFlowAnalysis, buildRiversAndCarve, reprofileRiversToGrid, type FlowAnalysis } from './flowHydrology';
import { refineAutoLakesToGrid } from './naturalLakes';
import { buildOuterLandscape } from './outerLandscapeBuilder';
import {
  createCenteredOrigin,
  downsampleByteGrid,
  downsampleFloatGrid,
  resampleHeightfield,
  sampleHeightfieldWorld,
  transformElevWithSliders,
} from './heightfield';
import {
  ANALYSIS_GRID_SIZE,
  BIOME_FOREST,
  BIOME_GRASS,
  HEIGHTFIELD_SPACING_M,
  MAP_DATA_VERSION,
  PREVIEW_GRID_SIZE,
  type CoarseReliefData,
  type ComputedLakeMesh,
  type GeneratedMapData,
  type MapEcologySnapshot,
  type MapGenerationParams,
  type MapPreviewData,
  type MapRiverPath,
  type MapSliderParams,
  type RiverClassOverride,
  type SuggestedSeaLevel,
  type UserWaterEdit,
} from './mapTypes';
import type { ImageryWaterGrid } from './riverGeometry';
import { sampleWaterSdfWorld } from './waterSdf';
import { indexWaterTiles, sampleWaterTilesWithMargin } from './waterTiles';

export type MapWorkerRequest =
  | {
      id: number;
      type: 'initArea';
      zoom: number;
      coarseZoom: number;
      coarseSpanM: number;
      params: MapGenerationParams;
      demTiles: Array<{ key: string; tile: DemTile }>;
      coarseDemTiles: Array<{ key: string; tile: DemTile }>;
      imageryTiles: Array<{ key: string; image: RgbaImage }>;
      orchardMask?: Uint8Array;
      orchardMaskSize?: number;
    }
  | {
      id: number;
      type: 'recomputePreview';
      sliders: MapSliderParams;
      waterEdits: UserWaterEdit[];
      riverOverrides?: Record<number, RiverClassOverride>;
    }
  | {
      id: number;
      type: 'materializeFull';
      sliders: MapSliderParams;
      waterEdits: UserWaterEdit[];
      riverOverrides?: Record<number, RiverClassOverride>;
    };

export type MapWorkerResponse =
  | { id: number; type: 'progress'; frac: number; stage: string }
  | {
      id: number;
      type: 'preview';
      preview: MapPreviewData;
      minElev: number;
      maxElev: number;
      coarseRelief?: CoarseReliefData;
      suggestedSeaLevel?: SuggestedSeaLevel | null;
    }
  | { id: number; type: 'full'; data: GeneratedMapData }
  | { id: number; type: 'error'; error: string };

interface CachedArea {
  params: MapGenerationParams;
  sizeM: number;
  halfM: number;
  gridSize: number;
  spacingM: number;
  minElev: number;
  maxElev: number;
  originalHeights: Float32Array;
  biomeMask: Uint8Array;
  colorTintSize: number;
  colorTintRgb: Uint8Array;
  imageryWater: ImageryWaterGrid;
  oceanMask: Uint8Array;
  coastalShallowMask: Uint8Array;
  sandyMudBeachMask: Uint8Array;
  previewOriginalHeights: Float32Array;
  previewBiomeMask: Uint8Array;
  flowAnalysis: FlowAnalysis;
  orchardMask?: Uint8Array;
  orchardMaskSize?: number;
  lastRivers: MapRiverPath[];
  lastLakes: ComputedLakeMesh[];
}

let cached: CachedArea | null = null;

function cloneEcology(eco: MapEcologySnapshot): MapEcologySnapshot {
  return {
    size: eco.size,
    forestTypes: eco.forestTypes.slice(),
    edgeFactor: eco.edgeFactor.slice(),
    heightFactor: eco.heightFactor.slice(),
    shrubFactor: eco.shrubFactor.slice(),
    signedEdgeDistM: eco.signedEdgeDistM.slice(),
    ecoRgba: eco.ecoRgba.slice(),
    typeWeights: eco.typeWeights.slice(),
    warpedBiomeMask: eco.warpedBiomeMask.slice(),
    ...(eco.surfaceRgba ? { surfaceRgba: eco.surfaceRgba.slice() } : {}),
    ...(eco.oceanMask ? { oceanMask: eco.oceanMask.slice() } : {}),
    ...(eco.coastalShallowMask ? { coastalShallowMask: eco.coastalShallowMask.slice() } : {}),
  };
}

function collectEcologyTransfers(eco?: MapEcologySnapshot): Transferable[] {
  if (!eco) return [];
  const list: Transferable[] = [
    eco.forestTypes.buffer,
    eco.edgeFactor.buffer,
    eco.heightFactor.buffer,
    eco.shrubFactor.buffer,
    eco.signedEdgeDistM.buffer,
    eco.ecoRgba.buffer,
    eco.typeWeights.buffer,
    eco.warpedBiomeMask.buffer,
  ];
  if (eco.surfaceRgba) list.push(eco.surfaceRgba.buffer);
  if (eco.oceanMask) list.push(eco.oceanMask.buffer);
  if (eco.coastalShallowMask) list.push(eco.coastalShallowMask.buffer);
  return list;
}

function buildPreview(
  area: CachedArea,
  sliders: MapSliderParams,
  waterEdits: UserWaterEdit[],
  riverOverrides?: Record<number, RiverClassOverride>,
): MapPreviewData {
  const prevSpacingM = area.sizeM / (PREVIEW_GRID_SIZE - 1);
  const res = buildRiversAndCarve(
    area.flowAnalysis,
    area.previewOriginalHeights,
    area.previewBiomeMask,
    PREVIEW_GRID_SIZE,
    area.sizeM,
    prevSpacingM,
    area.minElev,
    area.maxElev,
    sliders,
    undefined,
    undefined,
    waterEdits,
    undefined,
    sliders.autoRivers && sliders.matchRealWidth ? area.imageryWater : undefined,
    riverOverrides,
    {
      oceanMask: area.oceanMask,
      oceanMaskSize: area.colorTintSize,
      sandyMudBeachMask: area.sandyMudBeachMask,
      sandyMudBeachMaskSize: area.colorTintSize,
      lat: area.params.lat,
    },
  );
  area.lastRivers = res.rivers;
  area.lastLakes = res.lakes;

  const bankWeightU8 = new Uint8Array(res.bankWeight.length);
  for (let i = 0; i < bankWeightU8.length; i++) {
    bankWeightU8[i] = Math.round(clamp(res.bankWeight[i], 0, 1) * 255);
  }
  const treeLineM = estimateTreeLineM(area.params.lat);
  const halfM = area.sizeM * 0.5;
  const snowCfg = resolveMapSnowConfig(sliders, area.params.lat, treeLineM, area.params.lon);
  const treeSeedPreview = computeMapTreeSeed(area.params.lat, area.params.lon);
  const getPreviewSlopeDeg = (x: number, z: number): number => {
    const e = 8;
    const hW = sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x - e, z);
    const hE = sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x + e, z);
    const hN = sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x, z - e);
    const hS = sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x, z + e);
    return (Math.atan(Math.hypot((hE - hW) / (2 * e), (hS - hN) / (2 * e))) * 180) / Math.PI;
  };
  const isPreviewSnowy = (x: number, z: number): boolean => {
    if (!snowCfg.enabled) return false;
    const h = sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x, z);
    if (!Number.isFinite(h)) return false;
    return (
      evaluateSnowAt({
        wx: x,
        wz: z,
        elevM: h,
        slopeDeg: getPreviewSlopeDeg(x, z),
        baseSnowLineM: snowCfg.baseSnowLineM,
        enabled: true,
        seed: treeSeedPreview,
      }).coverage > 0.04
    );
  };
  const sunnyGlades = findSunnyGladeSites({
    halfM,
    seedLat: area.params.lat,
    seedLon: area.params.lon,
    treeLineM,
    getHeight: (x, z) => sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x, z),
    getWaterDistM: (x, z) => sampleWaterSdfWorld(res.waterSdf, PREVIEW_GRID_SIZE, area.sizeM, x, z),
    getSlopeDeg: getPreviewSlopeDeg,
    isSnowy: isPreviewSnowy,
    isForestOrGrass: (x, z) => {
      const gx = clamp(Math.round(((x + halfM) / area.sizeM) * (PREVIEW_GRID_SIZE - 1)), 0, PREVIEW_GRID_SIZE - 1);
      const gz = clamp(Math.round(((z + halfM) / area.sizeM) * (PREVIEW_GRID_SIZE - 1)), 0, PREVIEW_GRID_SIZE - 1);
      const b = area.previewBiomeMask[gz * PREVIEW_GRID_SIZE + gx];
      return b === BIOME_FOREST || b === BIOME_GRASS;
    },
    maxSites: 2,
    ensureOneFallback: false,
  });
  const mountainConiferGlades = findMountainConiferGladeSites({
    halfM,
    seedLat: area.params.lat,
    seedLon: area.params.lon,
    treeLineM,
    getHeight: (x, z) => sampleHeightfieldWorld(res.heights, PREVIEW_GRID_SIZE, area.sizeM, x, z),
    getWaterDistM: (x, z) => sampleWaterSdfWorld(res.waterSdf, PREVIEW_GRID_SIZE, area.sizeM, x, z),
    getSlopeDeg: getPreviewSlopeDeg,
    isMountainForest: (x, z) => {
      const gx = clamp(Math.round(((x + halfM) / area.sizeM) * (PREVIEW_GRID_SIZE - 1)), 0, PREVIEW_GRID_SIZE - 1);
      const gz = clamp(Math.round(((z + halfM) / area.sizeM) * (PREVIEW_GRID_SIZE - 1)), 0, PREVIEW_GRID_SIZE - 1);
      return area.previewBiomeMask[gz * PREVIEW_GRID_SIZE + gx] === BIOME_FOREST;
    },
    existingGlades: sunnyGlades,
  });

  const ecology = computeMapEcology({
    heights: res.heights,
    gridSize: PREVIEW_GRID_SIZE,
    sizeM: area.sizeM,
    biomeMask: area.previewBiomeMask,
    bankMask: res.bankMask,
    bankWeight: bankWeightU8,
    activeWaterSurface: res.waterSurface,
    waterSdf: res.waterSdf,
    waterSdfSize: PREVIEW_GRID_SIZE,
    oceanMask: res.activeOceanMask ?? (sliders.autoOcean === false ? undefined : area.oceanMask),
    oceanMaskSize: res.activeOceanMask ? PREVIEW_GRID_SIZE : area.colorTintSize,
    coastalShallowMask: sliders.autoOcean === false ? undefined : area.coastalShallowMask,
    coastalShallowMaskSize: area.colorTintSize,
    lat: area.params.lat,
    lon: area.params.lon,
    treeLineM,
    outSize: 128,
    sunnyGlades,
    mountainConiferGlades,
    orchardMask: area.orchardMask,
    orchardMaskSize: area.orchardMaskSize,
  });

  return {
    gridSize: PREVIEW_GRID_SIZE,
    sizeM: area.sizeM,
    minElev: res.outMin,
    maxElev: res.outMax,
    heights: res.heights,
    waterSurface: res.waterSurface,
    waterSdf: res.waterSdf,
    waterSdfLevel: res.waterSdfLevel,
    biomeMask: area.previewBiomeMask.slice(),
    bankMask: res.bankMask,
    bankWeight: res.bankWeight,
    colorTintRgb: area.colorTintRgb.slice(),
    rivers: res.rivers,
    lakes: res.lakes,
    editMetas: res.editMetas,
    seaLevelY: res.seaLevelY,
    detectedOceanCoverage: res.detectedOceanCoverage ?? 0,
    autoDetectedOceanCoverage: res.autoDetectedOceanCoverage ?? 0,
    detectedOceanLevelM: res.oceanLevelY ?? res.seaLevelY,
    ecology,
    sunnyGlades,
    mountainConiferGlades,
  };
}

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent<MapWorkerRequest>) => void) | null;
  postMessage: (msg: MapWorkerResponse, transfer?: Transferable[]) => void;
};

ctx.onmessage = (ev: MessageEvent<MapWorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'initArea') {
      const { id, zoom, coarseZoom, coarseSpanM, params, demTiles, coarseDemTiles, imageryTiles } = req;
      const sizeM = params.mapSizeKm * 1000;
      const halfM = sizeM * 0.5;
      const origin = createCenteredOrigin(params.lat, params.lon, zoom);
      const coarseOrigin = createCenteredOrigin(params.lat, params.lon, coarseZoom);

      const demMap = new Map<string, DemTile>();
      for (const e of demTiles) demMap.set(e.key, e.tile);
      const coarseMap = new Map<string, DemTile>();
      for (const e of coarseDemTiles) coarseMap.set(e.key, e.tile);
      const imgMap = new Map<string, RgbaImage>();
      for (const e of imageryTiles) imgMap.set(e.key, e.image);

      ctx.postMessage({ id, type: 'progress', frac: 0.05, stage: 'Analyzing 35×35km basin hydrology...' });
      const flowAnalysis = buildFlowAnalysis(coarseMap, coarseOrigin, coarseSpanM, ANALYSIS_GRID_SIZE, (f) => {
        ctx.postMessage({ id, type: 'progress', frac: 0.05 + f * 0.35, stage: 'Analyzing 35×35km basin hydrology...' });
      });

      // Keep 4m spacing through 7x7 km; smoothly widen for 8..15 km so grid stays ~<=1800 per side
      const spacingM =
        sizeM > 7000
          ? Math.max(HEIGHTFIELD_SPACING_M, Math.ceil(sizeM / 1800))
          : HEIGHTFIELD_SPACING_M;
      ctx.postMessage({ id, type: 'progress', frac: 0.42, stage: `Resampling ${spacingM}m heightfield...` });
      const resampled = resampleHeightfield(demMap, origin, sizeM, spacingM, (f) => {
        ctx.postMessage({ id, type: 'progress', frac: 0.42 + f * 0.28, stage: `Resampling ${spacingM}m heightfield...` });
      });

      ctx.postMessage({ id, type: 'progress', frac: 0.72, stage: 'Filtering imagery into biome & colour template...' });
      const tpl = buildBiomeAndColorTemplate(
        imgMap,
        resampled.heights,
        resampled.gridSize,
        sizeM,
        resampled.minElev,
        resampled.maxElev,
        origin,
        (f) => {
          ctx.postMessage({ id, type: 'progress', frac: 0.72 + f * 0.18, stage: 'Filtering imagery into biome & colour template...' });
        },
      );

      const previewOriginalHeights = downsampleFloatGrid(resampled.heights, resampled.gridSize, PREVIEW_GRID_SIZE);
      const previewBiomeMask = downsampleByteGrid(tpl.biomeMask, resampled.gridSize, PREVIEW_GRID_SIZE);

      cached = {
        params,
        sizeM,
        halfM,
        gridSize: resampled.gridSize,
        spacingM,
        minElev: resampled.minElev,
        maxElev: resampled.maxElev,
        originalHeights: resampled.heights,
        biomeMask: tpl.biomeMask,
        colorTintSize: tpl.colorTintSize,
        colorTintRgb: tpl.colorTintRgb,
        imageryWater: {
          size: tpl.colorTintSize,
          sizeM,
          mask: tpl.waterDetectMask,
        },
        oceanMask: tpl.oceanMask,
        coastalShallowMask: tpl.coastalShallowMask,
        sandyMudBeachMask: tpl.sandyMudBeachMask,
        previewOriginalHeights,
        previewBiomeMask,
        flowAnalysis,
        orchardMask: req.orchardMask,
        orchardMaskSize: req.orchardMaskSize,
        lastRivers: [],
        lastLakes: [],
      };

      const suggestedSeaLevel = computeSuggestedSeaLevel({
        heights: previewOriginalHeights,
        gridSize: PREVIEW_GRID_SIZE,
        minElev: cached.minElev,
        maxElev: cached.maxElev,
        oceanMask: tpl.oceanMask,
        inlandWaterMask: tpl.inlandWaterMask,
        maskSize: tpl.colorTintSize,
      });
      const initSliders: MapSliderParams =
        suggestedSeaLevel && !params.seaLevelEnabled && params.autoOcean !== true
          ? { ...params, seaLevelEnabled: true, seaLevelOffsetM: suggestedSeaLevel.offsetM }
          : params;

      ctx.postMessage({ id, type: 'progress', frac: 0.92, stage: 'Carving rivers, erosion & banks...' });
      const preview = buildPreview(cached, initSliders, []);

      let cMin = Infinity;
      let cMax = -Infinity;
      for (let i = 0; i < flowAnalysis.rawDem.length; i++) {
        const h = flowAnalysis.rawDem[i];
        if (h < cMin) cMin = h;
        if (h > cMax) cMax = h;
      }
      const coarseRelief: CoarseReliefData = {
        size: flowAnalysis.size,
        spanM: flowAnalysis.spanM,
        minElev: Number.isFinite(cMin) ? cMin : 0,
        maxElev: Number.isFinite(cMax) ? cMax : 1,
        heights: flowAnalysis.rawDem.slice(),
      };

      ctx.postMessage(
        { id, type: 'preview', preview, minElev: cached.minElev, maxElev: cached.maxElev, coarseRelief, suggestedSeaLevel },
        [
          preview.heights.buffer,
          preview.waterSurface.buffer,
          preview.waterSdf.buffer,
          preview.waterSdfLevel.buffer,
          preview.biomeMask.buffer,
          preview.bankMask.buffer,
          preview.bankWeight.buffer,
          preview.colorTintRgb.buffer,
          coarseRelief.heights.buffer,
          ...collectEcologyTransfers(preview.ecology),
        ],
      );
      return;
    }

    if (req.type === 'recomputePreview') {
      if (!cached) {
        ctx.postMessage({ id: req.id, type: 'error', error: 'No area loaded in worker' });
        return;
      }
      const preview = buildPreview(cached, req.sliders, req.waterEdits, req.riverOverrides);
      ctx.postMessage(
        { id: req.id, type: 'preview', preview, minElev: cached.minElev, maxElev: cached.maxElev },
        [
          preview.heights.buffer,
          preview.waterSurface.buffer,
          preview.waterSdf.buffer,
          preview.waterSdfLevel.buffer,
          preview.biomeMask.buffer,
          preview.bankMask.buffer,
          preview.bankWeight.buffer,
          preview.colorTintRgb.buffer,
          ...collectEcologyTransfers(preview.ecology),
        ],
      );
      return;
    }

    if (req.type === 'materializeFull') {
      if (!cached) {
        ctx.postMessage({ id: req.id, type: 'error', error: 'No area loaded in worker' });
        return;
      }
      const area = cached;
      const sliders = req.sliders;
      const waterEdits = req.waterEdits;

      ctx.postMessage({ id: req.id, type: 'progress', frac: 0.1, stage: 'Computing rivers, lakes & preview...' });
      const preview = buildPreview(area, sliders, waterEdits, req.riverOverrides);

      ctx.postMessage({ id: req.id, type: 'progress', frac: 0.2, stage: `Carving full ${area.spacingM}m terrain, lakes & beaches...` });
      const refinedLakes = refineAutoLakesToGrid(
        area.lastLakes,
        area.originalHeights,
        area.gridSize,
        area.sizeM,
        area.spacingM,
        area.minElev,
        area.maxElev,
        sliders,
      );
      area.lastLakes = refinedLakes;

      const refinedRivers = reprofileRiversToGrid(
        area.lastRivers,
        (wx, wz) =>
          transformElevWithSliders(
            sampleHeightfieldWorld(area.originalHeights, area.gridSize, area.sizeM, wx, wz),
            area.minElev,
            area.maxElev,
            sliders,
          ),
        area.sizeM,
        undefined,
        undefined,
      );
      area.lastRivers = refinedRivers;

      const fullRes = buildRiversAndCarve(
        area.flowAnalysis,
        area.originalHeights,
        area.biomeMask,
        area.gridSize,
        area.sizeM,
        area.spacingM,
        area.minElev,
        area.maxElev,
        sliders,
        refinedRivers,
        (f) => {
          ctx.postMessage({ id: req.id, type: 'progress', frac: 0.2 + f * 0.52, stage: `Carving full ${area.spacingM}m terrain, lakes & beaches...` });
        },
        waterEdits,
        refinedLakes,
        sliders.autoRivers && sliders.matchRealWidth ? area.imageryWater : undefined,
        req.riverOverrides,
        {
          oceanMask: area.oceanMask,
          oceanMaskSize: area.colorTintSize,
          sandyMudBeachMask: area.sandyMudBeachMask,
          sandyMudBeachMaskSize: area.colorTintSize,
          lat: area.params.lat,
        },
      );

      const bankWeightU8 = new Uint8Array(fullRes.bankWeight.length);
      for (let i = 0; i < bankWeightU8.length; i++) {
        bankWeightU8[i] = Math.min(255, Math.max(0, Math.round(fullRes.bankWeight[i] * 255)));
      }

      ctx.postMessage({ id: req.id, type: 'progress', frac: 0.74, stage: 'Baking deterministic forest trees...' });
      const waterTileMap =
        fullRes.waterTileMeta && fullRes.waterTiles && fullRes.waterTiles.length > 0
          ? indexWaterTiles(fullRes.waterTileMeta, fullRes.waterTiles)
          : undefined;
      const treeLineM = estimateTreeLineM(area.params.lat);

      const getWaterDistM = (wx: number, wz: number): number => {
        if (fullRes.waterTileMeta && waterTileMap) {
          return sampleWaterTilesWithMargin(fullRes.waterTileMeta, waterTileMap, wx, wz, 18);
        }
        if (fullRes.waterSdf && fullRes.waterSdfSize >= 8) {
          return sampleWaterSdfWorld(fullRes.waterSdf, fullRes.waterSdfSize, area.sizeM, wx, wz);
        }
        return Infinity;
      };
      const getSlopeDeg = (wx: number, wz: number): number => {
        const e = 8;
        const hW = sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, wx - e, wz);
        const hE = sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, wx + e, wz);
        const hN = sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, wx, wz - e);
        const hS = sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, wx, wz + e);
        const gx = (hE - hW) / (2 * e);
        const gz = (hS - hN) / (2 * e);
        return (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
      };
      const treeSeed = computeMapTreeSeed(area.params.lat, area.params.lon);
      const snowCfg = resolveMapSnowConfig(sliders, area.params.lat, treeLineM, area.params.lon);
      const isSnowyFull = (x: number, z: number): boolean => {
        if (!snowCfg.enabled) return false;
        const h = sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, x, z);
        if (!Number.isFinite(h)) return false;
        return (
          evaluateSnowAt({
            wx: x,
            wz: z,
            elevM: h,
            slopeDeg: getSlopeDeg(x, z),
            baseSnowLineM: snowCfg.baseSnowLineM,
            enabled: true,
            seed: treeSeed,
          }).coverage > 0.04
        );
      };
      const sunnyGlades = findSunnyGladeSites({
        halfM: area.halfM,
        seedLat: area.params.lat,
        seedLon: area.params.lon,
        treeLineM,
        getHeight: (x, z) => sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, x, z),
        getWaterDistM,
        getSlopeDeg,
        isSnowy: isSnowyFull,
        isForestOrGrass: (x, z) => {
          const gx = Math.max(0, Math.min(area.gridSize - 1, Math.round(((x + area.halfM) / area.sizeM) * (area.gridSize - 1))));
          const gz = Math.max(0, Math.min(area.gridSize - 1, Math.round(((z + area.halfM) / area.sizeM) * (area.gridSize - 1))));
          const b = area.biomeMask[gz * area.gridSize + gx];
          return b === BIOME_FOREST || b === BIOME_GRASS;
        },
        maxSites: 2,
        ensureOneFallback: false,
      });

      const mountainConiferGlades = findMountainConiferGladeSites({
        halfM: area.halfM,
        seedLat: area.params.lat,
        seedLon: area.params.lon,
        treeLineM,
        getHeight: (x, z) => sampleHeightfieldWorld(fullRes.heights, area.gridSize, area.sizeM, x, z),
        getWaterDistM,
        getSlopeDeg,
        isMountainForest: (x, z) => {
          const gx = Math.max(0, Math.min(area.gridSize - 1, Math.round(((x + area.halfM) / area.sizeM) * (area.gridSize - 1))));
          const gz = Math.max(0, Math.min(area.gridSize - 1, Math.round(((z + area.halfM) / area.sizeM) * (area.gridSize - 1))));
          return area.biomeMask[gz * area.gridSize + gx] === BIOME_FOREST;
        },
        existingGlades: sunnyGlades,
      });

      // Single shared biome & ecology snapshot driving 2D view, 3D preview, ground shader, undergrowth, and tree baking
      const sharedEcology = computeMapEcology({
        heights: fullRes.heights,
        gridSize: area.gridSize,
        sizeM: area.sizeM,
        biomeMask: area.biomeMask,
        bankMask: fullRes.bankMask,
        bankWeight: bankWeightU8,
        activeWaterSurface: fullRes.waterSurface,
        waterSdf: fullRes.waterSdf,
        waterSdfSize: fullRes.waterSdfSize,
        oceanMask: fullRes.activeOceanMask ?? (sliders.autoOcean === false ? undefined : area.oceanMask),
        oceanMaskSize: fullRes.activeOceanMask ? area.gridSize : area.colorTintSize,
        coastalShallowMask: sliders.autoOcean === false ? undefined : area.coastalShallowMask,
        coastalShallowMaskSize: area.colorTintSize,
        lat: area.params.lat,
        lon: area.params.lon,
        treeLineM,
        outSize: 256,
        sunnyGlades,
        mountainConiferGlades,
        orchardMask: area.orchardMask,
        orchardMaskSize: area.orchardMaskSize,
      });
      preview.ecology = cloneEcology(sharedEcology);
      preview.sunnyGlades = sunnyGlades;
      preview.mountainConiferGlades = mountainConiferGlades;

      const forestField = buildForestFieldFromBiomeMaskPure({
        lat: area.params.lat,
        lon: area.params.lon,
        sizeM: area.sizeM,
        halfM: area.halfM,
        gridSize: area.gridSize,
        spacingM: area.spacingM,
        heights: fullRes.heights,
        activeWaterSurface: fullRes.waterSurface,
        waterSdfSize: fullRes.waterSdfSize,
        waterSdf: fullRes.waterSdf,
        waterTileMeta: fullRes.waterTileMeta,
        waterTiles: fullRes.waterTiles,
        waterTileMap,
        biomeMask: area.biomeMask,
        bankMask: fullRes.bankMask,
        bankWeight: bankWeightU8,
        treeLineM,
        ecology: sharedEcology,
        mountainConiferGlades,
      });

      // Keep 4.5m tree spacing through 7x7 km; gently cap candidate grid ~<=2200/side for 8..15 km
      const treeSpacingM =
        area.sizeM > 7000
          ? Math.max(TREE_SPACING_M, Math.ceil((area.sizeM / 2200) * 10) / 10)
          : TREE_SPACING_M;
      const bakedTrees = bakeTreesForMap({
        seed: treeSeed,
        sizeM: area.sizeM,
        halfM: area.halfM,
        gridSize: area.gridSize,
        heights: fullRes.heights,
        activeWaterSurface: fullRes.waterSurface,
        waterSdfSize: fullRes.waterSdfSize,
        waterSdf: fullRes.waterSdf,
        waterTileMeta: fullRes.waterTileMeta,
        waterTiles: fullRes.waterTiles,
        waterTileMap,
        bankWeight: bankWeightU8,
        forestField,
        treeLineM,
        sunnyGlades,
        mountainConiferGlades,
        spacingM: treeSpacingM,
        onProgress: (f) => {
          ctx.postMessage({ id: req.id, type: 'progress', frac: 0.74 + f * 0.24, stage: 'Baking deterministic forest trees...' });
        },
      });

      const shouldExtendOuterOcean =
        (sliders.autoOcean !== false && (fullRes.autoDetectedOceanCoverage ?? 0) > 0) ||
        waterEdits.some((e) => e.type === 'ocean' && e.extendOuter !== false);
      const outerLandscape = buildOuterLandscape({
        flowAnalysis: area.flowAnalysis,
        sizeM: area.sizeM,
        halfM: area.halfM,
        gridSize: area.gridSize,
        heights: fullRes.heights,
        activeWaterSurface: fullRes.waterSurface,
        biomeMask: area.biomeMask,
        colorTintSize: area.colorTintSize,
        colorTintRgb: area.colorTintRgb,
        ecology: sharedEcology,
        rivers: area.lastRivers,
        seaLevelY: fullRes.seaLevelY,
        oceanLevelY: shouldExtendOuterOcean ? (fullRes.oceanLevelY ?? null) : null,
        oceanMask: shouldExtendOuterOcean ? fullRes.activeOceanMask : undefined,
        oceanMaskSize: shouldExtendOuterOcean && fullRes.activeOceanMask ? area.gridSize : 0,
        minElev: area.minElev,
        maxElev: area.maxElev,
        sliders,
        lat: area.params.lat,
        lon: area.params.lon,
        treeLineM,
      });

      const data: GeneratedMapData = {
        version: MAP_DATA_VERSION,
        params: { ...area.params, ...sliders },
        sizeM: area.sizeM,
        halfM: area.halfM,
        gridSize: area.gridSize,
        spacingM: area.spacingM,
        minElev: area.minElev,
        maxElev: area.maxElev,
        originalHeights: area.originalHeights.slice(),
        heights: fullRes.heights,
        waterDepth: fullRes.waterDepth,
        activeWaterSurface: fullRes.waterSurface,
        waterSdfSize: fullRes.waterSdfSize,
        waterSdf: fullRes.waterSdf,
        waterSdfLevel: fullRes.waterSdfLevel,
        waterTileMeta: fullRes.waterTileMeta,
        waterTiles: fullRes.waterTiles,
        biomeMask: area.biomeMask.slice(),
        bankMask: fullRes.bankMask,
        bankWeight: bankWeightU8,
        colorTintSize: area.colorTintSize,
        colorTintRgb: area.colorTintRgb.slice(),
        rivers: area.lastRivers,
        lakes: area.lastLakes,
        waterEdits,
        riverOverrides: req.riverOverrides,
        bakedTrees,
        removedTreeIds: [],
        sunnyGlades,
        mountainConiferGlades,
        ecology: sharedEcology,
        outerLandscape,
        preview,
      };

      const transfers: Transferable[] = [
        data.originalHeights.buffer,
        data.heights.buffer,
        data.waterDepth.buffer,
        data.activeWaterSurface.buffer,
        data.waterSdf.buffer,
        data.waterSdfLevel.buffer,
        data.biomeMask.buffer,
        data.bankMask.buffer,
        data.bankWeight.buffer,
        data.colorTintRgb.buffer,
        preview.heights.buffer,
        preview.waterSurface.buffer,
        preview.waterSdf.buffer,
        preview.waterSdfLevel.buffer,
        preview.biomeMask.buffer,
        preview.bankMask.buffer,
        preview.bankWeight.buffer,
        preview.colorTintRgb.buffer,
        outerLandscape.heights.buffer,
        outerLandscape.biomeRgba.buffer,
        outerLandscape.waterSurface.buffer,
        outerLandscape.borderHeightsNorth.buffer,
        outerLandscape.borderHeightsSouth.buffer,
        outerLandscape.borderHeightsWest.buffer,
        outerLandscape.borderHeightsEast.buffer,
        outerLandscape.impostorSites.buffer,
        ...collectEcologyTransfers(data.ecology),
        ...collectEcologyTransfers(preview.ecology),
        ...collectBakedTreeTransfers(bakedTrees),
      ];
      if (data.waterTiles) {
        for (const t of data.waterTiles) {
          transfers.push(t.sdf.buffer, t.level.buffer);
        }
      }
      ctx.postMessage({ id: req.id, type: 'full', data }, transfers);
    }
  } catch (err) {
    ctx.postMessage({
      id: req.id,
      type: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
