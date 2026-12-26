/**
 * Bounded heightfield world renderer built from the exact same GeneratedMapData
 * as the Map Generator 3D preview (ZERO OSM):
 * - Chunks the square (up to 7x7 km) with 3 LOD levels & physics-matched HeightSampler
 * - Uploads R8 biome mask, RG bank/beach blend map, and blurred RGB regional tint template
 * - Renders exact shared smooth vector river ribbons (per-vertex width & downhill water level)
 * - Renders optional flat sea plane and lightweight instanced shoreline reed tufts
 * - Supplies biome-mask-derived ForestField directly to VegetationSystem
 * - Hard border clamping helper for player movement
 */

import * as THREE from 'three';
import type { AppConfig } from '../config';
import { clamp, lerp } from '../core/math';
import { fbm2D, hash2D } from '../core/noise';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import type { FoliageTextureSet } from '../textures/foliage';
import type { GroundTextureSet } from '../textures/ground';
import { makeMipmappedTextureFromRgba, STANDARD_TEX_H, STANDARD_TEX_W } from '../textures/texUtils';
import type { WaterTextureSet } from '../textures/water';
import {
  estimateTreeLineM,
  findSafeSpawn,
  type SafeSpawnPoint,
} from '../world/biomeEcology';
import { lookupClimateWeights } from '../world/climate';
import {
  classifyTropicalZone,
  computeSeaOnlyDistanceField,
  computeTropicalSeaEdgeNoiseM,
  computeTropicalVolcanicSandFactor,
  encodeSeaBeachProxByte,
  isDryTropicalCoastBlocked,
  lookupTropicalParadiseWeight,
  lookupTropicalVolcanicFactor,
  pickTropicalBeachPropKind,
  sampleSeaOnlyField,
  type SeaOnlyDistanceField,
} from '../world/tropicalParadiseBiome';
import { TropicalParadiseRenderer } from '../world/tropicalParadiseRenderer';
import { createBeachPropTextures } from '../textures/tropicalParadiseTextures';
import {
  sampleForestFieldUV,
  type ForestField,
} from '../world/forestField';
import { buildForestFieldFromBiomeMaskPure } from './bakedForestBuilder';
import { createBiomeTerrainMaterial } from './biomeTerrainShader';
import { buildAdaptiveChunkGeometry } from './chunkLodBuilder';
import { sampleHeightfieldWorld, transformElevWithSliders } from './heightfield';
import { buildTreeLitterMap } from './litterMap';
import { buildTerrainCurvNormalMap } from './terrainCurvature';
import type { HeightSampler } from './heightSampler';
import { buildLakesGeometry } from './lakeGeometry';
import { buildWaterMeshFromSdf } from './waterMeshBuilder';
import { sampleWaterSdfWorld } from './waterSdf';
import { indexWaterTiles, sampleWaterTilesWithMargin, WATER_EDGE_TUCK_M } from './waterTiles';
import { validateWater, type WaterValidationResult } from './waterValidator';
import {
  BANK_GRAVEL,
  BANK_MUD,
  BANK_REEDS,
  BANK_ROCK,
  BANK_SAND,
  BANK_SANDY_MUD,
  type GeneratedMapData,
  type WaterTile,
} from './mapTypes';

interface ChunkEntry {
  key: string;
  cx: number;
  cz: number;
  minX: number;
  minZ: number;
  sizeM: number;
  hasWater: boolean;
  lod: 0 | 1 | 2;
  targetLod: 0 | 1 | 2;
  mesh: THREE.Mesh;
  triangles: number;
}

const TARGET_CHUNK_M = 512;
const LOD_SEGS: readonly [number, number, number] = [64, 32, 16];
const MAX_REED_TUFTS = 3200;
const FLOW_CELL_M = 128;

export interface WaterSample {
  surfaceY: number;
  depth: number;
  flow: { x: number; z: number };
}

interface RiverFlowSeg {
  ax: number;
  az: number;
  dx: number;
  dz: number;
  lenSq: number;
  dirX: number;
  dirZ: number;
  halfW0: number;
  halfW1: number;
  speed0: number;
  speed1: number;
}

export class HeightfieldWorld {
  private readonly group = new THREE.Group();
  private readonly waterGroup = new THREE.Group();
  private readonly reedGroup = new THREE.Group();
  private readonly borderGroup = new THREE.Group();
  private readonly sampler: HeightSampler;
  private readonly groundTex: GroundTextureSet;
  private readonly foliageTex: FoliageTextureSet | null;
  private readonly cliffTex: THREE.Texture;
  private readonly waterTex: WaterTextureSet;
  private readonly shared: PsxSharedUniforms;
  private readonly chunks: ChunkEntry[] = [];
  private readonly waterSamples: Array<{ x: number; y: number; z: number }> = [];
  private waterTileMap = new Map<number, WaterTile>();
  private riverFlowGrid = new Map<number, RiverFlowSeg[]>();
  private flowGridPerSide = 1;
  private map: GeneratedMapData | null = null;
  private forestField: ForestField | null = null;
  private biomeBankTex: THREE.DataTexture | null = null;
  private mainGroundAtlas: THREE.Texture | null = null;
  private extraGroundAtlas: THREE.Texture | null = null;
  private tintTex: THREE.DataTexture | null = null;
  private ecoTex: THREE.DataTexture | null = null;
  private surfaceTex: THREE.DataTexture | null = null;
  private warmGroundTex: THREE.DataTexture | null = null;
  private palmGroundTex: THREE.DataTexture | null = null;
  private litterTex: THREE.DataTexture | null = null;
  private curvTex: THREE.DataTexture | null = null;
  private waterDepthTex: THREE.DataTexture | null = null;
  private terrainMat: THREE.MeshLambertMaterial | null = null;
  private waterMat: THREE.MeshLambertMaterial | null = null;
  private readonly waterSkyColor = { value: new THREE.Color(0x94b2ca) };
  private readonly waterNightFactor = { value: 0 };
  private readonly waterRainIntensity = { value: 0 };
  private readonly waterWindSpeed = { value: 1.0 };
  private reedMesh: THREE.InstancedMesh | null = null;
  private sedgeMesh: THREE.InstancedMesh | null = null;
  private driftwoodMesh: THREE.InstancedMesh | null = null;
  private shoreRockMesh: THREE.InstancedMesh | null = null;
  private tpShellMesh: THREE.InstancedMesh | null = null;
  private tpCoralMesh: THREE.InstancedMesh | null = null;
  private tpSeaweedMesh: THREE.InstancedMesh | null = null;
  private tpCoconutMesh: THREE.InstancedMesh | null = null;
  private tpLavaRockMesh: THREE.InstancedMesh | null = null;
  private tpDriftwoodMesh: THREE.InstancedMesh | null = null;
  private seaField: SeaOnlyDistanceField | null = null;
  private tpRenderer: TropicalParadiseRenderer | null = null;
  private tpBeachTex: ReturnType<typeof createBeachPropTextures> | null = null;
  private tropicalParadiseWeight = 0;
  private tropicalVolcanicFactor = 0;
  private violationMesh: THREE.InstancedMesh | null = null;
  private violationsVisible = false;
  private lastValidation: WaterValidationResult | null = null;
  private seaMesh: THREE.Mesh | null = null;
  private lastLodX = Infinity;
  private lastLodZ = Infinity;
  private totalTris = 0;

  constructor(
    scene: THREE.Scene,
    sampler: HeightSampler,
    groundTex: GroundTextureSet,
    cliffTex: THREE.Texture,
    waterTex: WaterTextureSet,
    shared: PsxSharedUniforms,
    foliageTex?: FoliageTextureSet,
  ) {
    this.sampler = sampler;
    this.groundTex = groundTex;
    this.foliageTex = foliageTex ?? null;
    this.cliffTex = cliffTex;
    this.waterTex = waterTex;
    this.shared = shared;
    this.group.name = 'heightfield-world';
    this.waterGroup.name = 'heightfield-water';
    this.reedGroup.name = 'heightfield-reeds';
    this.borderGroup.name = 'heightfield-border';
    this.group.add(this.waterGroup, this.reedGroup, this.borderGroup);
    scene.add(this.group);
  }

  get loadedMap(): GeneratedMapData | null {
    return this.map;
  }

  get triangles(): number {
    return this.totalTris;
  }

  get chunkCount(): number {
    return this.chunks.length;
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  getWaterGroup(): THREE.Object3D {
    return this.waterGroup;
  }

  loadMap(data: GeneratedMapData, _cfg: AppConfig): ForestField {
    this.clear();
    this.map = data;
    this.sampler.clear();
    if (data.waterTileMeta && data.waterTiles && data.waterTiles.length > 0) {
      this.waterTileMap = indexWaterTiles(data.waterTileMeta, data.waterTiles);
    } else {
      this.waterTileMap.clear();
    }
    this.buildRiverFlowIndex(data);

    // 1. Combined RGBA biome+bank texture (R=warped biome, G=exact bank code, B=exact bank weight, A=255)
    // Keeps fragment shader texture units well under WebGL MAX_TEXTURE_IMAGE_UNITS (16).
    const texSize = Math.min(512, data.gridSize);
    const biomeBankBuf = new Uint8Array(texSize * texSize * 4);
    const ecoSrc = data.ecology;
    const ecoSize = ecoSrc ? ecoSrc.size : texSize;
    const ecoCellM = data.sizeM / Math.max(1, ecoSize - 1);
    // When upsampling a coarser ecology mask (e.g. 128 or 256 -> 512), warp land biome UVs
    // by ~1.1x cellM so zero square texel blocks survive (water & banks stay strictly unwarped).
    const upsampleWarpM = ecoSrc && ecoSize < texSize ? Math.min(68, ecoCellM * 1.15) : 0;
    const warpFreq = 0.0095 * (55 / Math.max(16, ecoCellM));
    const warpSeed = ((Math.round(data.params.lat * 1000) * 73856093) ^ (Math.round(data.params.lon * 1000) * 19349663)) >>> 0;
    const bankSrcN = data.gridSize;
    const downsampleBanks = bankSrcN > texSize;
    const bankFootprintWeights = new Float32Array(8);
    for (let z = 0; z < texSize; z++) {
      const vz = z / (texSize - 1);
      const wz = -data.halfM + vz * data.sizeM;
      const sz = Math.min(bankSrcN - 1, Math.round(vz * (bankSrcN - 1)));
      const sz0 = downsampleBanks ? Math.max(0, Math.floor((z / texSize) * bankSrcN)) : sz;
      const sz1 = downsampleBanks ? Math.min(bankSrcN - 1, Math.max(sz0, Math.ceil(((z + 1) / texSize) * bankSrcN) - 1)) : sz;
      for (let x = 0; x < texSize; x++) {
        const ux = x / (texSize - 1);
        const wx = -data.halfM + ux * data.sizeM;
        const sx = Math.min(bankSrcN - 1, Math.round(ux * (bankSrcN - 1)));
        const srcIdx = sz * bankSrcN + sx;
        const dstO = (z * texSize + x) * 4;
        let bw = data.bankWeight[srcIdx];
        let bCode = data.bankMask[srcIdx];
        if (downsampleBanks) {
          const sx0 = Math.max(0, Math.floor((x / texSize) * bankSrcN));
          const sx1 = Math.min(bankSrcN - 1, Math.max(sx0, Math.ceil(((x + 1) / texSize) * bankSrcN) - 1));
          bankFootprintWeights.fill(0);
          let sumW = 0;
          let count = 0;
          for (let fz = sz0; fz <= sz1; fz++) {
            const fRow = fz * bankSrcN;
            for (let fx = sx0; fx <= sx1; fx++) {
              const fi = fRow + fx;
              const fw = data.bankWeight[fi];
              sumW += fw;
              count++;
              if (fw > 0) {
                const fc = data.bankMask[fi];
                if (fc >= 1 && fc < bankFootprintWeights.length) {
                  bankFootprintWeights[fc] += fw;
                }
              }
            }
          }
          bw = count > 0 ? Math.round(sumW / count) : 0;
          let bestCode = 0;
          let bestCW = 0;
          for (let c = 1; c < bankFootprintWeights.length; c++) {
            if (bankFootprintWeights[c] > bestCW) {
              bestCW = bankFootprintWeights[c];
              bestCode = c;
            }
          }
          bCode = bestCW > 0 ? bestCode : 0;
        }
        if (ecoSrc) {
          let uBiome = ux;
          let vBiome = vz;
          if (upsampleWarpM > 0 && bw <= 60 && Number.isNaN(data.activeWaterSurface[srcIdx])) {
            const dxM = (fbm2D(wx * warpFreq, wz * warpFreq, 2, warpSeed + 131) - 0.5) * 2.0 * upsampleWarpM;
            const dzM = (fbm2D(wx * warpFreq + 17.3, wz * warpFreq - 11.7, 2, warpSeed + 277) - 0.5) * 2.0 * upsampleWarpM;
            uBiome = clamp(ux + dxM / data.sizeM, 0, 1);
            vBiome = clamp(vz + dzM / data.sizeM, 0, 1);
          }
          const ex = Math.min(ecoSize - 1, Math.round(uBiome * (ecoSize - 1)));
          const ez = Math.min(ecoSize - 1, Math.round(vBiome * (ecoSize - 1)));
          biomeBankBuf[dstO] = ecoSrc.warpedBiomeMask[ez * ecoSize + ex];
        } else {
          biomeBankBuf[dstO] = data.biomeMask[srcIdx];
        }
        biomeBankBuf[dstO + 1] = bCode;
        biomeBankBuf[dstO + 2] = bw;
        biomeBankBuf[dstO + 3] = 255;
      }
    }

    this.biomeBankTex = new THREE.DataTexture(biomeBankBuf, texSize, texSize, THREE.RGBAFormat);
    this.biomeBankTex.magFilter = THREE.NearestFilter;
    this.biomeBankTex.minFilter = THREE.NearestFilter;
    this.biomeBankTex.generateMipmaps = false;
    this.biomeBankTex.unpackAlignment = 1;
    this.biomeBankTex.flipY = false;
    this.biomeBankTex.wrapS = THREE.ClampToEdgeWrapping;
    this.biomeBankTex.wrapT = THREE.ClampToEdgeWrapping;
    this.biomeBankTex.needsUpdate = true;

    if (!this.mainGroundAtlas) {
      const tileW = STANDARD_TEX_W;
      const tileH = STANDARD_TEX_H;
      const atlasCanvas = document.createElement('canvas');
      atlasCanvas.width = tileW * 2;
      atlasCanvas.height = tileH * 2;
      const ctx = atlasCanvas.getContext('2d')!;
      ctx.imageSmoothingEnabled = false;
      // Top row (flipY=true => v in [0.5, 1.0]): forestFloor=(0,0), grass=(1,0)
      // Bottom row (flipY=true => v in [0.0, 0.5]): rock=(0,1), dirt=(1,1)
      ctx.drawImage(this.groundTex.forestFloor.image as CanvasImageSource, 0, 0, tileW, tileH);
      ctx.drawImage(this.groundTex.grass.image as CanvasImageSource, tileW, 0, tileW, tileH);
      ctx.drawImage(this.groundTex.rock.image as CanvasImageSource, 0, tileH, tileW, tileH);
      ctx.drawImage(this.groundTex.dirt.image as CanvasImageSource, tileW, tileH, tileW, tileH);
      const atlasImg = ctx.getImageData(0, 0, tileW * 2, tileH * 2);
      this.mainGroundAtlas = makeMipmappedTextureFromRgba(atlasImg.data, tileW * 2, tileH * 2, {
        opaque: true,
        cellWidth: tileW,
        cellHeight: tileH,
        maxLevels: 5,
        mipContrastSoften: 0.14,
        repeat: false,
        isColor: true,
      });
    }

    if (!this.extraGroundAtlas) {
      const tileW = STANDARD_TEX_W;
      const tileH = STANDARD_TEX_H;
      const atlasCanvas = document.createElement('canvas');
      atlasCanvas.width = tileW * 4;
      atlasCanvas.height = tileH * 2;
      const ctx = atlasCanvas.getContext('2d')!;
      ctx.imageSmoothingEnabled = false;
      // Left 2x2 (u in [0.0, 0.5]):
      //   Top row (flipY=true => v in [0.5, 1.0]): sand=(0,0), gravel=(1,0)
      //   Bottom row (flipY=true => v in [0.0, 0.5]): mud=(0,1), snow=(1,1)
      ctx.drawImage(this.groundTex.sand.image as CanvasImageSource, 0, 0, tileW, tileH);
      ctx.drawImage(this.groundTex.gravel.image as CanvasImageSource, tileW, 0, tileW, tileH);
      ctx.drawImage(this.groundTex.mud.image as CanvasImageSource, 0, tileH, tileW, tileH);
      ctx.drawImage(this.groundTex.snow.image as CanvasImageSource, tileW, tileH, tileW, tileH);
      // Right 2x2 (u in [0.5, 1.0]): African Savanna ground variants packed into the same sampler2D unit
      //   (2,0)=rust-red laterite, (3,0)=sandy tan soil, (2,1)=dark cracked mud, (3,1)=spare
      const savImg = this.foliageTex?.savannaGroundVariants?.image as CanvasImageSource | undefined;
      if (savImg) {
        ctx.drawImage(savImg, 0, 0, tileW, tileH, tileW * 2, 0, tileW, tileH);
        ctx.drawImage(savImg, tileW, 0, tileW, tileH, tileW * 3, 0, tileW, tileH);
        ctx.drawImage(savImg, tileW * 2, 0, tileW, tileH, tileW * 2, tileH, tileW, tileH);
        ctx.drawImage(savImg, tileW, 0, tileW, tileH, tileW * 3, tileH, tileW, tileH);
      } else {
        ctx.drawImage(this.groundTex.dirt.image as CanvasImageSource, tileW * 2, 0, tileW, tileH);
        ctx.drawImage(this.groundTex.sand.image as CanvasImageSource, tileW * 3, 0, tileW, tileH);
        ctx.drawImage(this.groundTex.mud.image as CanvasImageSource, tileW * 2, tileH, tileW, tileH);
        ctx.drawImage(this.groundTex.sand.image as CanvasImageSource, tileW * 3, tileH, tileW, tileH);
      }
      const atlasImg = ctx.getImageData(0, 0, tileW * 4, tileH * 2);
      this.extraGroundAtlas = makeMipmappedTextureFromRgba(atlasImg.data, tileW * 4, tileH * 2, {
        opaque: true,
        cellWidth: tileW,
        cellHeight: tileH,
        maxLevels: 5,
        mipContrastSoften: 0.14,
        repeat: false,
        isColor: true,
      });
    }

    // 2. Blurred natural RGB colour template texture (padded RGBA for universal WebGL2 compatibility)
    const tSize = data.colorTintSize;
    const tintRgba = new Uint8Array(tSize * tSize * 4);
    for (let i = 0; i < tSize * tSize; i++) {
      tintRgba[i * 4] = data.colorTintRgb[i * 3];
      tintRgba[i * 4 + 1] = data.colorTintRgb[i * 3 + 1];
      tintRgba[i * 4 + 2] = data.colorTintRgb[i * 3 + 2];
      tintRgba[i * 4 + 3] = 255;
    }
    this.tintTex = new THREE.DataTexture(tintRgba, tSize, tSize, THREE.RGBAFormat);
    this.tintTex.magFilter = THREE.LinearFilter;
    this.tintTex.minFilter = THREE.LinearFilter;
    this.tintTex.generateMipmaps = false;
    this.tintTex.unpackAlignment = 1;
    this.tintTex.flipY = false;
    this.tintTex.wrapS = THREE.ClampToEdgeWrapping;
    this.tintTex.wrapT = THREE.ClampToEdgeWrapping;
    this.tintTex.needsUpdate = true;

    if (ecoSrc && ecoSrc.ecoRgba.length === ecoSrc.size * ecoSrc.size * 4) {
      this.ecoTex = new THREE.DataTexture(
        new Uint8Array(ecoSrc.ecoRgba),
        ecoSrc.size,
        ecoSrc.size,
        THREE.RGBAFormat,
      );
      this.ecoTex.magFilter = THREE.LinearFilter;
      this.ecoTex.minFilter = THREE.LinearFilter;
      this.ecoTex.generateMipmaps = false;
      this.ecoTex.unpackAlignment = 1;
      this.ecoTex.flipY = false;
      this.ecoTex.wrapS = THREE.ClampToEdgeWrapping;
      this.ecoTex.wrapT = THREE.ClampToEdgeWrapping;
      this.ecoTex.needsUpdate = true;
    } else {
      this.ecoTex = null;
    }

    if (ecoSrc?.surfaceRgba && ecoSrc.surfaceRgba.length === ecoSrc.size * ecoSrc.size * 4) {
      this.surfaceTex = new THREE.DataTexture(
        new Uint8Array(ecoSrc.surfaceRgba),
        ecoSrc.size,
        ecoSrc.size,
        THREE.RGBAFormat,
      );
      this.surfaceTex.magFilter = THREE.LinearFilter;
      this.surfaceTex.minFilter = THREE.LinearFilter;
      this.surfaceTex.generateMipmaps = false;
      this.surfaceTex.unpackAlignment = 1;
      this.surfaceTex.flipY = false;
      this.surfaceTex.wrapS = THREE.ClampToEdgeWrapping;
      this.surfaceTex.wrapT = THREE.ClampToEdgeWrapping;
      this.surfaceTex.needsUpdate = true;
    } else {
      this.surfaceTex = null;
    }

    // Resolve Tropical Palm Paradise weight (with dry-coast exclusion) and build sea-only distance/gradient field
    // strictly from oceanMask (inland lakes & rivers never get sea beaches or leaning palms!).
    const mapClimate = lookupClimateWeights(data.params.lat, data.params.lon);
    const tpRawW = lookupTropicalParadiseWeight(data.params.lat, data.params.lon);
    const tpActiveW = isDryTropicalCoastBlocked(mapClimate) ? 0 : tpRawW;
    this.tropicalParadiseWeight = tpActiveW;
    this.tropicalVolcanicFactor = tpActiveW > 0.01 ? lookupTropicalVolcanicFactor(data.params.lat, data.params.lon) : 0;
    const tpSeed =
      ((Math.round(data.params.lat * 1000) * 73856093) ^ (Math.round(data.params.lon * 1000) * 19349663)) >>> 0;
    const oceanEcoSrcForSea = data.ecology?.oceanMask ? data.ecology : data.preview.ecology;
    const oMaskForSea = oceanEcoSrcForSea?.oceanMask;
    const oSizeForSea = oceanEcoSrcForSea?.size ?? 0;
    this.seaField =
      oMaskForSea && oSizeForSea >= 2
        ? computeSeaOnlyDistanceField(oMaskForSea, oSizeForSea, data.sizeM)
        : null;

    // Build warm-belt ground shading map (R=hotDesert, G=savanna, B=rainforest, A=med+groves)
    // and optional palm oasis / tropical beach map (R=palmCoast/oasis, G=oasisProx or seaBeachProx, B=oasisFlag, A=paradiseWeight)
    // directly from existing ecology.typeWeights so cached maps work with zero MAP_DATA_VERSION bump.
    const tw = ecoSrc?.typeWeights;
    const ecoCells = ecoSrc ? ecoSrc.size * ecoSrc.size : 0;
    const twChannels = tw && ecoCells > 0 ? Math.floor(tw.length / ecoCells) : 0;
    const hasSeaField = Boolean(this.seaField?.hasOcean);
    const needTpPalmTex = tpActiveW > 0.01;
    if ((ecoSrc && tw && twChannels >= 9 && ecoSrc.size >= 2) || needTpPalmTex) {
      const wSize = ecoSrc && ecoSrc.size >= 2 ? ecoSrc.size : Math.min(128, data.gridSize);
      const wBuf = new Uint8Array(wSize * wSize * 4);
      const pBuf = new Uint8Array(wSize * wSize * 4);
      let anyWarm = false;
      let anyPalm = needTpPalmTex;
      const hasWaterSdf = Boolean(data.waterSdf && data.waterSdfSize >= 8);
      const isHotDesertMap = mapClimate.hotDesert > 0.35;
      const hasEcoTw = Boolean(ecoSrc && tw && twChannels >= 9 && ecoSrc.size === wSize);
      const tpByte = clamp(Math.round(tpActiveW * 255), 0, 255);
      for (let i = 0; i < wSize * wSize; i++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let p = 0;
        let oasisProx = 0;
        let oasisFlag = 0;
        if (hasEcoTw && tw) {
          const off = i * twChannels;
          const medW = tw[off + 8] ?? 0;
          const oliveW = twChannels > 9 ? (tw[off + 9] ?? 0) : 0;
          const orangeW = twChannels > 10 ? (tw[off + 10] ?? 0) : 0;
          const palmW = twChannels > 11 ? (tw[off + 11] ?? 0) : 0;
          const savW = twChannels > 12 ? (tw[off + 12] ?? 0) : 0;
          const desW = twChannels > 13 ? (tw[off + 13] ?? 0) : 0;
          const trfW = twChannels > 14 ? (tw[off + 14] ?? 0) : 0;

          r = clamp(Math.round(desW), 0, 255);
          g = clamp(Math.round(savW), 0, 255);
          b = clamp(Math.round(trfW), 0, 255);
          a = clamp(Math.round(medW + oliveW + orangeW * 0.45), 0, 255);
          p = clamp(Math.round(palmW), 0, 255);
          if (p > 0) {
            anyPalm = true;
            if (r > 12 || isHotDesertMap) oasisFlag = 255;
            if (oasisFlag === 255 && hasWaterSdf) {
              const gx = i % wSize;
              const gz = (i - gx) / wSize;
              const wx = (gx / Math.max(1, wSize - 1) - 0.5) * data.sizeM;
              const wz = (gz / Math.max(1, wSize - 1) - 0.5) * data.sizeM;
              const sd = sampleWaterSdfWorld(data.waterSdf!, data.waterSdfSize, data.sizeM, wx, wz);
              if (Number.isFinite(sd) && sd < 150) {
                oasisProx = clamp(Math.round((1 - Math.max(0, sd) / 150) * 255), 0, 255);
              } else if (p > 24) {
                oasisProx = clamp(Math.round(((p - 24) / 231) * 195), 48, 195);
              }
            } else if (oasisFlag === 255 && p > 24) {
              oasisProx = clamp(Math.round(((p - 24) / 231) * 195), 48, 195);
            } else if (oasisFlag === 0 && hasWaterSdf) {
              const gx = i % wSize;
              const gz = (i - gx) / wSize;
              const wx = (gx / Math.max(1, wSize - 1) - 0.5) * data.sizeM;
              const wz = (gz / Math.max(1, wSize - 1) - 0.5) * data.sizeM;
              const sd = sampleWaterSdfWorld(data.waterSdf!, data.waterSdfSize, data.sizeM, wx, wz);
              if (Number.isFinite(sd) && sd < 150) {
                oasisProx = clamp(Math.round((1 - Math.max(0, sd) / 150) * 255), 0, 255);
              }
            }
          }
        }
        let palmAlpha = 255;
        if (tpActiveW > 0.01 && oasisFlag === 0) {
          palmAlpha = tpByte;
          if (hasSeaField) {
            const gx = i % wSize;
            const gz = (i - gx) / wSize;
            const wx = (gx / Math.max(1, wSize - 1) - 0.5) * data.sizeM;
            const wz = (gz / Math.max(1, wSize - 1) - 0.5) * data.sizeM;
            const sea = sampleSeaOnlyField(this.seaField, data.sizeM, data.halfM, wx, wz);
            oasisProx = encodeSeaBeachProxByte(sea.distM);
          } else {
            oasisProx = 0;
          }
        }
        if (r > 0 || g > 0 || b > 0 || a > 0) anyWarm = true;
        const dst = i * 4;
        wBuf[dst] = r;
        wBuf[dst + 1] = g;
        wBuf[dst + 2] = b;
        wBuf[dst + 3] = a;
        pBuf[dst] = p;
        pBuf[dst + 1] = oasisProx;
        pBuf[dst + 2] = oasisFlag;
        pBuf[dst + 3] = palmAlpha;
      }
      if (anyWarm) {
        this.warmGroundTex = new THREE.DataTexture(wBuf, wSize, wSize, THREE.RGBAFormat);
        this.warmGroundTex.magFilter = THREE.LinearFilter;
        this.warmGroundTex.minFilter = THREE.LinearFilter;
        this.warmGroundTex.generateMipmaps = false;
        this.warmGroundTex.unpackAlignment = 1;
        this.warmGroundTex.flipY = false;
        this.warmGroundTex.wrapS = THREE.ClampToEdgeWrapping;
        this.warmGroundTex.wrapT = THREE.ClampToEdgeWrapping;
        this.warmGroundTex.needsUpdate = true;
      } else {
        this.warmGroundTex = null;
      }
      if (anyPalm) {
        this.palmGroundTex = new THREE.DataTexture(pBuf, wSize, wSize, THREE.RGBAFormat);
        this.palmGroundTex.magFilter = THREE.LinearFilter;
        this.palmGroundTex.minFilter = THREE.LinearFilter;
        this.palmGroundTex.generateMipmaps = false;
        this.palmGroundTex.unpackAlignment = 1;
        this.palmGroundTex.flipY = false;
        this.palmGroundTex.wrapS = THREE.ClampToEdgeWrapping;
        this.palmGroundTex.wrapT = THREE.ClampToEdgeWrapping;
        this.palmGroundTex.needsUpdate = true;
      } else {
        this.palmGroundTex = null;
      }
    } else {
      this.warmGroundTex = null;
      this.palmGroundTex = null;
    }

    const litter = buildTreeLitterMap(data.bakedTrees, data.sizeM, data.halfM, 256);
    if (litter.hasAny) {
      this.litterTex = new THREE.DataTexture(
        new Uint8Array(litter.rgba),
        litter.size,
        litter.size,
        THREE.RGBAFormat,
      );
      this.litterTex.magFilter = THREE.LinearFilter;
      this.litterTex.minFilter = THREE.LinearFilter;
      this.litterTex.generateMipmaps = false;
      this.litterTex.unpackAlignment = 1;
      this.litterTex.flipY = false;
      this.litterTex.wrapS = THREE.ClampToEdgeWrapping;
      this.litterTex.wrapT = THREE.ClampToEdgeWrapping;
      this.litterTex.needsUpdate = true;
    } else {
      this.litterTex = null;
    }

    const curvNormal = buildTerrainCurvNormalMap(data.heights, data.gridSize, data.sizeM, 512);
    this.curvTex = new THREE.DataTexture(
      new Uint8Array(curvNormal.rgba),
      curvNormal.size,
      curvNormal.size,
      THREE.RGBAFormat,
    );
    this.curvTex.magFilter = THREE.LinearFilter;
    this.curvTex.minFilter = THREE.LinearFilter;
    this.curvTex.generateMipmaps = false;
    this.curvTex.unpackAlignment = 1;
    this.curvTex.flipY = false;
    this.curvTex.wrapS = THREE.ClampToEdgeWrapping;
    this.curvTex.wrapT = THREE.ClampToEdgeWrapping;
    this.curvTex.needsUpdate = true;

    // Dedicated smooth LinearFilter water-depth & ocean mask texture (R=depth/40m, G=isOcean, B=isSandyMudBed, A=1)
    const wdSize = Math.min(256, data.gridSize);
    const wdBuf = new Uint8Array(wdSize * wdSize * 4);
    const oceanEcoSrc = data.ecology?.oceanMask ? data.ecology : data.preview.ecology;
    const oMask = oceanEcoSrc?.oceanMask;
    const oSize = oceanEcoSrc?.size ?? 0;
    const hasOceanInfo = !!oMask && oSize >= 2 && oMask.length >= oSize * oSize;
    const seaLvl =
      data.preview.detectedOceanLevelM ??
      (data.params.seaLevelEnabled ? data.minElev + data.params.seaLevelOffsetM : null);
    for (let z = 0; z < wdSize; z++) {
      const sz = Math.min(data.gridSize - 1, Math.round((z / Math.max(1, wdSize - 1)) * (data.gridSize - 1)));
      const sRow = sz * data.gridSize;
      const oz = hasOceanInfo
        ? Math.min(oSize - 1, Math.round((z / Math.max(1, wdSize - 1)) * (oSize - 1)))
        : 0;
      for (let x = 0; x < wdSize; x++) {
        const sx = Math.min(data.gridSize - 1, Math.round((x / Math.max(1, wdSize - 1)) * (data.gridSize - 1)));
        const si = sRow + sx;
        const wSurf = data.activeWaterSurface[si];
        let depthM = 0;
        if (Number.isFinite(wSurf)) {
          depthM = Math.max(0, wSurf - data.heights[si]);
        } else if (data.waterDepth[si] > 0) {
          depthM = data.waterDepth[si];
        }
        let isSea = false;
        if (hasOceanInfo && oMask) {
          const ox = Math.min(oSize - 1, Math.round((x / Math.max(1, wdSize - 1)) * (oSize - 1)));
          isSea = oMask[oz * oSize + ox] === 1;
        }
        if (!isSea && seaLvl !== null && Number.isFinite(wSurf) && Math.abs(wSurf - seaLvl) < 0.35) {
          isSea = true;
        }
        let sandyHits = 0;
        for (let dz = -1; dz <= 1; dz++) {
          const nz = clamp(sz + dz, 0, data.gridSize - 1);
          const nRow = nz * data.gridSize;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = clamp(sx + dx, 0, data.gridSize - 1);
            if (data.bankMask[nRow + nx] === BANK_SANDY_MUD) sandyHits++;
          }
        }
        const sandyBedByte = Math.round((sandyHits / 9) * 255);
        let volcByte = 255;
        if (tpActiveW > 0.01) {
          const wx = -data.halfM + (x / Math.max(1, wdSize - 1)) * data.sizeM;
          const wz = -data.halfM + (z / Math.max(1, wdSize - 1)) * data.sizeM;
          const sxl = clamp(sx - 1, 0, data.gridSize - 1);
          const sxr = clamp(sx + 1, 0, data.gridSize - 1);
          const szu = clamp(sz - 1, 0, data.gridSize - 1);
          const szd = clamp(sz + 1, 0, data.gridSize - 1);
          const dhx = (data.heights[sRow + sxr] - data.heights[sRow + sxl]) / (2 * data.spacingM);
          const dhz = (data.heights[szd * data.gridSize + sx] - data.heights[szu * data.gridSize + sx]) / (2 * data.spacingM);
          const slDeg = (Math.atan(Math.hypot(dhx, dhz)) * 180) / Math.PI;
          const vFac = computeTropicalVolcanicSandFactor(
            data.params.lat,
            data.params.lon,
            wx,
            wz,
            slDeg,
            tpSeed,
          );
          volcByte = clamp(Math.round(vFac * 255), 0, 255);
        }
        const o = (z * wdSize + x) * 4;
        wdBuf[o] = clamp(Math.round((depthM / 40) * 255), 0, 255);
        wdBuf[o + 1] = isSea ? 255 : 0;
        wdBuf[o + 2] = data.bankMask[si] === BANK_SANDY_MUD ? Math.max(200, sandyBedByte) : sandyBedByte;
        wdBuf[o + 3] = volcByte;
      }
    }
    this.waterDepthTex = new THREE.DataTexture(wdBuf, wdSize, wdSize, THREE.RGBAFormat);
    this.waterDepthTex.magFilter = THREE.LinearFilter;
    this.waterDepthTex.minFilter = THREE.LinearFilter;
    this.waterDepthTex.generateMipmaps = false;
    this.waterDepthTex.unpackAlignment = 1;
    this.waterDepthTex.flipY = false;
    this.waterDepthTex.wrapS = THREE.ClampToEdgeWrapping;
    this.waterDepthTex.wrapT = THREE.ClampToEdgeWrapping;
    this.waterDepthTex.needsUpdate = true;

    const scaledMaxElev = transformElevWithSliders(data.maxElev, data.minElev, data.maxElev, data.params);
    this.terrainMat = createBiomeTerrainMaterial(
      this.biomeBankTex,
      texSize,
      this.tintTex,
      this.groundTex,
      this.mainGroundAtlas,
      this.extraGroundAtlas,
      this.cliffTex,
      this.shared,
      data.sizeM,
      data.minElev,
      Math.max(data.minElev + 1, scaledMaxElev),
      this.ecoTex ?? undefined,
      this.litterTex ?? undefined,
      this.curvTex,
      curvNormal.size,
      ecoSize,
      this.surfaceTex ?? undefined,
      this.waterDepthTex,
      this.warmGroundTex ?? undefined,
      this.palmGroundTex ?? undefined,
    );

    // 3. Register exact final 4 m heightfield as single source of truth for player/world collision
    this.sampler.register({
      key: 'hf:world',
      minX: -data.halfM,
      minZ: -data.halfM,
      sizeM: data.sizeM,
      segments: data.gridSize - 1,
      heights: data.heights,
    });

    // 4. Split square world into even chunks (~512 m) with shoreline-preserving adaptive LOD & skirts
    const countPerSide = Math.max(2, Math.round(data.sizeM / TARGET_CHUNK_M));
    const chunkSizeM = data.sizeM / countPerSide;
    for (let cz = 0; cz < countPerSide; cz++) {
      for (let cx = 0; cx < countPerSide; cx++) {
        const minX = -data.halfM + cx * chunkSizeM;
        const minZ = -data.halfM + cz * chunkSizeM;
        const hasWater = this.chunkContainsWater(data, minX, minZ, chunkSizeM);
        const initLod: 0 | 1 | 2 = 2;
        const key = `hf:${cx},${cz}`;
        const built = this.buildChunkMesh(data, minX, minZ, chunkSizeM, LOD_SEGS[initLod]);
        const mesh = new THREE.Mesh(built.geo, this.terrainMat);
        mesh.name = key;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.chunks.push({
          key,
          cx,
          cz,
          minX,
          minZ,
          sizeM: chunkSizeM,
          hasWater,
          lod: initLod,
          targetLod: initLod,
          mesh,
          triangles: built.triangles,
        });
      }
    }

    this.buildWaterMeshes(data);
    this.buildReedTufts(data);
    this.buildTropicalBeachProps(data);
    if (this.tropicalParadiseWeight > 0.25) {
      if (!this.tpRenderer) {
        this.tpRenderer = new TropicalParadiseRenderer(this.shared);
        this.reedGroup.add(this.tpRenderer.group);
      }
      this.tpRenderer.build({
        data,
        sampler: this.sampler,
        seaField: this.seaField,
        tropicalParadiseWeight: this.tropicalParadiseWeight,
        isInWater: (wx, wz) => this.getWaterAt(wx, wz) !== null,
      });
    }
    this.buildBorderWalls(data);
    this.recountTris();
    this.lastLodX = Infinity;
    this.lastLodZ = Infinity;
    if (this.violationsVisible) {
      this.refreshViolationMarkers();
    }

    const treeLineM = estimateTreeLineM(data.params.lat);
    this.shared.uTreeLineM.value = treeLineM;
    const field = this.buildForestFieldFromBiomeMask(data, treeLineM);
    this.forestField = field;
    return field;
  }

  private buildChunkMesh(
    data: GeneratedMapData,
    minX: number,
    minZ: number,
    sizeM: number,
    seg: number,
  ): { geo: THREE.BufferGeometry; triangles: number } {
    const built = buildAdaptiveChunkGeometry({
      heights: data.heights,
      gridSize: data.gridSize,
      worldSizeM: data.sizeM,
      minX,
      minZ,
      chunkSizeM: sizeM,
      coarseSeg: seg,
      waterTileMeta: data.waterTileMeta,
      waterTileMap: this.waterTileMap,
      fineStepM: data.spacingM,
      skirtDepthM: 12,
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(built.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(built.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(built.indices, 1));
    return { geo, triangles: built.triangles };
  }

  private chunkContainsWater(data: GeneratedMapData, minX: number, minZ: number, sizeM: number): boolean {
    const maxX = minX + sizeM;
    const maxZ = minZ + sizeM;
    if (data.waterTiles && data.waterTiles.length > 0) {
      for (const t of data.waterTiles) {
        if (t.minX + t.sizeM >= minX && t.minX <= maxX && t.minZ + t.sizeM >= minZ && t.minZ <= maxZ) {
          return true;
        }
      }
      return false;
    }
    if (data.waterSdf && data.waterSdfSize >= 8) {
      const n = data.waterSdfSize;
      const ix0 = clamp(Math.floor(((minX + data.halfM) / data.sizeM) * (n - 1)), 0, n - 1);
      const ix1 = clamp(Math.ceil(((maxX + data.halfM) / data.sizeM) * (n - 1)), 0, n - 1);
      const iz0 = clamp(Math.floor(((minZ + data.halfM) / data.sizeM) * (n - 1)), 0, n - 1);
      const iz1 = clamp(Math.ceil(((maxZ + data.halfM) / data.sizeM) * (n - 1)), 0, n - 1);
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = iz * n;
        for (let ix = ix0; ix <= ix1; ix++) {
          if (data.waterSdf[row + ix] <= 4) return true;
        }
      }
    }
    return false;
  }

  private buildWaterMeshes(data: GeneratedMapData): void {
    this.waterSamples.length = 0;
    this.waterMat = new THREE.MeshLambertMaterial({
      map: this.waterTex.surface,
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const depthTexForWater = this.waterDepthTex ?? this.tintTex;
    const hasDepthTex = this.waterDepthTex ? 1.0 : 0.0;
    this.waterMat.customProgramCacheKey = () => 'psx-hf-water-fresnel-v7';
    this.waterMat.onBeforeCompile = (shader) => {
      shader.uniforms.uUnderwater = this.shared.uUnderwater;
      shader.uniforms.uUnderwaterTime = this.shared.uUnderwaterTime;
      shader.uniforms.uUnderwaterNight = this.shared.uUnderwaterNight;
      shader.uniforms.uWaterSkyColor = this.waterSkyColor;
      shader.uniforms.uWaterNightFactor = this.waterNightFactor;
      shader.uniforms.uWaterRainIntensity = this.waterRainIntensity;
      shader.uniforms.uWaterWindSpeed = this.waterWindSpeed;
      shader.uniforms.uHasWaterDepthMap = { value: hasDepthTex };
      shader.uniforms.uWaterDepthMap = { value: depthTexForWater };
      shader.uniforms.uWorldSizeM = { value: data.sizeM };
      shader.uniforms.uTropicalParadise = this.shared.uTropicalParadise;
      shader.uniforms.uTropicalVolcanic = this.shared.uTropicalVolcanic;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vHfWaterWorldPos;`,
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vHfWaterWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uUnderwater;
          uniform float uUnderwaterTime;
          uniform float uUnderwaterNight;
          uniform vec3 uWaterSkyColor;
          uniform float uWaterNightFactor;
          uniform float uWaterRainIntensity;
          uniform float uWaterWindSpeed;
          uniform float uHasWaterDepthMap;
          uniform sampler2D uWaterDepthMap;
          uniform float uWorldSizeM;
          uniform float uTropicalParadise;
          uniform float uTropicalVolcanic;
          varying vec3 vHfWaterWorldPos;
          float waterHash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }
          float bayer4Water(vec2 p) {
            vec2 c = floor(mod(p, 4.0));
            float b = mod(c.x + c.y * 2.0, 2.0) * 8.0
                    + mod(c.y, 2.0) * 4.0
                    + floor(mod(c.x + c.y * 2.0, 4.0) * 0.5) * 2.0
                    + floor(c.y * 0.5);
            return (b + 0.5) * 0.0625;
          }`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          if (!gl_FrontFacing && uUnderwater > 0.5) {
            // Underwater underside: moving ripples + Snell's window overhead + dark reflection outside
            vec3 uRay = normalize(vHfWaterWorldPos - cameraPosition);
            vec2 wp = vHfWaterWorldPos.xz;
            float t = uUnderwaterTime;
            float rip1 = sin(wp.x * 0.65 + t * 2.1 + sin(wp.y * 0.43 - t * 1.4));
            float rip2 = sin(wp.y * 0.78 - t * 1.8 + cos(wp.x * 0.52 + t * 1.1));
            vec2 ripN = vec2(rip1 + rip2 * 0.5, rip2 - rip1 * 0.5) * 0.08;
            vec3 wNorm = normalize(vec3(ripN.x, 1.0, ripN.y));
            float cosUp = max(0.0, dot(uRay, wNorm));
            // Water->air critical angle ~48.6 deg -> cos(48.6) ~= 0.661
            float snell = smoothstep(0.60, 0.74, cosUp);
            float rim = exp(-pow((cosUp - 0.67) * 14.0, 2.0)) * (0.55 + 0.45 * rip1);
            float dayFade = mix(1.0, 0.22, clamp(uUnderwaterNight, 0.0, 1.0));
            vec3 skyWin = vec3(0.56, 0.86, 0.94) * dayFade * (0.85 + 0.15 * rip2);
            vec3 tirDark = vec3(0.04, 0.14, 0.17) * mix(1.0, 0.35, uUnderwaterNight) + vec3(0.06, 0.16, 0.18) * max(0.0, rip1);
            diffuseColor.rgb = mix(tirDark, skyWin, snell) + vec3(0.28, 0.58, 0.64) * rim * 0.45 * dayFade;
            diffuseColor.a = 0.96;
          } else {
            vec2 wUv = clamp((vHfWaterWorldPos.xz + uWorldSizeM * 0.5) / uWorldSizeM, 0.0, 1.0);
            float depthM = 6.0;
            float isSea = 0.0;
            float isSandyBed = 0.0;
            if (uHasWaterDepthMap > 0.5) {
              vec4 wd = texture2D(uWaterDepthMap, wUv);
              depthM = wd.r * 40.0;
              isSea = wd.g;
              isSandyBed = wd.b;
            }
            // Extract crisp scrolling PS1 ripple brightness modulation from the 64x64 surface texture
            float texLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            float ripMod = clamp(texLum * 3.1, 0.76, 1.24);
            float waveSwirl = 0.5 + 0.5 * sin(vHfWaterWorldPos.x * 0.075 + uUnderwaterTime * 0.8 + cos(vHfWaterWorldPos.z * 0.068 - uUnderwaterTime * 0.6));
            ripMod *= mix(0.92, 1.08, waveSwirl);

            // Depth-driven color ramp: clear turquoise shallows (or milky pale turquoise-olive over sandy silt beds)
            float midT = smoothstep(0.9, 6.5, depthM);
            float deepT = smoothstep(5.5, 18.0, depthM);
            vec3 shallowCol = mix(vec3(0.16, 0.42, 0.42), vec3(0.15, 0.49, 0.50), isSea);
            shallowCol = mix(shallowCol, vec3(0.21, 0.44, 0.36), smoothstep(0.15, 0.75, isSandyBed) * 0.78);
            vec3 midCol = mix(vec3(0.09, 0.25, 0.31), vec3(0.07, 0.26, 0.37), isSea);
            midCol = mix(midCol, vec3(0.14, 0.32, 0.28), smoothstep(0.20, 0.80, isSandyBed) * 0.42);
            vec3 deepCol = mix(vec3(0.05, 0.13, 0.19), vec3(0.032, 0.105, 0.185), isSea);
            vec3 baseWater = mix(shallowCol, midCol, midT);
            baseWater = mix(baseWater, deepCol, deepT) * ripMod;

            // Subtle Fresnel sky reflection (kept controlled so deep ocean stays rich dark blue, never washed grey)
            vec3 wViewDir = normalize(cameraPosition - vHfWaterWorldPos);
            float wFresnel = pow(1.0 - max(wViewDir.y, 0.0), 3.4);
            vec3 daySkyRef = mix(vec3(0.16, 0.30, 0.40), uWaterSkyColor * 0.72, 0.45);
            vec3 nightSkyRef = uWaterSkyColor * 1.1;
            vec3 skyRef = mix(daySkyRef, nightSkyRef, clamp(uWaterNightFactor, 0.0, 1.0));
            baseWater = mix(baseWater, skyRef, clamp(0.08 + wFresnel * 0.38, 0.0, 0.44));

            float rippleSheen = 0.5 + 0.5 * sin(vHfWaterWorldPos.x * 0.22 + vHfWaterWorldPos.z * 0.19 + uUnderwaterTime * 1.1);
            baseWater += uWaterSkyColor * (0.12 + wFresnel * 0.30) * (0.65 + rippleSheen * 0.35) * clamp(uWaterNightFactor, 0.0, 1.0);

            // Crisp PS1 Bayer-dithered shallow shoreline foam hugging coastal ledges (depthM < 0.9 m)
            float edgeDist = 1.0 - smoothstep(0.15, 1.15, depthM);
            if (edgeDist > 0.02) {
              float fWave = sin(vHfWaterWorldPos.x * 0.52 + vHfWaterWorldPos.z * 0.46 - uUnderwaterTime * 2.1) * 0.5 + 0.5;
              float fScore = edgeDist * 0.78 + fWave * 0.26 - 0.12;
              float fDith = step(bayer4Water(gl_FragCoord.xy), clamp(fScore, 0.0, 1.0));
              vec3 foamCol = mix(vec3(0.58, 0.66, 0.68), uWaterSkyColor * 0.65, clamp(uWaterNightFactor, 0.0, 1.0));
              baseWater = mix(baseWater, foamCol, fDith * 0.65 * mix(0.65, 1.0, isSea));
            }

            // Tropical Palm Paradise real-bathymetry lagoon water (strictly sea-only, never inland lakes/rivers
            // and never invented lagoons on deep open drop-off coastlines!)
            float tpLagoonActive = clamp(uTropicalParadise, 0.0, 1.0) * smoothstep(0.35, 0.75, isSea);
            if (tpLagoonActive > 0.01) {
              float lagoonShallow = 1.0 - smoothstep(4.5, 11.5, depthM);
              float reefZone = smoothstep(1.1, 2.5, depthM) * (1.0 - smoothstep(5.4, 8.6, depthM));
              float nReefA = sin(vHfWaterWorldPos.x * 0.048 + cos(vHfWaterWorldPos.z * 0.041)) * cos(vHfWaterWorldPos.z * 0.052) * 0.5 + 0.5;
              float nReefB = sin(vHfWaterWorldPos.x * 0.13 - vHfWaterWorldPos.z * 0.11) * 0.5 + 0.5;
              float reefPatch = smoothstep(0.56, 0.84, nReefA * 0.65 + nReefB * 0.35) * reefZone;

              vec3 lagShallow = vec3(0.14, 0.76, 0.74);  // vibrant clear Hawaiian turquoise
              vec3 lagMid = vec3(0.06, 0.48, 0.62);      // luminous aquamarine lagoon
              vec3 lagDeep = vec3(0.025, 0.14, 0.32);    // rich Pacific sapphire outside
              vec3 lagCol = mix(lagShallow, lagMid, smoothstep(1.2, 6.2, depthM));
              lagCol = mix(lagCol, lagDeep, smoothstep(6.2, 16.0, depthM));
              // Subtle darker coral reef patches strictly inside real shallow bathymetry
              lagCol = mix(lagCol, vec3(0.07, 0.24, 0.26), reefPatch * 0.68);
              lagCol *= ripMod;

              // Animated shallow caustic ripple light patterns (fade with depth, distance & night)
              float cDistFade = 1.0 - smoothstep(26.0, 120.0, length(cameraPosition.xz - vHfWaterWorldPos.xz));
              float cDepthFade = (1.0 - smoothstep(0.6, 6.8, depthM)) * lagoonShallow;
              if (cDistFade > 0.01 && cDepthFade > 0.01) {
                vec2 cp = vHfWaterWorldPos.xz * 0.48;
                float ct = uUnderwaterTime;
                float c1 = sin(cp.x * 1.8 + sin(cp.y * 1.5 + ct * 1.35) + ct * 0.75);
                float c2 = sin(cp.y * 2.0 + cos(cp.x * 1.6 - ct * 1.15) - ct * 0.68);
                float caustic = pow(clamp((c1 * c2 + 0.65) * 0.68, 0.0, 1.0), 3.2);
                lagCol += vec3(0.30, 0.56, 0.54) * caustic * cDepthFade * cDistFade * (1.0 - uWaterNightFactor * 0.80) * 0.72;
              }

              // Re-apply subtle tropical Fresnel sky reflection
              vec3 lagSkyRef = mix(vec3(0.28, 0.56, 0.76), uWaterSkyColor * 0.82, 0.45);
              lagCol = mix(lagCol, mix(lagSkyRef, nightSkyRef, clamp(uWaterNightFactor, 0.0, 1.0)), clamp(0.06 + wFresnel * 0.34, 0.0, 0.40));

              // Thin moving white surf foam line right at the wet sand edge (depthM < 0.85 m)
              float surfEdge = 1.0 - smoothstep(0.06, 0.88, depthM);
              if (surfEdge > 0.02) {
                float surfWave = sin(vHfWaterWorldPos.x * 0.68 + vHfWaterWorldPos.z * 0.58 - uUnderwaterTime * 2.4) * 0.5 + 0.5;
                float surfRing = smoothstep(0.26, 0.72, surfEdge * 0.82 + surfWave * 0.34);
                float surfDith = step(bayer4Water(gl_FragCoord.xy), surfRing);
                vec3 surfFoam = mix(vec3(0.90, 0.94, 0.95), uWaterSkyColor * 0.7, clamp(uWaterNightFactor, 0.0, 1.0));
                lagCol = mix(lagCol, surfFoam, surfDith * surfEdge * 0.86);
              }
              baseWater = mix(baseWater, lagCol, tpLagoonActive);
            }

            // Realistic opacity: shallow water shows rocky/sandy bottom; deep sea (> 10 m) is fully opaque!
            float shallowAlpha = mix(0.46, 0.78, smoothstep(0.1, 3.2, depthM));
            float midAlpha = mix(0.78, 0.95, smoothstep(3.2, 9.5, depthM));
            float waterAlpha = mix(shallowAlpha, midAlpha, step(3.2, depthM));
            waterAlpha = mix(waterAlpha, 1.0, smoothstep(8.5, 14.5, depthM));
            if (tpLagoonActive > 0.01) {
              // Extra crystal-clear lagoon shallows so pale coral sand clearly shines through
              float clearLagoonAlpha = mix(0.26, 0.62, smoothstep(0.15, 4.2, depthM));
              clearLagoonAlpha = mix(clearLagoonAlpha, 0.94, smoothstep(4.2, 11.5, depthM));
              waterAlpha = mix(waterAlpha, clearLagoonAlpha, tpLagoonActive);
            }
            // Grazing Fresnel angle also increases opacity like real water
            waterAlpha = clamp(max(waterAlpha, mix(0.58, 0.34, tpLagoonActive) + wFresnel * 0.42), 0.24, 1.0);

            // Rain darkening + wind-chop contrast + expanding concentric raindrop ripples
            float rainAmt = clamp(uWaterRainIntensity, 0.0, 1.0);
            float chopBoost = clamp((uWaterWindSpeed - 1.0) * 0.22, 0.0, 0.45);
            baseWater *= mix(1.0, 0.78, rainAmt * 0.85 + chopBoost * 0.35);
            if (rainAmt > 0.03) {
              float wDist = length(cameraPosition.xz - vHfWaterWorldPos.xz);
              float ripFade = 1.0 - smoothstep(18.0, 72.0, wDist);
              if (ripFade > 0.01) {
                vec2 rCell = vHfWaterWorldPos.xz * 1.15;
                vec2 rId = floor(rCell);
                vec2 rF = fract(rCell);
                float h1 = waterHash21(rId);
                float h2 = waterHash21(rId + vec2(17.3, 43.7));
                float rSpeed = 1.35 + rainAmt * 1.2;
                float rPhase = fract(uUnderwaterTime * rSpeed + h1);
                vec2 center = vec2(0.22 + h2 * 0.56, 0.22 + fract(h1 * 7.13) * 0.56);
                float rd = length(rF - center);
                float ringR = rPhase * 0.44;
                float ring = smoothstep(0.055, 0.0, abs(rd - ringR)) * (1.0 - rPhase);
                float dropActive = step(1.0 - rainAmt * 0.82, fract(h1 * 13.7 + h2 * 5.3));
                baseWater += vec3(0.22, 0.27, 0.31) * ring * dropActive * rainAmt * ripFade * (1.0 - uWaterNightFactor * 0.65);
              }
            }

            diffuseColor.rgb = baseWater;
            diffuseColor.a = waterAlpha;
          }`,
        );
    };

    // Preferred: sparse 4 m water tiles (exact analytic river SDF, low memory, frustum-culled!)
    if (data.waterTiles && data.waterTiles.length > 0) {
      const clipBounds = {
        minX: -data.halfM,
        maxX: data.halfM,
        minZ: -data.halfM,
        maxZ: data.halfM,
      };
      for (const tile of data.waterTiles) {
        const built = buildWaterMeshFromSdf(
          tile.sdf,
          tile.level,
          tile.gridSize,
          tile.sizeM,
          0,
          0.065,
          WATER_EDGE_TUCK_M,
          tile.minX,
          tile.minZ,
          clipBounds,
        );
        if (!built) continue;
        const mesh = new THREE.Mesh(built.geometry, this.waterMat);
        mesh.name = `water-tile:${tile.tx},${tile.tz}`;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        this.waterGroup.add(mesh);
        for (const s of built.samples) {
          if (this.waterSamples.length < 96) this.waterSamples.push(s);
        }
      }
      return;
    }

    // Fallback: single dense unified SDF water surface mesh (older saved maps)
    if (data.waterSdf && data.waterSdfLevel && data.waterSdfSize >= 8) {
      const built = buildWaterMeshFromSdf(
        data.waterSdf,
        data.waterSdfLevel,
        data.waterSdfSize,
        data.sizeM,
        0,
        0.065,
        Math.max(0.8, (data.sizeM / data.waterSdfSize) * 0.2),
      );
      if (built) {
        const mesh = new THREE.Mesh(built.geometry, this.waterMat);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        this.waterGroup.add(mesh);
        for (const s of built.samples) {
          if (this.waterSamples.length < 96) this.waterSamples.push(s);
        }
      }
      return;
    }

    // Legacy fallback for older v2/v3 saved maps lacking stored SDF arrays
    const builtLakes = buildLakesGeometry(data.lakes ?? [], data.sizeM, 0);
    if (builtLakes) {
      const mesh = new THREE.Mesh(builtLakes.geometry, this.waterMat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.waterGroup.add(mesh);
      for (const s of builtLakes.samples) {
        if (this.waterSamples.length < 96) this.waterSamples.push(s);
      }
    }
    if (data.params.seaLevelEnabled) {
      const seaY = data.minElev + data.params.seaLevelOffsetM;
      const seaGeo = new THREE.PlaneGeometry(data.sizeM, data.sizeM, 1, 1);
      seaGeo.rotateX(-Math.PI / 2);
      this.seaMesh = new THREE.Mesh(seaGeo, this.waterMat);
      this.seaMesh.castShadow = false;
      this.seaMesh.receiveShadow = true;
      this.seaMesh.position.y = seaY;
      this.waterGroup.add(this.seaMesh);
    }
  }

  setWaterLighting(skyHex: number, nightFactor: number, rainIntensity = 0, windSpeed = 1.0): void {
    this.waterSkyColor.value.setHex(skyHex);
    this.waterNightFactor.value = clamp(nightFactor, 0, 1);
    this.waterRainIntensity.value = clamp(rainIntensity, 0, 1);
    this.waterWindSpeed.value = Math.max(0.2, windSpeed);
  }

  private buildReedTufts(data: GeneratedMapData): void {
    // Skip all riparian vegetation & driftwood when map has no visible water bodies
    const hasWater =
      this.waterSamples.length > 0 ||
      this.seaMesh !== null ||
      (data.waterTiles && data.waterTiles.length > 0) ||
      data.params.seaLevelEnabled;
    if (!hasWater) return;

    // Grounded shoreline ecosystem: reeds/cattails in BANK_REEDS, sedge tussocks along moist banks,
    // and sparse weathered driftwood logs on sandy/gravelly beaches.
    const reedCandidates: Array<{ x: number; y: number; z: number; s: number; r: number }> = [];
    const sedgeCandidates: Array<{ x: number; y: number; z: number; s: number; r: number }> = [];
    const driftCandidates: Array<{ x: number; y: number; z: number; len: number; rad: number; r: number }> = [];
    const shoreRockCandidates: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; ry: number; rx: number; shade: number }> = [];
    const step = Math.max(2, Math.floor(data.gridSize / 190));
    const half = data.halfM;
    const MAX_SEDGE = 2400;
    const MAX_DRIFT = 220;
    const MAX_SHORE_ROCKS = 680;

    for (let iz = 1; iz < data.gridSize - 1; iz += step) {
      const wzBase = -half + (iz / (data.gridSize - 1)) * data.sizeM;
      const row = iz * data.gridSize;
      for (let ix = 1; ix < data.gridSize - 1; ix += step) {
        const idx = row + ix;
        const bW = data.bankWeight[idx];
        const bank = data.bankMask[idx];
        if (bW < (bank === BANK_SANDY_MUD ? 24 : 110)) continue;
        const n = hash2D(ix, iz, 9137);
        const wx = -half + (ix / (data.gridSize - 1)) * data.sizeM + (n - 0.5) * 4.5;
        const wz = wzBase + (hash2D(ix + 7, iz + 3, 9151) - 0.5) * 4.5;
        const y = this.sampler.heightAt(wx, wz) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx, wz);
        const wSample = this.getWaterAt(wx, wz);
        const wSurf = wSample ? wSample.surfaceY : null;
        // Skip temperate cattail reeds, sedges, and grey limestone boulders on Tropical Palm Paradise ocean beaches
        // (inland lakes/rivers far from sea keep their natural riparian plants!).
        if (this.tropicalParadiseWeight > 0.35 && this.seaField?.hasOcean) {
          const seaCheck = sampleSeaOnlyField(this.seaField, data.sizeM, data.halfM, wx, wz);
          if (seaCheck.distM < 56) continue;
        }

        if (bank === BANK_SANDY_MUD) {
          // Organic sweeping marsh-lobe noise so reed beds form peninsulas/coves, not uniform hedges
          const lobe = fbm2D(wx * 0.011, wz * 0.011, 2, 4129);
          const subLobe = fbm2D(wx * 0.028 + 13.7, wz * 0.028 - 9.2, 2, 7351);
          const inWaterMarsh =
            wSurf !== null &&
            y >= wSurf - 0.85 &&
            y <= wSurf + 0.15 &&
            lobe > 0.43;
          if (inWaterMarsh) {
            if (n > 0.18 && reedCandidates.length < MAX_REED_TUFTS) {
              reedCandidates.push({
                x: wx,
                y: y - 0.06,
                z: wz,
                s: 1.05 + hash2D(ix, iz + 11, 9161) * 1.25,
                r: hash2D(ix + 5, iz, 9173) * Math.PI * 2,
              });
            }
            if (subLobe > 0.42 && n > 0.28 && sedgeCandidates.length < MAX_SEDGE) {
              sedgeCandidates.push({
                x: wx + (hash2D(ix + 3, iz + 9, 9187) - 0.5) * 2.2,
                y: Math.max(y - 0.05, wSurf - 0.32),
                z: wz + (hash2D(ix + 11, iz + 5, 9199) - 0.5) * 2.2,
                s: 0.72 + hash2D(ix + 13, iz, 9203) * 0.85,
                r: hash2D(ix, iz + 17, 9221) * Math.PI * 2,
              });
            }
          } else if (wSample === null) {
            const sdfD = this.getWaterSignedDistance(wx, wz);
            const inRearReedBelt =
              ((bW >= 26 && bW <= 115) || (sdfD >= 18 && sdfD <= 90)) &&
              lobe > 0.32;
            if (inRearReedBelt && n > 0.24 && reedCandidates.length < MAX_REED_TUFTS) {
              reedCandidates.push({
                x: wx,
                y: y - 0.10,
                z: wz,
                s: 1.0 + hash2D(ix, iz + 11, 9161) * 1.15,
                r: hash2D(ix + 5, iz, 9173) * Math.PI * 2,
              });
            } else if (
              sdfD >= 2.2 &&
              sdfD <= 54.0 &&
              subLobe > 0.56 &&
              n > 0.62 &&
              sedgeCandidates.length < MAX_SEDGE
            ) {
              // Sparse low grass/sedge clumps on the upper cracked-mud/sand flat
              sedgeCandidates.push({
                x: wx,
                y: y - 0.08,
                z: wz,
                s: 0.55 + hash2D(ix + 13, iz, 9203) * 0.65,
                r: hash2D(ix, iz + 17, 9221) * Math.PI * 2,
              });
            }
            if (sdfD >= 2.0 && sdfD <= 18.0 && n > 0.94 && driftCandidates.length < MAX_DRIFT) {
              driftCandidates.push({
                x: wx,
                y,
                z: wz,
                len: 2.0 + hash2D(ix + 19, iz + 3, 9311) * 2.8,
                rad: 0.11 + hash2D(ix, iz + 23, 9323) * 0.13,
                r: hash2D(ix + 3, iz + 29, 9337) * Math.PI * 2,
              });
            }
          }
          continue;
        }

        if (bank === BANK_REEDS && bW >= 135 && reedCandidates.length < MAX_REED_TUFTS) {
          // Only ground reeds right in shallow water or damp bank edge (never floating!)
          if (wSurf !== null && (y < wSurf - 0.48 || y > wSurf + 0.85)) continue;
          if (n < 0.30) continue;
          reedCandidates.push({
            x: wx,
            y: y - 0.10,
            z: wz,
            s: 0.9 + hash2D(ix, iz + 11, 9161) * 0.95,
            r: hash2D(ix + 5, iz, 9173) * Math.PI * 2,
          });
        } else if (
          (bank === BANK_REEDS || bank === BANK_MUD || bank === BANK_SAND) &&
          bW >= 120 &&
          wSample === null &&
          sedgeCandidates.length < MAX_SEDGE
        ) {
          const sdfD = this.getWaterSignedDistance(wx, wz);
          if (sdfD < 0.6 || sdfD > 9.5) continue;
          const threshold = bank === BANK_SAND ? 0.72 : 0.46;
          if (n < threshold) continue;
          sedgeCandidates.push({
            x: wx,
            y: y - 0.08,
            z: wz,
            s: 0.65 + hash2D(ix + 13, iz, 9203) * 0.75,
            r: hash2D(ix, iz + 17, 9221) * Math.PI * 2,
          });
        } else if (
          (bank === BANK_SAND || bank === BANK_GRAVEL) &&
          wSample === null &&
          driftCandidates.length < MAX_DRIFT
        ) {
          const sdfD = this.getWaterSignedDistance(wx, wz);
          if (sdfD < 1.5 || sdfD > 8.0 || n < 0.91) continue;
          driftCandidates.push({
            x: wx,
            y,
            z: wz,
            len: 2.2 + hash2D(ix + 19, iz + 3, 9311) * 3.0,
            rad: 0.12 + hash2D(ix, iz + 23, 9323) * 0.14,
            r: hash2D(ix + 3, iz + 29, 9337) * Math.PI * 2,
          });
        }
        if (
          (bank === BANK_ROCK || bank === BANK_GRAVEL) &&
          bW >= 80 &&
          wSample === null &&
          shoreRockCandidates.length < MAX_SHORE_ROCKS
        ) {
          const rChance = hash2D(ix + 29, iz + 41, 9419);
          const minChance = bank === BANK_ROCK ? 0.56 : 0.74;
          if (rChance >= minChance) {
            const sdfD = this.getWaterSignedDistance(wx, wz);
            if (sdfD >= 0.4 && sdfD <= 42.0) {
              const sBase = bank === BANK_ROCK ? 0.95 + hash2D(ix, iz + 47, 9431) * 1.45 : 0.45 + hash2D(ix, iz + 47, 9431) * 0.75;
              const flat = 0.28 + hash2D(ix + 53, iz, 9437) * 0.34;
              shoreRockCandidates.push({
                x: wx,
                y: y - sBase * flat * 0.28, // seat firmly into sloped beach so nothing floats
                z: wz,
                sx: sBase * (0.9 + hash2D(ix + 11, iz + 59, 9461) * 0.8),
                sy: sBase * flat,
                sz: sBase * (0.8 + hash2D(ix + 61, iz + 7, 9473) * 0.75),
                ry: hash2D(ix + 67, iz + 13, 9491) * Math.PI * 2,
                rx: (hash2D(ix + 17, iz + 71, 9511) - 0.5) * 0.28,
                shade: 0.78 + hash2D(ix + 73, iz + 23, 9521) * 0.30,
              });
            }
          }
        }
      }
    }

    const dummy = new THREE.Object3D();

    const patchShorePlantWind = (
      mat: THREE.MeshLambertMaterial,
      swayAmp: number,
      keyTag: string,
    ): THREE.MeshLambertMaterial => {
      mat.customProgramCacheKey = () => `psx-shore-wind-v2-${keyTag}`;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uWeatherTime = this.shared.uWeatherTime;
        shader.uniforms.uWindDir = this.shared.uWindDir;
        shader.uniforms.uWindStrength = this.shared.uWindStrength;
        shader.uniforms.uWetness = this.shared.uWetness;
        shader.uniforms.uSwayAmp = { value: swayAmp };
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform float uWeatherTime;
            uniform vec2 uWindDir;
            uniform float uWindStrength;
            uniform float uSwayAmp;`,
          )
          .replace(
            '#include <project_vertex>',
            `vec4 wPos4 = vec4(transformed, 1.0);
            #ifdef USE_INSTANCING
              wPos4 = instanceMatrix * wPos4;
            #endif
            float _sWeight = pow(clamp(uv.y, 0.0, 1.0), 1.45);
            if (_sWeight > 0.001 && uSwayAmp > 0.0001) {
              vec2 _sXZ = wPos4.xz;
              float _sScaleY = 1.0;
              #ifdef USE_INSTANCING
                _sXZ = instanceMatrix[3].xz;
                _sScaleY = clamp(length(instanceMatrix[1].xyz), 0.48, 2.2);
              #endif
              float _sPhase = _sXZ.x * 0.14 + _sXZ.y * 0.19;
              float _sWind = min(uWindStrength, 0.90 + max(0.0, uWindStrength - 0.90) * 0.48);
              float _sWave = sin(_sXZ.x * 0.12 + _sXZ.y * 0.10 - uWeatherTime * (1.50 + _sWind * 0.65));
              float _sGust = sin(uWeatherTime * (1.75 + _sWind * 0.45) + _sPhase) * 0.46
                + sin(uWeatherTime * (3.40 + _sWind * 0.55) + _sPhase * 1.7) * 0.24
                + _sWave * 0.48;
              float _sLean = smoothstep(0.55, 2.6, uWindStrength) * 0.26;
              float _sSway = (_sGust * _sWind + _sLean) * _sWeight * _sScaleY * uSwayAmp;
              vec2 _sPerp = vec2(-uWindDir.y, uWindDir.x);
              float _sCross = sin(uWeatherTime * 2.5 + _sPhase * 2.1) * 0.18 * _sWeight * _sScaleY * uSwayAmp * _sWind;
              wPos4.x += uWindDir.x * _sSway + _sPerp.x * _sCross;
              wPos4.z += uWindDir.y * _sSway + _sPerp.y * _sCross;
              wPos4.y -= abs(_sSway) * 0.14;
            }
            vec4 mvPosition = modelViewMatrix * wPos4;
            gl_Position = projectionMatrix * mvPosition;`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform float uWetness;`,
          )
          .replace(
            '#include <alphatest_fragment>',
            `#include <alphatest_fragment>
            if (uWetness > 0.01) {
              diffuseColor.rgb *= mix(1.0, 0.79, clamp(uWetness, 0.0, 1.0));
            }`,
          );
      };
      return mat;
    };

    if (reedCandidates.length > 0) {
      const bladeGeo = new THREE.PlaneGeometry(1.1, 1.85, 1, 1);
      bladeGeo.translate(0, 0.88, 0);
      const bladeMat = patchShorePlantWind(
        this.foliageTex
          ? new THREE.MeshLambertMaterial({
              map: this.foliageTex.shoreReed,
              alphaTest: 0.45,
              side: THREE.DoubleSide,
            })
          : new THREE.MeshLambertMaterial({
              color: 0x7a8a44,
              side: THREE.DoubleSide,
            }),
        0.125,
        'reed',
      );
      this.reedMesh = new THREE.InstancedMesh(bladeGeo, bladeMat, reedCandidates.length * 2);
      this.reedMesh.castShadow = false;
      this.reedMesh.receiveShadow = true;
      let ptr = 0;
      for (const c of reedCandidates) {
        dummy.position.set(c.x, c.y, c.z);
        dummy.scale.set(c.s, c.s, c.s);
        dummy.rotation.set(0, c.r, 0);
        dummy.updateMatrix();
        this.reedMesh.setMatrixAt(ptr++, dummy.matrix);
        dummy.rotation.set(0, c.r + Math.PI * 0.5, 0);
        dummy.updateMatrix();
        this.reedMesh.setMatrixAt(ptr++, dummy.matrix);
      }
      this.reedMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.reedMesh);
    }

    if (sedgeCandidates.length > 0) {
      const sedgeGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
      sedgeGeo.translate(0, 0.48, 0);
      const sedgeMat = patchShorePlantWind(
        this.foliageTex
          ? new THREE.MeshLambertMaterial({
              map: this.foliageTex.sedge,
              alphaTest: 0.45,
              side: THREE.DoubleSide,
            })
          : new THREE.MeshLambertMaterial({
              color: 0x6b7c3e,
              side: THREE.DoubleSide,
            }),
        0.105,
        'sedge',
      );
      this.sedgeMesh = new THREE.InstancedMesh(sedgeGeo, sedgeMat, sedgeCandidates.length * 2);
      this.sedgeMesh.castShadow = false;
      this.sedgeMesh.receiveShadow = true;
      let ptr = 0;
      for (const c of sedgeCandidates) {
        dummy.position.set(c.x, c.y, c.z);
        dummy.scale.set(c.s, c.s, c.s);
        dummy.rotation.set(0, c.r, 0);
        dummy.updateMatrix();
        this.sedgeMesh.setMatrixAt(ptr++, dummy.matrix);
        dummy.rotation.set(0, c.r + Math.PI * 0.5, 0);
        dummy.updateMatrix();
        this.sedgeMesh.setMatrixAt(ptr++, dummy.matrix);
      }
      this.sedgeMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.sedgeMesh);
    }

    if (driftCandidates.length > 0) {
      const logGeo = new THREE.CylinderGeometry(0.75, 1.0, 1.0, 5, 1, false);
      const logMat = new THREE.MeshLambertMaterial({ color: 0x7a6c58 });
      this.driftwoodMesh = new THREE.InstancedMesh(logGeo, logMat, driftCandidates.length);
      this.driftwoodMesh.castShadow = true;
      this.driftwoodMesh.receiveShadow = true;
      for (let i = 0; i < driftCandidates.length; i++) {
        const c = driftCandidates[i];
        dummy.position.set(c.x, c.y + c.rad * 0.42, c.z);
        dummy.rotation.set(0, c.r, Math.PI * 0.5);
        dummy.scale.set(c.rad, c.len, c.rad);
        dummy.updateMatrix();
        this.driftwoodMesh.setMatrixAt(i, dummy.matrix);
      }
      this.driftwoodMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.driftwoodMesh);
    }

    if (shoreRockCandidates.length > 0) {
      // Crisp low-poly faceted PS1 limestone boulder / coastal slab geometry
      const rockGeo = new THREE.DodecahedronGeometry(0.95, 0);
      const rockMat = new THREE.MeshLambertMaterial({
        map: this.groundTex.rock,
        color: 0xd8d5cb,
        flatShading: true,
      });
      this.shoreRockMesh = new THREE.InstancedMesh(rockGeo, rockMat, shoreRockCandidates.length);
      this.shoreRockMesh.castShadow = true;
      this.shoreRockMesh.receiveShadow = true;
      const tint = new THREE.Color();
      for (let i = 0; i < shoreRockCandidates.length; i++) {
        const c = shoreRockCandidates[i];
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(c.rx, c.ry, c.rx * 0.6);
        dummy.scale.set(c.sx, c.sy, c.sz);
        dummy.updateMatrix();
        this.shoreRockMesh.setMatrixAt(i, dummy.matrix);
        tint.setRGB(c.shade, c.shade * 0.99, c.shade * 0.95);
        this.shoreRockMesh.setColorAt(i, tint);
      }
      this.shoreRockMesh.instanceMatrix.needsUpdate = true;
      if (this.shoreRockMesh.instanceColor) this.shoreRockMesh.instanceColor.needsUpdate = true;
      this.reedGroup.add(this.shoreRockMesh);
    }
  }

  /**
   * Phase 1 static Tropical Palm Paradise beach props (strictly sea-only, zero wind sway, grounded firmly):
   *  - Wet sand (0-3 m): shells, coral bits, seaweed wrack line
   *  - Dry beach (3-20 m): driftwood, fallen coconuts, black lava rocks on volcanic coasts
   *  - Back of beach (10-50 m): sparse fallen coconuts & lava rocks (open sightlines to the sea)
   */
  private buildTropicalBeachProps(data: GeneratedMapData): void {
    if (this.tropicalParadiseWeight <= 0.25 || !this.seaField?.hasOcean) return;

    const tpSeed =
      ((Math.round(data.params.lat * 1000) * 73856093) ^ (Math.round(data.params.lon * 1000) * 19349663)) >>> 0;
    const seaLvl =
      data.preview.detectedOceanLevelM ??
      (data.params.seaLevelEnabled ? data.minElev + data.params.seaLevelOffsetM : data.minElev);

    const shells: Array<{ x: number; y: number; z: number; s: number; ry: number; shade: number }> = [];
    const corals: Array<{ x: number; y: number; z: number; s: number; ry: number; rx: number }> = [];
    const seaweeds: Array<{ x: number; y: number; z: number; sx: number; sz: number; ry: number }> = [];
    const coconuts: Array<{ x: number; y: number; z: number; s: number; rx: number; ry: number }> = [];
    const driftwood: Array<{ x: number; y: number; z: number; len: number; rad: number; ry: number }> = [];
    const lavaRocks: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rx: number; ry: number; shade: number }> = [];

    const MAX_SHELLS = 720;
    const MAX_CORALS = 480;
    const MAX_SEAWEED = 320;
    const MAX_COCONUTS = 320;
    const MAX_DRIFT = 140;
    const MAX_LAVA_ROCKS = 520;

    const step = Math.max(2, Math.floor(data.gridSize / 210));
    const half = data.halfM;
    for (let iz = 2; iz < data.gridSize - 2; iz += step) {
      const wzBase = -half + (iz / (data.gridSize - 1)) * data.sizeM;
      for (let ix = 2; ix < data.gridSize - 2; ix += step) {
        const jx = (hash2D(ix, iz, tpSeed + 31) - 0.5) * 4.2;
        const jz = (hash2D(ix + 11, iz + 5, tpSeed + 57) - 0.5) * 4.2;
        const wx = -half + (ix / (data.gridSize - 1)) * data.sizeM + jx;
        const wz = wzBase + jz;

        const sea = sampleSeaOnlyField(this.seaField, data.sizeM, half, wx, wz);
        if (!Number.isFinite(sea.distM) || sea.distM > 52) continue;

        const wSample = this.getWaterAt(wx, wz);
        const y = this.sampler.heightAt(wx, wz) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx, wz);
        if (wSample !== null && wSample.depth > 0.02) continue;
        if (y - seaLvl > 22) continue;

        const eps = 2.0;
        const hW = this.sampler.heightAt(wx - eps, wz) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx - eps, wz);
        const hE = this.sampler.heightAt(wx + eps, wz) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx + eps, wz);
        const hN = this.sampler.heightAt(wx, wz - eps) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx, wz - eps);
        const hS = this.sampler.heightAt(wx, wz + eps) ?? sampleHeightfieldWorld(data.heights, data.gridSize, data.sizeM, wx, wz + eps);
        const slopeDeg = (Math.atan(Math.hypot((hE - hW) / (2 * eps), (hS - hN) / (2 * eps))) * 180) / Math.PI;

        const noiseM = computeTropicalSeaEdgeNoiseM(wx, wz, tpSeed);
        const zone = classifyTropicalZone({
          seaDistM: sea.distM,
          elevAboveSeaM: y - seaLvl,
          depthM: 0,
          noiseM,
        });
        const volc = computeTropicalVolcanicSandFactor(data.params.lat, data.params.lon, wx, wz, slopeDeg, tpSeed);
        const roll = hash2D(ix + 19, iz + 23, tpSeed + 89);
        const sub = hash2D(ix + 7, iz + 37, tpSeed + 113);
        const kind = pickTropicalBeachPropKind({
          zone,
          volcanic01: volc,
          roll01: roll,
          subRoll01: sub,
          slopeDeg,
          inWater: false,
          seaDistM: sea.distM,
        });
        if (!kind) continue;

        const ry = hash2D(ix + 41, iz + 17, tpSeed + 139) * Math.PI * 2;
        if (kind === 'shell' && shells.length < MAX_SHELLS) {
          shells.push({ x: wx, y: y + 0.025, z: wz, s: 0.14 + sub * 0.14, ry, shade: 0.86 + sub * 0.14 });
        } else if (kind === 'coralBit' && corals.length < MAX_CORALS) {
          corals.push({ x: wx, y: y + 0.03, z: wz, s: 0.16 + sub * 0.22, ry, rx: (sub - 0.5) * 0.5 });
        } else if (kind === 'seaweed' && seaweeds.length < MAX_SEAWEED) {
          // Align seaweed wrack ribbon tangent to shoreline
          const tangentYaw = Math.atan2(sea.dirX, sea.dirZ) + Math.PI * 0.5 + (sub - 0.5) * 0.5;
          seaweeds.push({ x: wx, y: y + 0.018, z: wz, sx: 0.9 + sub * 1.1, sz: 0.18 + sub * 0.18, ry: tangentYaw });
        } else if (kind === 'fallenCoconut' && coconuts.length < MAX_COCONUTS) {
          const count = sub > 0.65 ? 2 : 1;
          for (let c = 0; c < count && coconuts.length < MAX_COCONUTS; c++) {
            const ox = c === 0 ? 0 : (hash2D(ix + 59, iz + 61, tpSeed + c) - 0.5) * 0.55;
            const oz = c === 0 ? 0 : (hash2D(ix + 67, iz + 71, tpSeed + c) - 0.5) * 0.55;
            const cy = this.sampler.heightAt(wx + ox, wz + oz) ?? y;
            coconuts.push({ x: wx + ox, y: cy + 0.11, z: wz + oz, s: 0.16 + sub * 0.06, rx: (sub - 0.5) * 1.2, ry: ry + c * 1.4 });
          }
        } else if (kind === 'driftwood' && driftwood.length < MAX_DRIFT) {
          const len = 1.9 + sub * 2.8;
          const rad = 0.09 + hash2D(ix + 53, iz + 11, tpSeed + 199) * 0.11;
          const tangentYaw = Math.atan2(sea.dirX, sea.dirZ) + Math.PI * 0.5 + (sub - 0.5) * 0.8;
          driftwood.push({ x: wx, y: y + rad * 0.38, z: wz, len, rad, ry: tangentYaw });
        } else if (kind === 'lavaRock' && lavaRocks.length < MAX_LAVA_ROCKS) {
          const base = 0.45 + sub * 1.25;
          const flat = 0.34 + hash2D(ix + 73, iz + 29, tpSeed + 227) * 0.38;
          lavaRocks.push({
            x: wx,
            y: y - base * flat * 0.25,
            z: wz,
            sx: base * (0.85 + sub * 0.75),
            sy: base * flat,
            sz: base * (0.8 + hash2D(ix + 31, iz + 79, tpSeed + 233) * 0.65),
            rx: (sub - 0.5) * 0.25,
            ry,
            shade: 0.65 + sub * 0.35,
          });
        }
      }
    }

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    this.tpBeachTex?.dispose();
    this.tpBeachTex = createBeachPropTextures();

    if (shells.length > 0) {
      const geo = new THREE.ConeGeometry(0.9, 0.55, 5);
      geo.rotateX(Math.PI * 0.42);
      const mat = new THREE.MeshLambertMaterial({ map: this.tpBeachTex.shell, flatShading: true });
      this.tpShellMesh = new THREE.InstancedMesh(geo, mat, shells.length);
      this.tpShellMesh.receiveShadow = true;
      for (let i = 0; i < shells.length; i++) {
        const c = shells[i];
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(0, c.ry, 0);
        dummy.scale.set(c.s, c.s * 0.55, c.s * 1.15);
        dummy.updateMatrix();
        this.tpShellMesh.setMatrixAt(i, dummy.matrix);
        tint.setRGB(c.shade, c.shade * 0.94, c.shade * 0.88);
        this.tpShellMesh.setColorAt(i, tint);
      }
      this.tpShellMesh.instanceMatrix.needsUpdate = true;
      if (this.tpShellMesh.instanceColor) this.tpShellMesh.instanceColor.needsUpdate = true;
      this.reedGroup.add(this.tpShellMesh);
    }

    if (corals.length > 0) {
      const geo = new THREE.DodecahedronGeometry(0.85, 0);
      const mat = new THREE.MeshLambertMaterial({ map: this.tpBeachTex.coral, flatShading: true });
      this.tpCoralMesh = new THREE.InstancedMesh(geo, mat, corals.length);
      this.tpCoralMesh.receiveShadow = true;
      for (let i = 0; i < corals.length; i++) {
        const c = corals[i];
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(c.rx, c.ry, 0);
        dummy.scale.set(c.s * 1.2, c.s * 0.48, c.s * 0.9);
        dummy.updateMatrix();
        this.tpCoralMesh.setMatrixAt(i, dummy.matrix);
      }
      this.tpCoralMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.tpCoralMesh);
    }

    if (seaweeds.length > 0) {
      const geo = new THREE.PlaneGeometry(1.0, 1.0);
      geo.rotateX(-Math.PI * 0.5);
      const mat = new THREE.MeshLambertMaterial({
        map: this.tpBeachTex.seaweed,
        alphaTest: 0.45,
        side: THREE.DoubleSide,
      });
      this.tpSeaweedMesh = new THREE.InstancedMesh(geo, mat, seaweeds.length);
      this.tpSeaweedMesh.receiveShadow = true;
      for (let i = 0; i < seaweeds.length; i++) {
        const c = seaweeds[i];
        dummy.position.set(c.x, c.y + 0.025, c.z);
        dummy.rotation.set(0, c.ry, 0);
        dummy.scale.set(c.sx, 1, c.sz);
        dummy.updateMatrix();
        this.tpSeaweedMesh.setMatrixAt(i, dummy.matrix);
      }
      this.tpSeaweedMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.tpSeaweedMesh);
    }

    if (coconuts.length > 0) {
      const geo = new THREE.DodecahedronGeometry(1.0, 0);
      const mat = new THREE.MeshLambertMaterial({ map: this.tpBeachTex.coconut, flatShading: true });
      this.tpCoconutMesh = new THREE.InstancedMesh(geo, mat, coconuts.length);
      this.tpCoconutMesh.castShadow = true;
      this.tpCoconutMesh.receiveShadow = true;
      for (let i = 0; i < coconuts.length; i++) {
        const c = coconuts[i];
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(c.rx, c.ry, 0);
        dummy.scale.set(c.s, c.s * 0.85, c.s * 1.18);
        dummy.updateMatrix();
        this.tpCoconutMesh.setMatrixAt(i, dummy.matrix);
      }
      this.tpCoconutMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.tpCoconutMesh);
    }

    if (driftwood.length > 0) {
      const geo = new THREE.CylinderGeometry(0.72, 1.0, 1.0, 5, 1, false);
      const mat = new THREE.MeshLambertMaterial({ map: this.tpBeachTex.driftwood, flatShading: true });
      this.tpDriftwoodMesh = new THREE.InstancedMesh(geo, mat, driftwood.length);
      this.tpDriftwoodMesh.castShadow = true;
      this.tpDriftwoodMesh.receiveShadow = true;
      for (let i = 0; i < driftwood.length; i++) {
        const c = driftwood[i];
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(0, c.ry, Math.PI * 0.5);
        dummy.scale.set(c.rad, c.len, c.rad);
        dummy.updateMatrix();
        this.tpDriftwoodMesh.setMatrixAt(i, dummy.matrix);
      }
      this.tpDriftwoodMesh.instanceMatrix.needsUpdate = true;
      this.reedGroup.add(this.tpDriftwoodMesh);
    }

    if (lavaRocks.length > 0) {
      const geo = new THREE.DodecahedronGeometry(0.95, 0);
      const mat = new THREE.MeshLambertMaterial({
        map: this.groundTex.rock,
        color: 0x38383d,
        flatShading: true,
      });
      this.tpLavaRockMesh = new THREE.InstancedMesh(geo, mat, lavaRocks.length);
      this.tpLavaRockMesh.castShadow = true;
      this.tpLavaRockMesh.receiveShadow = true;
      for (let i = 0; i < lavaRocks.length; i++) {
        const c = lavaRocks[i];
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(c.rx, c.ry, c.rx * 0.6);
        dummy.scale.set(c.sx, c.sy, c.sz);
        dummy.updateMatrix();
        this.tpLavaRockMesh.setMatrixAt(i, dummy.matrix);
        tint.setRGB(c.shade, c.shade, c.shade * 1.04);
        this.tpLavaRockMesh.setColorAt(i, tint);
      }
      this.tpLavaRockMesh.instanceMatrix.needsUpdate = true;
      if (this.tpLavaRockMesh.instanceColor) this.tpLavaRockMesh.instanceColor.needsUpdate = true;
      this.reedGroup.add(this.tpLavaRockMesh);
    }
  }

  /** Returns sea-only distance (m) and ocean-facing unit vector at (wx, wz) for Phase 2 leaning palms. */
  getSeaSignedDistanceAndDir(wx: number, wz: number): { distM: number; dirX: number; dirZ: number } {
    if (!this.map || !this.seaField) return { distM: Infinity, dirX: 0, dirZ: 0 };
    return sampleSeaOnlyField(this.seaField, this.map.sizeM, this.map.halfM, wx, wz);
  }

  /** Active Tropical Palm Paradise biome weight [0..1] for the currently loaded map. */
  getTropicalParadiseWeight(): number {
    return this.tropicalParadiseWeight;
  }

  /** Effective sea level elevation (m) for the currently loaded map. */
  getSeaLevelM(): number {
    const data = this.map;
    if (!data) return 0;
    return (
      data.preview.detectedOceanLevelM ??
      (data.params.seaLevelEnabled ? data.minElev + data.params.seaLevelOffsetM : data.minElev)
    );
  }

  private buildBorderWalls(data: GeneratedMapData): void {
    const skirtMat = new THREE.MeshLambertMaterial({
      color: 0x3b3d33,
      side: THREE.DoubleSide,
      fog: true,
    });
    const h = 140;
    const half = data.halfM;
    const addSide = (w: number, x: number, z: number, ry: number) => {
      const g = new THREE.PlaneGeometry(w, h);
      const m = new THREE.Mesh(g, skirtMat);
      m.position.set(x, data.minElev - h * 0.5 - 0.5, z);
      m.rotation.y = ry;
      this.borderGroup.add(m);
    };
    addSide(data.sizeM, 0, -half, 0);
    addSide(data.sizeM, 0, half, Math.PI);
    addSide(data.sizeM, -half, 0, Math.PI * 0.5);
    addSide(data.sizeM, half, 0, -Math.PI * 0.5);
  }

  private buildForestFieldFromBiomeMask(data: GeneratedMapData, treeLineM: number): ForestField {
    return buildForestFieldFromBiomeMaskPure({
      lat: data.params.lat,
      lon: data.params.lon,
      sizeM: data.sizeM,
      halfM: data.halfM,
      gridSize: data.gridSize,
      spacingM: data.spacingM,
      heights: data.heights,
      activeWaterSurface: data.activeWaterSurface,
      waterSdfSize: data.waterSdfSize,
      waterSdf: data.waterSdf,
      waterTileMeta: data.waterTileMeta,
      waterTiles: data.waterTiles,
      waterTileMap: this.waterTileMap,
      biomeMask: data.biomeMask,
      bankMask: data.bankMask,
      bankWeight: data.bankWeight,
      treeLineM,
      ecology: data.ecology,
    });
  }

  /**
   * Returns a guaranteed dry, gentle, non-dense spawn point for the loaded generated map.
   */
  getSafeSpawnPoint(): SafeSpawnPoint {
    const d = this.map;
    if (!d) {
      return { x: 0, z: 0, y: this.sampler.heightAt(0, 0) ?? 0, inClearing: false };
    }
    const field = this.forestField;
    return findSafeSpawn({
      halfM: d.halfM,
      originX: 0,
      originZ: 0,
      stepM: 18,
      minWaterDistM: 10,
      maxForestDensity: 0.28,
      maxSlopeDeg: 24,
      getHeight: (x, z) =>
        this.sampler.heightAt(x, z) ?? sampleHeightfieldWorld(d.heights, d.gridSize, d.sizeM, x, z),
      isInWater: (x, z) => this.getWaterAt(x, z) !== null,
      getWaterDistM: (x, z) => this.getWaterSignedDistance(x, z),
      getForestDensity: (x, z) => {
        if (!field) return 0;
        const u = clamp((x + d.halfM) / d.sizeM, 0, 1);
        const v = clamp((z + d.halfM) / d.sizeM, 0, 1);
        return sampleForestFieldUV(field, u, v).density;
      },
    });
  }

  update(playerX: number, playerZ: number, dt: number): void {
    if (!this.map) return;
    if (this.waterMat?.map) {
      const windMul = 1.0 + Math.max(0, this.waterWindSpeed.value - 0.8) * 0.42;
      this.waterMat.map.offset.y = (this.waterMat.map.offset.y - dt * 0.12 * windMul) % 1;
    }

    // Recompute target LODs whenever player moves > 20 m (or immediately at spawn)
    if (Math.hypot(playerX - this.lastLodX, playerZ - this.lastLodZ) >= 20) {
      this.lastLodX = playerX;
      this.lastLodZ = playerZ;
      for (const c of this.chunks) {
        const dist = Math.hypot(c.minX + c.sizeM * 0.5 - playerX, c.minZ + c.sizeM * 0.5 - playerZ);
        c.targetLod = dist < 950 ? 0 : dist < 2100 ? 1 : 2;
      }
    }

    // Upgrade ONE mismatched chunk per frame (nearest to player first) until ALL match target LOD
    let best: ChunkEntry | null = null;
    let bestDistSq = Infinity;
    for (const c of this.chunks) {
      if (c.lod === c.targetLod) continue;
      const dx = c.minX + c.sizeM * 0.5 - playerX;
      const dz = c.minZ + c.sizeM * 0.5 - playerZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = c;
      }
    }
    if (!best) return;

    const seg = LOD_SEGS[best.targetLod];
    const built = this.buildChunkMesh(this.map, best.minX, best.minZ, best.sizeM, seg);
    best.mesh.geometry.dispose();
    best.mesh.geometry = built.geo;
    best.lod = best.targetLod;
    best.triangles = built.triangles;
    this.recountTris();
  }

  /** Runs automated water validation against exact final 4 m heights & active water tiles. */
  validateCurrentWater(): WaterValidationResult {
    const empty: WaterValidationResult = {
      violations: [],
      counts: {
        total: 0,
        floatingEdge: 0,
        shallowBed: 0,
        uphill: 0,
        invalidValue: 0,
        levelDiscontinuity: 0,
        seamMismatch: 0,
      },
    };
    if (!this.map) {
      this.lastValidation = empty;
      return empty;
    }
    const d = this.map;
    const terrainAt = (wx: number, wz: number) =>
      this.sampler.heightAt(wx, wz) ?? sampleHeightfieldWorld(d.heights, d.gridSize, d.sizeM, wx, wz);
    const fallback =
      d.waterSdf && d.waterSdfLevel && d.waterSdfSize >= 8
        ? { sdf: d.waterSdf, level: d.waterSdfLevel, size: d.waterSdfSize, sizeM: d.sizeM }
        : undefined;
    const res = validateWater(d.rivers, terrainAt, d.waterTiles, fallback, {
      isoBiasM: d.waterTiles && d.waterTiles.length > 0 ? WATER_EDGE_TUCK_M : Math.max(0.8, (d.sizeM / Math.max(1, d.waterSdfSize)) * 0.2),
    });
    this.lastValidation = res;
    return res;
  }

  private refreshViolationMarkers(): WaterValidationResult {
    if (this.violationMesh) {
      this.group.remove(this.violationMesh);
      this.violationMesh.geometry.dispose();
      (this.violationMesh.material as THREE.Material).dispose();
      this.violationMesh = null;
    }
    const res = this.validateCurrentWater();
    if (!this.violationsVisible || res.violations.length === 0) return res;

    const markerGeo = new THREE.OctahedronGeometry(1.1, 0);
    markerGeo.scale(0.8, 2.2, 0.8);
    const markerMat = new THREE.MeshBasicMaterial({
      color: 0xff1e1e,
      depthTest: false,
      transparent: true,
      opacity: 0.92,
    });
    const inst = new THREE.InstancedMesh(markerGeo, markerMat, res.violations.length);
    inst.renderOrder = 99;
    inst.name = 'water-violation-markers';
    const dummy = new THREE.Object3D();
    for (let i = 0; i < res.violations.length; i++) {
      const v = res.violations[i];
      dummy.position.set(v.x, v.y + 1.5, v.z);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.violationMesh = inst;
    this.group.add(inst);
    return res;
  }

  setViolationMarkersVisible(visible: boolean): WaterValidationResult {
    this.violationsVisible = visible;
    return this.refreshViolationMarkers();
  }

  getLastValidation(): WaterValidationResult | null {
    return this.lastValidation;
  }

  clampToWorldBorder(pos: { x: number; z: number }): void {
    if (!this.map) return;
    const pad = 0.8;
    pos.x = clamp(pos.x, -this.map.halfM + pad, this.map.halfM - pad);
    pos.z = clamp(pos.z, -this.map.halfM + pad, this.map.halfM - pad);
  }

  /** Returns signed distance in metres to nearest water (<0 inside, >0 on land). */
  getWaterSignedDistance(wx: number, wz: number): number {
    if (!this.map) return Infinity;
    const d = this.map;
    // Strictly use 4 m water tiles whenever available (never fall back to coarse 320 grid)
    if (d.waterTileMeta) {
      const sd = sampleWaterTilesWithMargin(d.waterTileMeta, this.waterTileMap, wx, wz, 18);
      const gx = clamp(Math.round(((wx + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
      const gz = clamp(Math.round(((wz + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
      if (d.bankWeight[gz * d.gridSize + gx] > 105) return Math.min(sd, -1);
      return sd;
    }
    if (d.waterSdf && d.waterSdfSize >= 8) {
      const sd = sampleWaterSdfWorld(d.waterSdf, d.waterSdfSize, d.sizeM, wx, wz);
      const gx = clamp(Math.round(((wx + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
      const gz = clamp(Math.round(((wz + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
      if (d.bankWeight[gz * d.gridSize + gx] > 105) return Math.min(sd, -1);
      return sd;
    }
    const gx = clamp(Math.round(((wx + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
    const gz = clamp(Math.round(((wz + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
    const idx = gz * d.gridSize + gx;
    return !Number.isNaN(d.activeWaterSurface[idx]) || d.bankWeight[idx] > 105 ? -10 : Infinity;
  }

  private buildRiverFlowIndex(data: GeneratedMapData): void {
    this.riverFlowGrid.clear();
    this.flowGridPerSide = Math.max(1, Math.ceil(data.sizeM / FLOW_CELL_M));
    const perSide = this.flowGridPerSide;
    const half = data.halfM;
    for (let ri = 0; ri < data.rivers.length; ri++) {
      const pts = data.rivers[ri].points;
      for (let si = 0; si < pts.length - 1; si++) {
        const a = pts[si];
        const b = pts[si + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const lenSq = dx * dx + dz * dz;
        if (lenSq < 1e-4) continue;
        const len = Math.sqrt(lenSq);
        const halfW0 = Math.max(4, a.widthM * 0.5);
        const halfW1 = Math.max(4, b.widthM * 0.5);
        const r = Math.max(halfW0, halfW1) + 6;
        const seg: RiverFlowSeg = {
          ax: a.x,
          az: a.z,
          dx,
          dz,
          lenSq,
          dirX: dx / len,
          dirZ: dz / len,
          halfW0,
          halfW1,
          speed0: a.speed,
          speed1: b.speed,
        };
        const cx0 = clamp(Math.floor((Math.min(a.x, b.x) - r + half) / FLOW_CELL_M), 0, perSide - 1);
        const cx1 = clamp(Math.floor((Math.max(a.x, b.x) + r + half) / FLOW_CELL_M), 0, perSide - 1);
        const cz0 = clamp(Math.floor((Math.min(a.z, b.z) - r + half) / FLOW_CELL_M), 0, perSide - 1);
        const cz1 = clamp(Math.floor((Math.max(a.z, b.z) + r + half) / FLOW_CELL_M), 0, perSide - 1);
        for (let cz = cz0; cz <= cz1; cz++) {
          for (let cx = cx0; cx <= cx1; cx++) {
            const k = cz * perSide + cx;
            let list = this.riverFlowGrid.get(k);
            if (!list) {
              list = [];
              this.riverFlowGrid.set(k, list);
            }
            list.push(seg);
          }
        }
      }
    }
  }

  private sampleRiverFlowAt(wx: number, wz: number): { x: number; z: number } {
    const d = this.map;
    if (!d || this.riverFlowGrid.size === 0) return { x: 0, z: 0 };
    const cx = Math.floor((wx + d.halfM) / FLOW_CELL_M);
    const cz = Math.floor((wz + d.halfM) / FLOW_CELL_M);
    if (cx < 0 || cz < 0 || cx >= this.flowGridPerSide || cz >= this.flowGridPerSide) return { x: 0, z: 0 };
    const segs = this.riverFlowGrid.get(cz * this.flowGridPerSide + cx);
    if (!segs) return { x: 0, z: 0 };
    let bestSd = Infinity;
    let fx = 0;
    let fz = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const t = clamp(((wx - s.ax) * s.dx + (wz - s.az) * s.dz) / s.lenSq, 0, 1);
      const px = s.ax + s.dx * t;
      const pz = s.az + s.dz * t;
      const dist = Math.hypot(wx - px, wz - pz);
      const hw = s.halfW0 + (s.halfW1 - s.halfW0) * t;
      const sd = dist - hw;
      if (sd <= 4 && sd < bestSd) {
        bestSd = sd;
        const spd = clamp(s.speed0 + (s.speed1 - s.speed0) * t, 0.2, 2.2);
        fx = s.dirX * spd;
        fz = s.dirZ * spd;
      }
    }
    return { x: fx, z: fz };
  }

  /**
   * Read-only water query taking surfaceY from the exact same water level arrays
   * that build the visible water meshes (sparse 4 m water tiles first).
   * Returns null whenever dry or depth <= 0 (never treats banks as water).
   */
  getWaterAt(wx: number, wz: number): WaterSample | null {
    const d = this.map;
    if (!d) return null;
    if (wx < -d.halfM || wx > d.halfM || wz < -d.halfM || wz > d.halfM) return null;

    let surfaceY: number | null = null;

    // 1. Primary: sparse 4 m water tiles (exact match to rendered mesh)
    if (d.waterTileMeta && this.waterTileMap.size > 0) {
      const meta = d.waterTileMeta;
      const tileSizeM = meta.tileCells * meta.cellSizeM;
      const tx = Math.floor((wx + meta.halfM) / tileSizeM);
      const tz = Math.floor((wz + meta.halfM) / tileSizeM);
      if (tx >= 0 && tz >= 0 && tx < meta.tilesPerSide && tz < meta.tilesPerSide) {
        const tile = this.waterTileMap.get(tz * meta.tilesPerSide + tx);
        if (tile) {
          const fx = clamp(((wx - tile.minX) / tile.sizeM) * (tile.gridSize - 1), 0, tile.gridSize - 1.0001);
          const fz = clamp(((wz - tile.minZ) / tile.sizeM) * (tile.gridSize - 1), 0, tile.gridSize - 1.0001);
          const x0 = Math.floor(fx);
          const z0 = Math.floor(fz);
          const u = fx - x0;
          const v = fz - z0;
          const r0 = z0 * tile.gridSize;
          const r1 = r0 + tile.gridSize;
          const sd =
            (tile.sdf[r0 + x0] * (1 - u) + tile.sdf[r0 + x0 + 1] * u) * (1 - v) +
            (tile.sdf[r1 + x0] * (1 - u) + tile.sdf[r1 + x0 + 1] * u) * v;
          if (sd <= WATER_EDGE_TUCK_M) {
            const l00 = tile.level[r0 + x0];
            const l10 = tile.level[r0 + x0 + 1];
            const l01 = tile.level[r1 + x0];
            const l11 = tile.level[r1 + x0 + 1];
            let wSum = 0;
            let ySum = 0;
            const w00 = (1 - u) * (1 - v);
            const w10 = u * (1 - v);
            const w01 = (1 - u) * v;
            const w11 = u * v;
            if (!Number.isNaN(l00)) { wSum += w00; ySum += l00 * w00; }
            if (!Number.isNaN(l10)) { wSum += w10; ySum += l10 * w10; }
            if (!Number.isNaN(l01)) { wSum += w01; ySum += l01 * w01; }
            if (!Number.isNaN(l11)) { wSum += w11; ySum += l11 * w11; }
            if (wSum > 0) surfaceY = ySum / wSum;
          }
        }
      }
    } else if (d.waterSdf && d.waterSdfLevel && d.waterSdfSize >= 8) {
      // 2. Fallback: unified dense SDF level grid
      const n = d.waterSdfSize;
      const iso = Math.max(0.8, (d.sizeM / n) * 0.2);
      const sd = sampleWaterSdfWorld(d.waterSdf, n, d.sizeM, wx, wz);
      if (sd <= iso) {
        const fx = clamp(((wx + d.halfM) / d.sizeM) * (n - 1), 0, n - 1.0001);
        const fz = clamp(((wz + d.halfM) / d.sizeM) * (n - 1), 0, n - 1.0001);
        const x0 = Math.floor(fx);
        const z0 = Math.floor(fz);
        const u = fx - x0;
        const v = fz - z0;
        const r0 = z0 * n;
        const r1 = r0 + n;
        let wSum = 0;
        let ySum = 0;
        const add = (val: number, w: number) => {
          if (!Number.isNaN(val)) { wSum += w; ySum += val * w; }
        };
        add(d.waterSdfLevel[r0 + x0], (1 - u) * (1 - v));
        add(d.waterSdfLevel[r0 + x0 + 1], u * (1 - v));
        add(d.waterSdfLevel[r1 + x0], (1 - u) * v);
        add(d.waterSdfLevel[r1 + x0 + 1], u * v);
        if (wSum > 0) surfaceY = ySum / wSum;
      }
    } else {
      // 3. Legacy saved maps
      const gx = clamp(Math.round(((wx + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
      const gz = clamp(Math.round(((wz + d.halfM) / d.sizeM) * (d.gridSize - 1)), 0, d.gridSize - 1);
      const lv = d.activeWaterSurface[gz * d.gridSize + gx];
      if (!Number.isNaN(lv)) surfaceY = lv;
      else if (d.params.seaLevelEnabled) surfaceY = d.minElev + d.params.seaLevelOffsetM;
    }

    if (surfaceY === null || Number.isNaN(surfaceY)) return null;

    const terrainY = this.sampler.heightAt(wx, wz) ?? sampleHeightfieldWorld(d.heights, d.gridSize, d.sizeM, wx, wz);
    const depth = surfaceY - terrainY;
    if (depth <= 0) return null;

    return {
      surfaceY,
      depth,
      flow: this.sampleRiverFlowAt(wx, wz),
    };
  }

  getWaterSamples(): ReadonlyArray<{ x: number; y: number; z: number }> {
    return this.waterSamples;
  }

  private recountTris(): void {
    let t = 0;
    for (const c of this.chunks) t += c.triangles;
    this.totalTris = t;
  }

  clear(): void {
    for (const c of this.chunks) {
      this.group.remove(c.mesh);
      c.mesh.geometry.dispose();
    }
    this.chunks.length = 0;
    this.sampler.unregister('hf:world');
    this.waterTileMap.clear();
    this.riverFlowGrid.clear();
    while (this.waterGroup.children.length > 0) {
      const obj = this.waterGroup.children.pop()!;
      if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
    }
    if (this.reedMesh) {
      this.reedGroup.remove(this.reedMesh);
      this.reedMesh.geometry.dispose();
      (this.reedMesh.material as THREE.Material).dispose();
      this.reedMesh = null;
    }
    if (this.sedgeMesh) {
      this.reedGroup.remove(this.sedgeMesh);
      this.sedgeMesh.geometry.dispose();
      (this.sedgeMesh.material as THREE.Material).dispose();
      this.sedgeMesh = null;
    }
    if (this.driftwoodMesh) {
      this.reedGroup.remove(this.driftwoodMesh);
      this.driftwoodMesh.geometry.dispose();
      (this.driftwoodMesh.material as THREE.Material).dispose();
      this.driftwoodMesh = null;
    }
    if (this.shoreRockMesh) {
      this.reedGroup.remove(this.shoreRockMesh);
      this.shoreRockMesh.geometry.dispose();
      (this.shoreRockMesh.material as THREE.Material).dispose();
      this.shoreRockMesh = null;
    }
    for (const key of [
      'tpShellMesh',
      'tpCoralMesh',
      'tpSeaweedMesh',
      'tpCoconutMesh',
      'tpLavaRockMesh',
      'tpDriftwoodMesh',
    ] as const) {
      const m = this[key];
      if (m) {
        this.reedGroup.remove(m);
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
        this[key] = null;
      }
    }
    if (this.tpRenderer) {
      this.reedGroup.remove(this.tpRenderer.group);
      this.tpRenderer.dispose();
      this.tpRenderer = null;
    }
    this.tpBeachTex?.dispose();
    this.tpBeachTex = null;
    this.seaField = null;
    this.tropicalParadiseWeight = 0;
    this.tropicalVolcanicFactor = 0;
    if (this.violationMesh) {
      this.group.remove(this.violationMesh);
      this.violationMesh.geometry.dispose();
      (this.violationMesh.material as THREE.Material).dispose();
      this.violationMesh = null;
    }
    this.lastValidation = null;
    while (this.borderGroup.children.length > 0) {
      const obj = this.borderGroup.children.pop()!;
      if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
      if ((obj as THREE.Mesh).material) ((obj as THREE.Mesh).material as THREE.Material).dispose();
    }
    this.seaMesh = null;
    this.terrainMat?.dispose();
    this.terrainMat = null;
    this.waterMat?.dispose();
    this.waterMat = null;
    this.biomeBankTex?.dispose();
    this.biomeBankTex = null;
    this.tintTex?.dispose();
    this.tintTex = null;
    this.ecoTex?.dispose();
    this.ecoTex = null;
    this.surfaceTex?.dispose();
    this.surfaceTex = null;
    this.warmGroundTex?.dispose();
    this.warmGroundTex = null;
    this.palmGroundTex?.dispose();
    this.palmGroundTex = null;
    this.litterTex?.dispose();
    this.litterTex = null;
    this.curvTex?.dispose();
    this.curvTex = null;
    this.waterDepthTex?.dispose();
    this.waterDepthTex = null;
    this.map = null;
    this.forestField = null;
    this.totalTris = 0;
  }

  dispose(): void {
    this.clear();
    this.mainGroundAtlas?.dispose();
    this.mainGroundAtlas = null;
    this.extraGroundAtlas?.dispose();
    this.extraGroundAtlas = null;
    this.group.parent?.remove(this.group);
  }
}
