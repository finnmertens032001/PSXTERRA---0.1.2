/**
 * Deterministic 3-tier baked forest renderer reading exclusively from BakedTreeData:
 * - Tier 1 (0..150 m): full crossed-plane billboard tree (2 intersecting planes at 90°) + collision capsules + blob casters
 * - Tier 2 (150..500 m): exact same tree as ONE cheap camera-facing billboard (2 tris/tree),
 *   sampled from a species-faithful PS1 atlas rendered from the near tree models with 3 variants
 * - Tier 3 (>500 m..view distance): 16 m x 16 m block impostor built only from occupied member trees,
 *   with uneven multi-crown ridgeline outlines, member-derived variation, and crown volume shading
 *
 * Transitions use mathematically complementary 4x4 Bayer screen-door dithering + distance hysteresis
 * with a short fade band so trees never pop, flicker, ghost, move, scale, or rise.
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import type { TorchTreeCollider } from './torchPlacement';
import {
  buildImpostorBlocksForCell,
  decodeBakedTree,
  indexBakedTreeCells,
  isBroadleafLikeSpecies,
  isConiferLikeSpecies,
  isMtnConiferSpecies,
  MIN_TREE_IMPOSTOR_DIST_M,
  resolveTreeTierWithHysteresis,
  speciesCrownBaseFrac,
  TREE_CELL_M,
  TREE_FADE_HALF_M,
  TREE_HYSTERESIS_M,
  TREE_PREFETCH_MARGIN_M,
  TREE_ROOT_SINK_M,
  TREE_TIER_BILLBOARD_END_M,
  TREE_TIER_NEAR_END_M,
  treeCellKey,
  type BakedTreeTier,
  type TreeImpostorBlock,
} from '../terrain/bakedTrees';
import type { HeightSampler } from '../terrain/heightSampler';
import type { BakedTreeCell, BakedTreeData } from '../terrain/mapTypes';
import {
  BILLBOARD_ATLAS_COLS,
  BILLBOARD_ATLAS_ROWS,
  BILLBOARD_CELL_H,
  BILLBOARD_CELL_W,
  IMPOSTOR_ATLAS_COLS,
  IMPOSTOR_ATLAS_ROWS,
  IMPOSTOR_CELL_H,
  IMPOSTOR_CELL_W,
  type FoliageTextureSet,
} from '../textures/foliage';
import type { BlobCaster } from './blobShadows';
import {
  SPECIES_ALDER,
  SPECIES_ALEPPO_PINE,
  SPECIES_ASPEN,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_CORK_OAK,
  SPECIES_CYPRESS,
  SPECIES_DEAD_TREE,
  SPECIES_DWARF_PINE,
  SPECIES_HOLM_OAK,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_OLD_OAK,
  SPECIES_PINE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_WILLOW,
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
  type ForestSpeciesCode,
} from './forestField';
import { MAX_ACTIVE_GLADES, type SunnyGladeSite } from './sunnyGlade';
import type { TrunkCollider } from './vegetation';
import type { WeatherState } from './weather';
import { evaluateSnowAt } from './snowZones';
import { buildCrossedTreeCardGeometry } from './treeGeometry';
import { computeOasisPalmLeanRad } from './oasisBiome';
import {
  pickSavannaSubSpeciesFromAcacia,
  savannaSubSpeciesHeightMult,
  savannaSubSpeciesWidthRatio,
} from './savannaBiome';

const BAYER_GLSL = `
float worldDitherThreshold(vec3 worldPos, float cellScale) {
  vec3 cell = floor(worldPos * cellScale + 0.5);
  return fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}
`;

const TREE_VARIATION_GLSL = `
vec3 applyTreeVariation(vec3 col, float hueShift, float brightMult) {
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  vec3 shifted = col + vec3(hueShift * 0.85, hueShift * 0.18, -hueShift * 0.72) * max(0.25, luma * 2.0);
  return max(vec3(0.0), shifted * brightMult);
}
`;

function speciesToBillboardRow(sp: ForestSpeciesCode): number {
  switch (sp) {
    case SPECIES_CONIFER:
      return 0;
    case SPECIES_BROADLEAF:
      return 1;
    case SPECIES_BIRCH:
      return 2;
    case SPECIES_DWARF_PINE:
      return 3;
    case SPECIES_PINE:
      return 4;
    case SPECIES_WILLOW:
      return 5;
    case SPECIES_AUTUMN_BROADLEAF:
      return 6;
    case SPECIES_DEAD_TREE:
      return 7;
    case SPECIES_MTN_SPRUCE_NARROW:
      return 8;
    case SPECIES_MTN_SPRUCE_FULL:
      return 9;
    case SPECIES_MTN_FIR:
      return 10;
    case SPECIES_MTN_PINE:
      return 11;
    case SPECIES_MTN_SAPLING:
      return 12;
    case SPECIES_MTN_DEAD_CONIFER:
      return 13;
    case SPECIES_BEECH:
      return 14;
    case SPECIES_ASPEN:
      return 15;
    case SPECIES_MAPLE:
      return 16;
    case SPECIES_LARCH:
      return 17;
    case SPECIES_ALDER:
      return 18;
    case SPECIES_OLD_OAK:
      return 19;
    case SPECIES_HOLM_OAK:
      return 20;
    case SPECIES_CORK_OAK:
      return 21;
    case SPECIES_ALEPPO_PINE:
      return 22;
    case SPECIES_UMBRELLA_PINE:
      return 23;
    case SPECIES_CYPRESS:
      return 24;
    case SPECIES_OLIVE_TREE:
      return 25;
    case SPECIES_ORANGE_TREE:
      return 26;
    case SPECIES_DATE_PALM:
      return 27;
    case SPECIES_FAN_PALM:
      return 28;
    case SPECIES_ACACIA:
      return 29;
    case SPECIES_BAOBAB:
      return 30;
    case SPECIES_CANOPY_TREE:
      return 31;
    case SPECIES_JUNGLE_PALM:
      return 32;
    case SPECIES_WESTERN_HEMLOCK:
      return 33;
    case SPECIES_DOUGLAS_FIR:
      return 34;
    case SPECIES_SITKA_SPRUCE:
      return 35;
    case SPECIES_WESTERN_REDCEDAR:
      return 36;
    case SPECIES_RED_ALDER:
      return 37;
    case SPECIES_SIBERIAN_SPRUCE:
      return 38;
    default:
      return 0;
  }
}

export interface BakedTreeCounts {
  fullTrees: number;
  billboards: number;
  impostorBlocks: number;
}

interface BakedUniforms {
  uWindTime: THREE.IUniform<number>;
  uWindDir: THREE.IUniform<THREE.Vector2>;
  uWindStrength: THREE.IUniform<number>;
  uCameraPos: THREE.IUniform<THREE.Vector3>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uNightFactor: THREE.IUniform<number>;
  uNearEnd: THREE.IUniform<number>;
  uBillboardEnd: THREE.IUniform<number>;
  uFadeHalf: THREE.IUniform<number>;
  uViewEnd: THREE.IUniform<number>;
  uGladeGolden: THREE.IUniform<number>;
  uGladeCount: THREE.IUniform<number>;
  uGladeCenters: THREE.IUniform<THREE.Vector4[]>;
  uSnowEnabled: THREE.IUniform<number>;
  uWetness: THREE.IUniform<number>;
}

interface MatrixBucket {
  mesh: THREE.InstancedMesh;
  capacity: number;
  used: number;
  hasInfo: boolean;
  hasBlockAttrs: boolean;
  hasSnowAttr: boolean;
}

interface BuiltBakedCell {
  key: string;
  cx: number;
  cz: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  /** Last assigned CPU tier for hysteresis stability. */
  lastTier: BakedTreeTier;
  // Tier 1: full crossed-card trees + trunks (+ matching ID-seeded tint info & snow frost)
  conifers: Float32Array;
  coniferInfo: Float32Array;
  coniferSnow: Float32Array;
  broads: Float32Array;
  broadInfo: Float32Array;
  broadSnow: Float32Array;
  birches: Float32Array;
  birchInfo: Float32Array;
  birchSnow: Float32Array;
  dwarves: Float32Array;
  dwarfInfo: Float32Array;
  dwarfSnow: Float32Array;
  pines: Float32Array;
  pineInfo: Float32Array;
  pineSnow: Float32Array;
  willows: Float32Array;
  willowInfo: Float32Array;
  willowSnow: Float32Array;
  autumns: Float32Array;
  autumnInfo: Float32Array;
  autumnSnow: Float32Array;
  deadTrees: Float32Array;
  deadInfo: Float32Array;
  deadSnow: Float32Array;
  mtnSpruceNarrow: Float32Array;
  mtnSpruceNarrowInfo: Float32Array;
  mtnSpruceNarrowSnow: Float32Array;
  mtnSpruceFull: Float32Array;
  mtnSpruceFullInfo: Float32Array;
  mtnSpruceFullSnow: Float32Array;
  mtnFir: Float32Array;
  mtnFirInfo: Float32Array;
  mtnFirSnow: Float32Array;
  mtnPine: Float32Array;
  mtnPineInfo: Float32Array;
  mtnPineSnow: Float32Array;
  mtnSapling: Float32Array;
  mtnSaplingInfo: Float32Array;
  mtnSaplingSnow: Float32Array;
  mtnDeadConifer: Float32Array;
  mtnDeadConiferInfo: Float32Array;
  mtnDeadConiferSnow: Float32Array;
  beeches: Float32Array;
  beechInfo: Float32Array;
  beechSnow: Float32Array;
  aspens: Float32Array;
  aspenInfo: Float32Array;
  aspenSnow: Float32Array;
  maples: Float32Array;
  mapleInfo: Float32Array;
  mapleSnow: Float32Array;
  larches: Float32Array;
  larchInfo: Float32Array;
  larchSnow: Float32Array;
  alders: Float32Array;
  alderInfo: Float32Array;
  alderSnow: Float32Array;
  oldOaks: Float32Array;
  oldOakInfo: Float32Array;
  oldOakSnow: Float32Array;
  holmOaks: Float32Array;
  holmOakInfo: Float32Array;
  holmOakSnow: Float32Array;
  corkOaks: Float32Array;
  corkOakInfo: Float32Array;
  corkOakSnow: Float32Array;
  aleppoPines: Float32Array;
  aleppoPineInfo: Float32Array;
  aleppoPineSnow: Float32Array;
  umbrellaPines: Float32Array;
  umbrellaPineInfo: Float32Array;
  umbrellaPineSnow: Float32Array;
  cypresses: Float32Array;
  cypressInfo: Float32Array;
  cypressSnow: Float32Array;
  oliveTrees: Float32Array;
  oliveTreeInfo: Float32Array;
  oliveTreeSnow: Float32Array;
  orangeTrees: Float32Array;
  orangeTreeInfo: Float32Array;
  orangeTreeSnow: Float32Array;
  datePalms: Float32Array;
  datePalmInfo: Float32Array;
  datePalmSnow: Float32Array;
  fanPalms: Float32Array;
  fanPalmInfo: Float32Array;
  fanPalmSnow: Float32Array;
  acacias: Float32Array;
  acaciaInfo: Float32Array;
  acaciaSnow: Float32Array;
  whistlingThorns: Float32Array;
  whistlingThornInfo: Float32Array;
  whistlingThornSnow: Float32Array;
  candelabraEuphorbias: Float32Array;
  candelabraEuphorbiaInfo: Float32Array;
  candelabraEuphorbiaSnow: Float32Array;
  sausageTrees: Float32Array;
  sausageTreeInfo: Float32Array;
  sausageTreeSnow: Float32Array;
  feverTrees: Float32Array;
  feverTreeInfo: Float32Array;
  feverTreeSnow: Float32Array;
  baobabs: Float32Array;
  baobabInfo: Float32Array;
  baobabSnow: Float32Array;
  canopyTrees: Float32Array;
  canopyTreeInfo: Float32Array;
  canopyTreeSnow: Float32Array;
  junglePalms: Float32Array;
  junglePalmInfo: Float32Array;
  junglePalmSnow: Float32Array;
  westernHemlocks: Float32Array;
  westernHemlockInfo: Float32Array;
  westernHemlockSnow: Float32Array;
  douglasFirs: Float32Array;
  douglasFirInfo: Float32Array;
  douglasFirSnow: Float32Array;
  sitkaSpruces: Float32Array;
  sitkaSpruceInfo: Float32Array;
  sitkaSpruceSnow: Float32Array;
  westernRedcedars: Float32Array;
  westernRedcedarInfo: Float32Array;
  westernRedcedarSnow: Float32Array;
  redAlders: Float32Array;
  redAlderInfo: Float32Array;
  redAlderSnow: Float32Array;
  siberianSpruces: Float32Array;
  siberianSpruceInfo: Float32Array;
  siberianSpruceSnow: Float32Array;
  // Tier 2: single-atlas billboards (all 39 species x 3 variants in 1 draw call)
  billboardMats: Float32Array;
  billboardInfo: Float32Array;
  billboardSnow: Float32Array;
  // Tier 3: 16 m uneven-ridgeline block impostors (1 draw call)
  impostorMats: Float32Array;
  impostorInfo: Float32Array;
  impostorCols: Float32Array;
  impostorShapes: Float32Array;
  impostorSnow: Float32Array;
  // Gameplay queries (active trees only)
  trunksColl: TrunkCollider[];
  torchTrees: TorchTreeCollider[];
  casters: BlobCaster[];
  treeCount: number;
  impostorCount: number;
  blocks: TreeImpostorBlock[];
}

// Tier 1 crossed-plane geometry is shared with VegetationSystem via ./treeGeometry.ts

/**
 * Single vertical quad (2 tris total) centered at x=0, base at y=0, top at y=1.
 * Vertex shader billboards horizontally around Y to face camera, preserving exact baked anchor, width, and height.
 */
function buildSingleBillboardGeo(): THREE.BufferGeometry {
  const hw = 0.5;
  const positions = new Float32Array([
    -hw, 0, 0, hw, 0, 0, -hw, 1, 0,
    hw, 0, 0, hw, 1, 0, -hw, 1, 0,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 0, 1,
    1, 0, 1, 1, 0, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function makeBakedTierMaterial(
  map: THREE.Texture,
  u: BakedUniforms,
  tier: 'full' | 'trunk' | 'billboard' | 'impostor',
  swayAmp: number,
  snowMap?: THREE.Texture,
  isDeciduous = false,
  swayMaxH = 4.2,
  trunkLockY = 0.0,
): THREE.MeshLambertMaterial {
  const isTrunk = tier === 'trunk';
  const isBillboard = tier === 'billboard' || tier === 'impostor';
  const isImpostor = tier === 'impostor';
  const mat = new THREE.MeshLambertMaterial({
    map,
    color: 0xffffff,
    alphaTest: isTrunk ? 0.0 : 0.45,
    side: isTrunk ? THREE.FrontSide : THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () =>
    `psx-baked-tree-v14-${tier}-${swayAmp.toFixed(2)}-${swayMaxH.toFixed(1)}-${trunkLockY.toFixed(2)}-${snowMap ? 'sn' : 'ns'}-${isDeciduous ? 'dec' : 'evg'}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = u.uWindTime;
    shader.uniforms.uWindDir = u.uWindDir;
    shader.uniforms.uWindStrength = u.uWindStrength;
    shader.uniforms.uCameraPos = u.uCameraPos;
    shader.uniforms.uSunDir = u.uSunDir;
    shader.uniforms.uNightFactor = u.uNightFactor;
    shader.uniforms.uNearEnd = u.uNearEnd;
    shader.uniforms.uBillboardEnd = u.uBillboardEnd;
    shader.uniforms.uFadeHalf = u.uFadeHalf;
    shader.uniforms.uViewEnd = u.uViewEnd;
    shader.uniforms.uGladeGolden = u.uGladeGolden;
    shader.uniforms.uGladeCount = u.uGladeCount;
    shader.uniforms.uGladeCenters = u.uGladeCenters;
    shader.uniforms.uSnowEnabled = u.uSnowEnabled;
    shader.uniforms.uWetness = u.uWetness;
    if (snowMap) shader.uniforms.uSnowMap = { value: snowMap };
    shader.uniforms.uSwayAmp = { value: swayAmp };

    const bbAtlasW = BILLBOARD_ATLAS_COLS * BILLBOARD_CELL_W;
    const bbAtlasH = BILLBOARD_ATLAS_ROWS * BILLBOARD_CELL_H;
    const impAtlasW = IMPOSTOR_ATLAS_COLS * IMPOSTOR_CELL_W;
    const impAtlasH = IMPOSTOR_ATLAS_ROWS * IMPOSTOR_CELL_H;

    const uvRemapVert =
      tier === 'billboard'
        ? `
          float colIdx = aTreeInfo.x;
          float rowIdx = aTreeInfo.y;
          float u0 = colIdx / ${BILLBOARD_ATLAS_COLS.toFixed(1)} + ${(1.5 / bbAtlasW).toFixed(6)};
          float u1 = (colIdx + 1.0) / ${BILLBOARD_ATLAS_COLS.toFixed(1)} - ${(1.5 / bbAtlasW).toFixed(6)};
          float v1 = 1.0 - rowIdx / ${BILLBOARD_ATLAS_ROWS.toFixed(1)} - ${(1.5 / bbAtlasH).toFixed(6)};
          float v0 = 1.0 - (rowIdx + 1.0) / ${BILLBOARD_ATLAS_ROWS.toFixed(1)} + ${(1.5 / bbAtlasH).toFixed(6)};
          #ifdef USE_MAP
            vMapUv = vec2(mix(u0, u1, clamp(uv.x, 0.0, 1.0)), mix(v0, v1, clamp(uv.y, 0.0, 1.0)));
          #endif
        `
        : isImpostor
          ? `
          float colIdx = aTreeInfo.x;
          float rowIdx = aTreeInfo.y;
          float u0 = colIdx / ${IMPOSTOR_ATLAS_COLS.toFixed(1)} + ${(1.5 / impAtlasW).toFixed(6)};
          float u1 = (colIdx + 1.0) / ${IMPOSTOR_ATLAS_COLS.toFixed(1)} - ${(1.5 / impAtlasW).toFixed(6)};
          float v1 = 1.0 - rowIdx / ${IMPOSTOR_ATLAS_ROWS.toFixed(1)} - ${(1.5 / impAtlasH).toFixed(6)};
          float v0 = 1.0 - (rowIdx + 1.0) / ${IMPOSTOR_ATLAS_ROWS.toFixed(1)} + ${(1.5 / impAtlasH).toFixed(6)};
          #ifdef USE_MAP
            vMapUv = vec2(mix(u0, u1, clamp(uv.x, 0.0, 1.0)), mix(v0, v1, clamp(uv.y, 0.0, 1.0)));
          #endif
        `
          : '';

    if (isBillboard) {
      // Y-axis cylindrical billboard in vertex shader: exact baked anchor (col 3), exact width (len col 0), exact height (len col 1)
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uCameraPos;
          ${
            isImpostor
              ? 'uniform float uBillboardEnd; uniform float uFadeHalf; uniform float uViewEnd;'
              : 'uniform float uNearEnd; uniform float uBillboardEnd; uniform float uFadeHalf;'
          }
          attribute vec4 aTreeInfo;
          attribute float aSnowFrost;
          varying vec4 vTreeInfo;
          varying float vSnowFrost;
          varying float vAnchorDist;
          varying vec2 vQuadUv;
          varying vec3 vBakedWorldPos;
          varying vec3 vWorldRight;
          varying vec3 vRightView;
          varying vec3 vUpView;
          ${isImpostor ? 'attribute vec4 aBlockColor; attribute vec2 aBlockShape; varying vec4 vBlockColor; varying vec2 vBlockShape; varying float vImpEnd;' : ''}`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          vQuadUv = uv;
          vTreeInfo = aTreeInfo;
          vSnowFrost = aSnowFrost;
          ${isImpostor ? 'vBlockColor = aBlockColor; vBlockShape = aBlockShape;' : ''}
          ${uvRemapVert}`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            vec3 instAnchor = instanceMatrix[3].xyz;
            float instW = length(instanceMatrix[0].xyz);
            float instH = length(instanceMatrix[1].xyz);
            vec2 toCam = uCameraPos.xz - instAnchor.xz;
            float toCamLen = max(0.001, length(toCam));
            vAnchorDist = toCamLen;
            vec2 fwd = toCam / toCamLen;
            vec2 right = vec2(fwd.y, -fwd.x);
            vec3 localBill = vec3(
              right.x * transformed.x * instW,
              transformed.y * instH,
              right.y * transformed.x * instW
            );
            vBakedWorldPos = instAnchor + localBill;
            vWorldRight = vec3(right.x, 0.0, right.y);
            vRightView = normalize((viewMatrix * vec4(vWorldRight, 0.0)).xyz);
            vUpView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
            ${
              isImpostor
                ? `float denseEnd = min(uViewEnd, max(uBillboardEnd + 1600.0, uViewEnd * 0.58));
                   float sizeBoost = clamp((instH - 12.0) / 14.0, 0.0, 0.30);
                   bool isProminent = (instH >= 11.0 && aBlockColor.a >= (0.44 - sizeBoost * 0.24));
                   vImpEnd = isProminent ? uViewEnd : denseEnd;`
                : ''
            }
          #else
            vBakedWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vAnchorDist = length(vBakedWorldPos.xz - uCameraPos.xz);
            vWorldRight = vec3(1.0, 0.0, 0.0);
            vRightView = vec3(1.0, 0.0, 0.0);
            vUpView = vec3(0.0, 1.0, 0.0);
            ${isImpostor ? 'vImpEnd = uViewEnd;' : ''}
          #endif`,
        )
        .replace(
          '#include <project_vertex>',
          `#ifdef USE_INSTANCING
            vec4 mvPosition = viewMatrix * vec4(vBakedWorldPos, 1.0);
            ${
              isImpostor
                ? `float impFadeStart = max(uBillboardEnd - 45.0, 0.0);
                   if (toCamLen < impFadeStart || toCamLen > vImpEnd + instW) {
                     gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                   } else {
                     gl_Position = projectionMatrix * mvPosition;
                   }`
                : `float _bbNear = max(uNearEnd - max(uFadeHalf, 24.0), 0.0);
                   float _bbFar = uBillboardEnd + max(uFadeHalf, 45.0);
                   if (toCamLen < _bbNear || toCamLen >= _bbFar) {
                     gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                   } else {
                     gl_Position = projectionMatrix * mvPosition;
                   }`
            }
          #else
            #include <project_vertex>
          #endif`,
        );
    } else {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uCameraPos;
          uniform float uWindTime;
          uniform vec2 uWindDir;
          uniform float uWindStrength;
          uniform float uSwayAmp;
          uniform float uNearEnd;
          uniform float uFadeHalf;
          attribute vec4 aTreeInfo;
          ${!isTrunk ? 'attribute float aSnowFrost; varying float vSnowFrost;' : ''}
          varying vec4 vTreeInfo;
          varying float vAnchorDist;
          varying vec2 vQuadUv;
          varying vec3 vBakedWorldPos;
          varying vec2 vInstXZ;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          vQuadUv = uv;
          vTreeInfo = aTreeInfo;
          vInstXZ = vec2(0.0);
          #ifdef USE_INSTANCING
            vInstXZ = instanceMatrix[3].xz;
          #endif
          ${!isTrunk ? 'vSnowFrost = aSnowFrost;' : ''}`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          ${
            swayAmp > 0
              ? `
            float weight = clamp(uv.y, 0.0, 1.0);
            float phase = 0.0;
            float tinyMask = 0.0;
            #ifdef USE_INSTANCING
              phase = instanceMatrix[3].x * 0.11 + instanceMatrix[3].z * 0.15;
              // Mature tree trunks are strictly solid & stationary (zero vertex bending/shearing).
              // Only tiny flexible saplings sway gently at their tops.
              tinyMask = 1.0 - smoothstep(${(swayMaxH * 0.55).toFixed(2)}, ${swayMaxH.toFixed(2)}, length(instanceMatrix[1].xyz));
            #endif
            float windSoft = min(uWindStrength, 0.85 + max(0.0, uWindStrength - 0.85) * 0.40);
            float gust = sin(uWindTime * 1.45 + phase) * 0.62 + sin(uWindTime * 2.8 + phase * 1.7) * 0.38;
            float sway = gust * weight * weight * uSwayAmp * 0.45 * windSoft * tinyMask;
            transformed.x += uWindDir.x * sway;
            transformed.z += uWindDir.y * sway;
          `
              : ''
          }`,
        )
        .replace(
          '#include <project_vertex>',
          `vec4 bwPos4 = vec4(transformed, 1.0);
          vec4 mvPosition = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            bwPos4 = instanceMatrix * bwPos4;
            vAnchorDist = length(instanceMatrix[3].xz - uCameraPos.xz);
          #else
            vAnchorDist = length((modelMatrix * bwPos4).xz - uCameraPos.xz);
          #endif
          vBakedWorldPos = (modelMatrix * bwPos4).xyz;
          if (vAnchorDist >= uNearEnd + max(uFadeHalf, 24.0)) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          } else {
            mvPosition = modelViewMatrix * bwPos4;
            gl_Position = projectionMatrix * mvPosition;
          }`,
        );
      if (!isTrunk) {
        // Transform rounded crown normals by unit rotation only so tall skinny pines don't squash normal.y
        shader.vertexShader = shader.vertexShader.replace(
          '#include <defaultnormal_vertex>',
          `#include <defaultnormal_vertex>
          #ifdef USE_INSTANCING
            vec3 _volN = normalize(instanceMatrix[0].xyz) * objectNormal.x
                       + normalize(instanceMatrix[1].xyz) * objectNormal.y
                       + normalize(instanceMatrix[2].xyz) * objectNormal.z;
            transformedNormal = normalize(normalMatrix * _volN);
          #endif`,
        );
      }
    }

    // Complementary world-position dither cross-fades (stable when moving/rotating, zero popping or ring)
    const fadeCode =
      tier === 'full' || tier === 'trunk'
        ? `
          float fadeNear = max(uFadeHalf, 24.0);
          float camD = vAnchorDist;
          if (camD >= uNearEnd + fadeNear) discard;
          float b = worldDitherThreshold(vBakedWorldPos, 0.75);
          float tNear = smoothstep(uNearEnd - fadeNear, uNearEnd + fadeNear, camD);
          if (b < tNear) discard;
        `
        : tier === 'billboard'
          ? `
          float fadeNear = max(uFadeHalf, 24.0);
          float fadeFar = max(uFadeHalf, 45.0);
          float camD = vAnchorDist;
          if (camD < uNearEnd - fadeNear || camD >= uBillboardEnd + fadeFar) discard;
          float b = worldDitherThreshold(vBakedWorldPos, 0.75);
          float tNear = smoothstep(uNearEnd - fadeNear, uNearEnd + fadeNear, camD);
          float tFar = smoothstep(uBillboardEnd - fadeFar, uBillboardEnd + fadeFar, camD);
          if (b >= tNear || b < tFar) discard;
        `
          : `
          float fadeFar = max(uFadeHalf, 45.0);
          float camD = vAnchorDist;
          if (camD < uBillboardEnd - fadeFar || camD >= vImpEnd) discard;
          float b = worldDitherThreshold(vBakedWorldPos, 0.75);
          float tFar = smoothstep(uBillboardEnd - fadeFar, uBillboardEnd + fadeFar, camD);
          float tView = smoothstep(max(uBillboardEnd + 120.0, vImpEnd - max(260.0, vImpEnd * 0.14)), vImpEnd, camD);
          if (b >= tFar || b < tView) discard;
        `;

    // Uneven multi-crown ridgeline silhouette shaping for Tier 3 far impostors (never flat top blocks)
    const impostorOutlineCode = isImpostor
      ? `
        float seedPhase = vBlockColor.a * 6.28318;
        float p1 = sin(vQuadUv.x * 9.4248 + seedPhase);
        float p2 = sin(vQuadUv.x * 21.991 + seedPhase * 2.37);
        float p3 = cos(vQuadUv.x * 34.557 - seedPhase * 1.41);
        float spireWave = abs(sin(vQuadUv.x * 15.708 + seedPhase * 1.7));
        float impWave = mix(0.55 * p1 + 0.30 * p2 + 0.15 * p3, spireWave * 2.0 - 1.0, vBlockShape.x * 0.55);
        float topCut = 1.0 - (0.04 + vBlockShape.y * 0.24) * clamp(0.5 - 0.5 * impWave, 0.0, 1.0);
        if (vQuadUv.y > topCut) discard;
        float impValley = clamp(0.5 - 0.5 * impWave, 0.0, 1.0);
      `
      : '';

    // Color matching & ID-seeded variation + symmetric sun-side/top/base/gap crown shading
    const shadingCode = isTrunk
      ? `
        diffuseColor.rgb *= mix(1.0, vTreeInfo.w, 0.65);
      `
      : tier === 'full'
        ? `
        diffuseColor.rgb = applyTreeVariation(diffuseColor.rgb, vTreeInfo.z, vTreeInfo.w);
        float nearCrownY = clamp(vQuadUv.y, 0.0, 1.0);
        diffuseColor.rgb *= mix(0.86, 1.06, smoothstep(0.08, 0.90, nearCrownY));
      `
        : tier === 'billboard'
          ? `
        diffuseColor.rgb = applyTreeVariation(diffuseColor.rgb, vTreeInfo.z, vTreeInfo.w);
        float crownH = clamp(vQuadUv.y, 0.0, 1.0);
        float sunSide = clamp(dot(vWorldRight, uSunDir), -1.0, 1.0) * (vQuadUv.x - 0.5) * 2.0;
        float topLit = smoothstep(0.32, 0.95, crownH);
        float baseDark = smoothstep(0.42, 0.02, crownH);
        float sunBoost = max(0.0, sunSide) * 0.06 * (1.0 - baseDark * 0.55) * (1.0 - uNightFactor * 0.65);
        float shadeDim = max(0.0, -sunSide) * 0.06 * (1.0 - uNightFactor * 0.55);
        float texLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        float gapShade = 1.0 - (1.0 - smoothstep(0.05, 0.17, texLum)) * 0.10;
        float crownShade = (0.95 - baseDark * 0.11 + topLit * 0.08 + sunBoost - shadeDim) * gapShade;
        diffuseColor.rgb *= crownShade;
      `
          : `
        vec3 relTint = clamp(vBlockColor.rgb / vec3(0.27, 0.43, 0.22), vec3(0.60), vec3(1.85));
        diffuseColor.rgb *= mix(vec3(1.0), relTint, 0.62);
        diffuseColor.rgb = applyTreeVariation(diffuseColor.rgb, vTreeInfo.z, vTreeInfo.w);
        float crownH = clamp(vQuadUv.y / max(0.45, topCut), 0.0, 1.0);
        float sunSide = clamp(dot(vWorldRight, uSunDir), -1.0, 1.0) * (vQuadUv.x - 0.5) * 2.0;
        float topLit = smoothstep(0.34, 0.96, crownH);
        float baseDark = smoothstep(0.44, 0.02, crownH);
        float sunBoost = max(0.0, sunSide) * 0.05 * (1.0 - baseDark * 0.55) * (1.0 - uNightFactor * 0.65);
        float shadeDim = max(0.0, -sunSide) * 0.05 * (1.0 - uNightFactor * 0.55);
        float gapShade = 1.0 - impValley * 0.12;
        float peakLift = (1.0 - impValley) * topLit * 0.07;
        float crownShade = (0.95 - baseDark * 0.11 + topLit * 0.06 + peakLift + sunBoost - shadeDim) * gapShade;
        diffuseColor.rgb *= crownShade;
      `;

    const contrastAndFogBlock = `#ifdef USE_FOG
            float distBlend = smoothstep(320.0, 1600.0, vAnchorDist);
            vec3 forestTarget = vec3(0.052, 0.092, 0.060);
            ${
              !isTrunk
                ? `float snowTintW = (uSnowEnabled > 0.5) ? clamp(vSnowFrost, 0.0, 1.0) * 0.52 : 0.0;
                   forestTarget = mix(forestTarget, vec3(0.105, 0.140, 0.165), snowTintW);`
                : ''
            }
            forestTarget *= mix(1.0, 0.025, clamp(uNightFactor, 0.0, 1.0));
            float cLuma = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 compressed = mix(gl_FragColor.rgb, vec3(cLuma), distBlend * 0.36);
            gl_FragColor.rgb = mix(compressed, forestTarget, distBlend * 0.44);
            #ifdef FOG_EXP2
              float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
            #else
              float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
            #endif
            gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
          #endif`;

    let frag = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCameraPos;
        uniform vec3 uSunDir;
        uniform float uNightFactor;
        uniform float uNearEnd;
        uniform float uBillboardEnd;
        uniform float uFadeHalf;
        uniform float uViewEnd;
        uniform float uGladeGolden;
        uniform float uGladeCount;
        uniform vec4 uGladeCenters[${MAX_ACTIVE_GLADES}];
        uniform float uSnowEnabled;
        uniform float uWetness;
        ${tier === 'full' && swayAmp > 0 ? 'uniform float uWindTime; uniform vec2 uWindDir; uniform float uWindStrength; uniform float uSwayAmp; varying vec2 vInstXZ;' : ''}
        ${snowMap ? 'uniform sampler2D uSnowMap;' : ''}
        varying vec4 vTreeInfo;
        ${!isTrunk ? 'varying float vSnowFrost;' : ''}
        varying float vAnchorDist;
        varying vec2 vQuadUv;
        varying vec3 vBakedWorldPos;
        ${isBillboard ? 'varying vec3 vWorldRight; varying vec3 vRightView; varying vec3 vUpView;' : ''}
        ${isImpostor ? 'varying vec4 vBlockColor; varying vec2 vBlockShape; varying float vImpEnd;' : ''}
        ${BAYER_GLSL}
        ${TREE_VARIATION_GLSL}`,
      )
      .replace(
        '#include <map_fragment>',
        tier === 'full' && snowMap
          ? `#ifdef USE_MAP
              vec2 _leafUv = vMapUv;
              vec4 baseTex = texture2D( map, vMapUv );
              ${
                swayAmp > 0
                  ? `
              // Leaf-only wind flutter in linear RGB space: all leafy species rustle while trunks/bark stay 100% locked solid.
              float _tHalf = mix(0.075, 0.020, clamp(vQuadUv.y, 0.0, 1.0));
              float _trunkCore = 1.0 - smoothstep(_tHalf * 0.72, _tHalf * 1.18, abs(vQuadUv.x - 0.5));
              float _outerW = smoothstep(0.03, 0.14, abs(vQuadUv.x - 0.5)) * smoothstep(0.06, 0.22, vQuadUv.y);
              float _topW = smoothstep(0.36, 0.88, vQuadUv.y);
              float _trunkLockMask = ${trunkLockY > 0.001 ? `smoothstep(${trunkLockY.toFixed(3)}, ${(trunkLockY + 0.08).toFixed(3)}, vQuadUv.y)` : '1.0'};
              float _leafRegion = (1.0 - _trunkCore) * clamp(max(_outerW, _topW * 0.70), 0.0, 1.0) * _trunkLockMask;
              float _bareMask = ${isDeciduous ? '1.0 - smoothstep(0.22, 0.70, vSnowFrost * uSnowEnabled)' : '1.0'};
              if (_leafRegion > 0.02 && _bareMask > 0.02 && uWindStrength > 0.05 && vAnchorDist < 95.0) {
                float _wSoft = min(uWindStrength, 0.85 + max(0.0, uWindStrength - 0.85) * 0.42);
                float _lPhase = vInstXZ.x * 0.13 + vInstXZ.y * 0.17;
                float _lWave = sin(vInstXZ.x * 0.07 + vInstXZ.y * 0.05 - uWindTime * (1.25 + _wSoft * 0.52));
                float _lGust = sin(uWindTime * (2.0 + _wSoft * 0.65) + _lPhase + vQuadUv.y * 4.8 + vQuadUv.x * 3.1) * 0.52
                  + sin(uWindTime * (3.6 + _wSoft * 0.80) + _lPhase * 1.4 - vQuadUv.y * 7.0 + vQuadUv.x * 5.6) * 0.24
                  + _lWave * 0.36;
                float _ampUv = max(uSwayAmp, 0.024) * _wSoft * 0.58 * _leafRegion * _bareMask;
                float _dU = clamp(_lGust * _ampUv, -0.028, 0.028);
                float _dV = clamp(sin(uWindTime * 2.5 + _lPhase * 1.8 + vQuadUv.x * 5.5) * _ampUv * 0.30, -0.011, 0.011);
                vec2 _candUv = clamp(vMapUv - vec2(_dU, _dV), vec2(0.002), vec2(0.998));
                float _oMx = max(max(baseTex.r, baseTex.g), baseTex.b);
                float _oMn = min(min(baseTex.r, baseTex.g), baseTex.b);
                float _oRelSat = (_oMx - _oMn) / max(_oMx, 0.004);
                // Strictly require green >= red below upper canopy so warm tan/brown bark (e.g. baobab) is never treated as leaves.
                bool _origCoolLeaf = (_oRelSat > 0.28) && (baseTex.g > baseTex.r * 1.03 || baseTex.b > baseTex.r * 1.05 || (vQuadUv.y > 0.58 && baseTex.g > baseTex.r * 0.90 && baseTex.g > baseTex.b * 1.25));
                bool _origWarmLeaf = ${isDeciduous ? '(_oRelSat > 0.50 && baseTex.r > 0.09 && baseTex.g > baseTex.b * 1.4 && vQuadUv.y > 0.22)' : 'false'};
                bool _origIsLeaf = _origCoolLeaf || _origWarmLeaf;
                bool _origIsBark = (baseTex.a >= 0.45 && !_origIsLeaf);
                if (!_origIsBark) {
                  vec4 _candTex = texture2D( map, _candUv );
                  float _cMx = max(max(_candTex.r, _candTex.g), _candTex.b);
                  float _cMn = min(min(_candTex.r, _candTex.g), _candTex.b);
                  float _cRelSat = (_cMx - _cMn) / max(_cMx, 0.004);
                  bool _candCoolLeaf = (_cRelSat > 0.28) && (_candTex.g > _candTex.r * 1.03 || _candTex.b > _candTex.r * 1.05 || (vQuadUv.y > 0.58 && _candTex.g > _candTex.r * 0.90 && _candTex.g > _candTex.b * 1.25));
                  bool _candWarmLeaf = ${isDeciduous ? '(_cRelSat > 0.50 && _candTex.r > 0.09 && _candTex.g > _candTex.b * 1.4 && vQuadUv.y > 0.22)' : 'false'};
                  bool _candIsLeaf = _candCoolLeaf || _candWarmLeaf;
                  bool _useShift = (baseTex.a >= 0.45)
                    ? (_candTex.a < 0.45 || _candIsLeaf)
                    : (_candTex.a >= 0.45 && _candIsLeaf);
                  if (_useShift) {
                    baseTex = _candTex;
                    _leafUv = _candUv;
                  }
                }
              }`
                  : ''
              }
              if (uSnowEnabled > 0.5 && vSnowFrost > 0.02) {
                vec4 snowTex = texture2D( uSnowMap, _leafUv );
                ${
                  isDeciduous
                    ? `float swapB = worldDitherThreshold(vBakedWorldPos, 6.0);
                       float leafKeep = 1.0 - smoothstep(0.18, 0.72, vSnowFrost);
                       vec4 pickTex = (swapB < leafKeep) ? baseTex : snowTex;
                       diffuseColor *= pickTex;`
                    : `float snMix = smoothstep(0.02, 0.78, vSnowFrost);
                       vec3 snRgb = mix(baseTex.rgb, snowTex.rgb, snMix);
                       float snAlpha = mix(baseTex.a, max(baseTex.a, snowTex.a), snMix);
                       diffuseColor *= vec4(snRgb, snAlpha);`
                }
              } else {
                diffuseColor *= baseTex;
              }
            #endif`
          : tier === 'billboard'
            ? `#ifdef USE_MAP
                vec4 baseTex = texture2D( map, vMapUv );
                if (uSnowEnabled > 0.5 && vSnowFrost > 0.02) {
                  vec4 snowTex = texture2D( map, vec2(vMapUv.x, vMapUv.y - 0.5) );
                  float bbRow = vTreeInfo.y;
                  bool isDecRow = (bbRow > 0.5 && bbRow < 2.5) || (bbRow > 4.5 && bbRow < 6.5) || (bbRow > 13.5 && bbRow < 19.5) || (bbRow > 36.5 && bbRow < 37.5);
                  if (isDecRow) {
                    float swapB = worldDitherThreshold(vBakedWorldPos, 1.5);
                    float leafKeep = 1.0 - smoothstep(0.18, 0.72, vSnowFrost);
                    diffuseColor *= (swapB < leafKeep) ? baseTex : snowTex;
                  } else {
                    float snMix = smoothstep(0.02, 0.78, vSnowFrost);
                    diffuseColor *= vec4(mix(baseTex.rgb, snowTex.rgb, snMix), mix(baseTex.a, max(baseTex.a, snowTex.a), snMix));
                  }
                } else {
                  diffuseColor *= baseTex;
                }
              #endif`
            : isImpostor
              ? `#ifdef USE_MAP
                  vec4 baseTex = texture2D( map, vMapUv );
                  if (uSnowEnabled > 0.5 && vSnowFrost > 0.02) {
                    vec4 snowTex = texture2D( map, vec2(vMapUv.x, vMapUv.y - 0.5) );
                    float snMix = smoothstep(0.02, 0.78, vSnowFrost);
                    diffuseColor *= vec4(mix(baseTex.rgb, snowTex.rgb, snMix), mix(baseTex.a, max(baseTex.a, snowTex.a), snMix));
                  } else {
                    diffuseColor *= baseTex;
                  }
                #endif`
              : '#include <map_fragment>',
      )
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
        ${impostorOutlineCode}
        ${fadeCode}
        ${shadingCode}
        if (uGladeGolden > 0.005 && uGladeCount > 0.5) {
          float gWeight = 0.0;
          for (int gi = 0; gi < ${MAX_ACTIVE_GLADES}; gi++) {
            vec4 g = uGladeCenters[gi];
            if (g.w < 0.5) continue;
            float d = length(vBakedWorldPos.xz - g.xy) / max(12.0, g.z * 1.25);
            float w = 1.0 - smoothstep(0.65, 1.48, d);
            gWeight = max(gWeight, w);
          }
          if (gWeight > 0.01) {
            float gm = gWeight * uGladeGolden;
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.36, 1.26, 0.78) + vec3(0.08, 0.07, 0.015), gm * ${isTrunk ? '0.45' : '0.72'});
          }
        }
        if (uWetness > 0.01) {
          float snowHold = 0.0;
          ${!isTrunk ? 'snowHold = clamp(vSnowFrost * uSnowEnabled, 0.0, 1.0);' : ''}
          diffuseColor.rgb *= mix(1.0, ${isTrunk ? '0.74' : '0.80'}, clamp(uWetness, 0.0, 1.0) * (1.0 - snowHold * 0.75));
        }`,
      )
      .replace('#include <fog_fragment>', contrastAndFogBlock);

    if (isBillboard) {
      // Match Tier 1's rounded UP-biased volume normal across billboards & impostors (no backface flip)
      frag = frag
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
          float _vnY = clamp(vQuadUv.y, 0.0, 1.0);
          float _vnOut = mix(0.42, 0.24, _vnY);
          float _vnUp = mix(0.907, 0.971, _vnY);
          float _vnSide = (vQuadUv.x - 0.5) * 2.0;
          normal = normalize(vUpView * _vnUp + vRightView * (_vnSide * _vnOut));
          nonPerturbedNormal = normal;`,
        )
        .replace(
          '#include <envmap_fragment>',
          `if (uNightFactor > 0.05) {
            float nightW = uNightFactor;
            float nRidgeRim = smoothstep(0.36, 0.96, vQuadUv.y);
            float nTexLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            float nGap = clamp(smoothstep(0.44, 0.04, vQuadUv.y) * 0.65 + (1.0 - smoothstep(0.04, 0.16, nTexLum)) * 0.35, 0.0, 1.0);
            outgoingLight *= mix(1.0, mix(0.82, 1.12, nRidgeRim) * (1.0 - nGap * 0.24), nightW);
          }
          #include <envmap_fragment>`,
        );
    } else if (!isTrunk) {
      // Keep front and back faces sharing the exact same non-flipped rounded crown normal
      frag = frag
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
          normal = normalize( vNormal );
          nonPerturbedNormal = normal;`,
        )
        .replace(
          '#include <envmap_fragment>',
          `if (uNightFactor > 0.05) {
            float nRim1 = smoothstep(0.20, 0.94, vQuadUv.y);
            outgoingLight *= mix(1.0, mix(0.84, 1.06, nRim1), uNightFactor);
          }
          #include <envmap_fragment>`,
        );
      // Soft two-sided wrap/translucency fill strictly for PointLight (torch) so nearby tree cards
      // never collapse to pure #000000 when dot(N, L) <= 0.
      const lfb = THREE.ShaderChunk.lights_fragment_begin;
      const pStart = lfb.indexOf('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )');
      const pEnd = pStart >= 0 ? lfb.indexOf('#pragma unroll_loop_end', pStart) : -1;
      const callStr = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
      if (pStart >= 0 && pEnd > pStart) {
        const pBlock = lfb.slice(pStart, pEnd);
        const patchedBlock = pBlock.replace(
          callStr,
          `${callStr}
          if ( directLight.visible ) {
            float _plDot = dot( geometryNormal, directLight.direction );
            float _plWrap = clamp( _plDot * 0.5 + 0.5, 0.24, 1.0 );
            float _plFill = max( 0.0, _plWrap * 0.85 - max( 0.0, _plDot ) );
            reflectedLight.directDiffuse += ( _plFill * directLight.color ) * BRDF_Lambert( material.diffuseColor );
          }`,
        );
        frag = frag.replace(
          '#include <lights_fragment_begin>',
          lfb.slice(0, pStart) + patchedBlock + lfb.slice(pEnd),
        );
      }
    }

    shader.fragmentShader = frag;
  };
  return mat;
}

function makeBakedCrownDepthMaterial(
  map: THREE.Texture,
  u: BakedUniforms,
  swayAmp: number,
  swayMaxH = 4.2,
): THREE.MeshDepthMaterial {
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  depthMat.customProgramCacheKey = () => `psx-baked-depth-v4-${swayAmp.toFixed(3)}-${swayMaxH.toFixed(1)}`;
  depthMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = u.uWindTime;
    shader.uniforms.uWindDir = u.uWindDir;
    shader.uniforms.uWindStrength = u.uWindStrength;
    shader.uniforms.uSwayAmp = { value: swayAmp };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
        uniform float uSwayAmp;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${
          swayAmp > 0
            ? `
        float weight = clamp(uv.y, 0.0, 1.0);
        float phase = 0.0;
        float tinyMask = 0.0;
        #ifdef USE_INSTANCING
          phase = instanceMatrix[3].x * 0.11 + instanceMatrix[3].z * 0.15;
          tinyMask = 1.0 - smoothstep(${(swayMaxH * 0.55).toFixed(2)}, ${swayMaxH.toFixed(2)}, length(instanceMatrix[1].xyz));
        #endif
        float windSoft = min(uWindStrength, 0.85 + max(0.0, uWindStrength - 0.85) * 0.40);
        float gust = sin(uWindTime * 1.45 + phase) * 0.62 + sin(uWindTime * 2.8 + phase * 1.7) * 0.38;
        float sway = gust * weight * weight * uSwayAmp * 0.45 * windSoft * tinyMask;
        transformed.x += uWindDir.x * sway;
        transformed.z += uWindDir.y * sway;`
            : ''
        }`,
      );
  };
  return depthMat;
}

const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler();
const _frustum = new THREE.Frustum();
const _projScreen = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

export class BakedTreeRenderer {
  private readonly group = new THREE.Group();
  private readonly sampler: HeightSampler;
  private bakedData: BakedTreeData | null = null;
  private cellMap = new Map<string, BakedTreeCell>();
  private builtCells = new Map<string, BuiltBakedCell>();
  private removedIds = new Set<number>();
  private buildQueue: Array<{ key: string; cell: BakedTreeCell; distSq: number }> = [];
  private buildQueuedKeys = new Set<string>();
  private mapHalfM = 3500;
  private viewDistanceM = 6600;
  private qualityRadiusScale = 1.0;

  private readonly uniforms: BakedUniforms = {
    uWindTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.86, 0.51) },
    uWindStrength: { value: 1.0 },
    uCameraPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
    uNightFactor: { value: 0 },
    uNearEnd: { value: TREE_TIER_NEAR_END_M },
    uBillboardEnd: { value: TREE_TIER_BILLBOARD_END_M },
    uFadeHalf: { value: TREE_FADE_HALF_M },
    uViewEnd: { value: 3400 },
    uGladeGolden: { value: 0 },
    uGladeCount: { value: 0 },
    uGladeCenters: {
      value: [
        new THREE.Vector4(0, 0, 1, 0),
        new THREE.Vector4(0, 0, 1, 0),
        new THREE.Vector4(0, 0, 1, 0),
        new THREE.Vector4(0, 0, 1, 0),
      ],
    },
    uSnowEnabled: { value: 0 },
    uWetness: { value: 0 },
  };
  private snowEnabled = false;
  private snowLineM = 1800;
  private snowSeed = 0;

  private readonly cardGeo: THREE.BufferGeometry;
  private readonly billboardGeo: THREE.BufferGeometry;

  private readonly mats: THREE.Material[] = [];
  private readonly depthMats: THREE.Material[] = [];
  private readonly datePalmMat: THREE.MeshLambertMaterial;
  private readonly datePalmTex: THREE.Texture;
  private readonly datePalmAutumnTex: THREE.Texture;
  private datePalmIsAutumn = false;

  // Tier 1 buckets (pure classic crossed-plane trees, no 3D trunk cylinders)
  private t1Conifers: MatrixBucket;
  private t1Broads: MatrixBucket;
  private t1Birches: MatrixBucket;
  private t1Dwarves: MatrixBucket;
  private t1Pines: MatrixBucket;
  private t1Willows: MatrixBucket;
  private t1Autumns: MatrixBucket;
  private t1DeadTrees: MatrixBucket;
  private t1MtnSpruceNarrow: MatrixBucket;
  private t1MtnSpruceFull: MatrixBucket;
  private t1MtnFir: MatrixBucket;
  private t1MtnPine: MatrixBucket;
  private t1MtnSapling: MatrixBucket;
  private t1MtnDeadConifer: MatrixBucket;
  private t1Beeches: MatrixBucket;
  private t1Aspens: MatrixBucket;
  private t1Maples: MatrixBucket;
  private t1Larches: MatrixBucket;
  private t1Alders: MatrixBucket;
  private t1OldOaks: MatrixBucket;
  private t1HolmOaks: MatrixBucket;
  private t1CorkOaks: MatrixBucket;
  private t1AleppoPines: MatrixBucket;
  private t1UmbrellaPines: MatrixBucket;
  private t1Cypresses: MatrixBucket;
  private t1OliveTrees: MatrixBucket;
  private t1OrangeTrees: MatrixBucket;
  private t1DatePalms: MatrixBucket;
  private t1FanPalms: MatrixBucket;
  private t1Acacias: MatrixBucket;
  private t1WhistlingThorns: MatrixBucket;
  private t1CandelabraEuphorbias: MatrixBucket;
  private t1SausageTrees: MatrixBucket;
  private t1FeverTrees: MatrixBucket;
  private t1Baobabs: MatrixBucket;
  private t1CanopyTrees: MatrixBucket;
  private t1JunglePalms: MatrixBucket;
  private t1WesternHemlocks: MatrixBucket;
  private t1DouglasFirs: MatrixBucket;
  private t1SitkaSpruces: MatrixBucket;
  private t1WesternRedcedars: MatrixBucket;
  private t1RedAlders: MatrixBucket;
  private t1SiberianSpruces: MatrixBucket;

  // Tier 2 single atlas bucket (all 39 species x 3 variants in 1 draw call)
  private t2Billboards: MatrixBucket;

  // Tier 3 single atlas bucket (all 16 m uneven-ridgeline block impostors in 1 draw call)
  private t3Impostors: MatrixBucket;

  private lastPlayerX = Infinity;
  private lastPlayerZ = Infinity;
  private lastScanX = Infinity;
  private lastScanZ = Infinity;
  private lastPackX = Infinity;
  private lastPackZ = Infinity;
  private lastPackYaw = Infinity;
  private lastPackPitch = Infinity;
  private packDirty = true;
  private lastPackedCellSig = '';
  private activeCounts: BakedTreeCounts = { fullTrees: 0, billboards: 0, impostorBlocks: 0 };
  private waterDistAtFn: ((wx: number, wz: number) => number) | null = null;
  private lastMoveTime = -1;
  private playerSpeedMps = 0;
  private packScratch: Array<{ cell: BuiltBakedCell; wantT1: boolean; wantT2: boolean; wantT3: boolean }> = [];
  private readonly cellScratch = {
    conifers: [] as number[], coniferInfo: [] as number[], coniferSnow: [] as number[],
    broads: [] as number[], broadInfo: [] as number[], broadSnow: [] as number[],
    birches: [] as number[], birchInfo: [] as number[], birchSnow: [] as number[],
    dwarves: [] as number[], dwarfInfo: [] as number[], dwarfSnow: [] as number[],
    pines: [] as number[], pineInfo: [] as number[], pineSnow: [] as number[],
    willows: [] as number[], willowInfo: [] as number[], willowSnow: [] as number[],
    autumns: [] as number[], autumnInfo: [] as number[], autumnSnow: [] as number[],
    deadTrees: [] as number[], deadInfo: [] as number[], deadSnow: [] as number[],
    mtnSpruceNarrow: [] as number[], mtnSpruceNarrowInfo: [] as number[], mtnSpruceNarrowSnow: [] as number[],
    mtnSpruceFull: [] as number[], mtnSpruceFullInfo: [] as number[], mtnSpruceFullSnow: [] as number[],
    mtnFir: [] as number[], mtnFirInfo: [] as number[], mtnFirSnow: [] as number[],
    mtnPine: [] as number[], mtnPineInfo: [] as number[], mtnPineSnow: [] as number[],
    mtnSapling: [] as number[], mtnSaplingInfo: [] as number[], mtnSaplingSnow: [] as number[],
    mtnDeadConifer: [] as number[], mtnDeadConiferInfo: [] as number[], mtnDeadConiferSnow: [] as number[],
    beeches: [] as number[], beechInfo: [] as number[], beechSnow: [] as number[],
    aspens: [] as number[], aspenInfo: [] as number[], aspenSnow: [] as number[],
    maples: [] as number[], mapleInfo: [] as number[], mapleSnow: [] as number[],
    larches: [] as number[], larchInfo: [] as number[], larchSnow: [] as number[],
    alders: [] as number[], alderInfo: [] as number[], alderSnow: [] as number[],
    oldOaks: [] as number[], oldOakInfo: [] as number[], oldOakSnow: [] as number[],
    holmOaks: [] as number[], holmOakInfo: [] as number[], holmOakSnow: [] as number[],
    corkOaks: [] as number[], corkOakInfo: [] as number[], corkOakSnow: [] as number[],
    aleppoPines: [] as number[], aleppoPineInfo: [] as number[], aleppoPineSnow: [] as number[],
    umbrellaPines: [] as number[], umbrellaPineInfo: [] as number[], umbrellaPineSnow: [] as number[],
    cypresses: [] as number[], cypressInfo: [] as number[], cypressSnow: [] as number[],
    oliveTrees: [] as number[], oliveTreeInfo: [] as number[], oliveTreeSnow: [] as number[],
    orangeTrees: [] as number[], orangeTreeInfo: [] as number[], orangeTreeSnow: [] as number[],
    datePalms: [] as number[], datePalmInfo: [] as number[], datePalmSnow: [] as number[],
    fanPalms: [] as number[], fanPalmInfo: [] as number[], fanPalmSnow: [] as number[],
    acacias: [] as number[], acaciaInfo: [] as number[], acaciaSnow: [] as number[],
    whistlingThorns: [] as number[], whistlingThornInfo: [] as number[], whistlingThornSnow: [] as number[],
    candelabraEuphorbias: [] as number[], candelabraEuphorbiaInfo: [] as number[], candelabraEuphorbiaSnow: [] as number[],
    sausageTrees: [] as number[], sausageTreeInfo: [] as number[], sausageTreeSnow: [] as number[],
    feverTrees: [] as number[], feverTreeInfo: [] as number[], feverTreeSnow: [] as number[],
    baobabs: [] as number[], baobabInfo: [] as number[], baobabSnow: [] as number[],
    canopyTrees: [] as number[], canopyTreeInfo: [] as number[], canopyTreeSnow: [] as number[],
    junglePalms: [] as number[], junglePalmInfo: [] as number[], junglePalmSnow: [] as number[],
    westernHemlocks: [] as number[], westernHemlockInfo: [] as number[], westernHemlockSnow: [] as number[],
    douglasFirs: [] as number[], douglasFirInfo: [] as number[], douglasFirSnow: [] as number[],
    sitkaSpruces: [] as number[], sitkaSpruceInfo: [] as number[], sitkaSpruceSnow: [] as number[],
    westernRedcedars: [] as number[], westernRedcedarInfo: [] as number[], westernRedcedarSnow: [] as number[],
    redAlders: [] as number[], redAlderInfo: [] as number[], redAlderSnow: [] as number[],
    siberianSpruces: [] as number[], siberianSpruceInfo: [] as number[], siberianSpruceSnow: [] as number[],
    bbMats: [] as number[], bbInfo: [] as number[], bbSnow: [] as number[],
    impMats: [] as number[], impInfo: [] as number[], impCols: [] as number[], impShapes: [] as number[], impSnow: [] as number[],
  };

  /** Registers an optional signed water-distance lookup so water-bound savanna fever trees grow strictly near real water. */
  setWaterDistProvider(fn: ((wx: number, wz: number) => number) | null): void {
    this.waterDistAtFn = fn;
    this.builtCells.clear();
    this.buildQueue.length = 0;
    this.lastScanX = Infinity;
    this.lastPackX = Infinity;
    this.packDirty = true;
  }

  constructor(
    scene: THREE.Scene,
    foliage: FoliageTextureSet,
    _bark: THREE.Texture,
    sampler: HeightSampler,
  ) {
    this.sampler = sampler;
    this.cardGeo = buildCrossedTreeCardGeometry();
    this.billboardGeo = buildSingleBillboardGeo();

    const coniferMat = makeBakedTierMaterial(foliage.conifer, this.uniforms, 'full', 0.032, foliage.coniferSnow, false);
    const broadMat = makeBakedTierMaterial(foliage.broadleaf, this.uniforms, 'full', 0.036, foliage.broadleafBare, true);
    const birchMat = makeBakedTierMaterial(foliage.birch, this.uniforms, 'full', 0.04, foliage.birchBare, true);
    const dwarfMat = makeBakedTierMaterial(foliage.dwarfPine, this.uniforms, 'full', 0.025, foliage.dwarfPineSnow, false);
    const pineMat = makeBakedTierMaterial(foliage.pine, this.uniforms, 'full', 0.028, foliage.pineSnow, false);
    const willowMat = makeBakedTierMaterial(foliage.willow, this.uniforms, 'full', 0.055, foliage.willowBare, true);
    const autumnMat = makeBakedTierMaterial(foliage.autumnBroadleaf, this.uniforms, 'full', 0.036, foliage.autumnBare, true);
    const deadMat = makeBakedTierMaterial(foliage.deadTree, this.uniforms, 'full', 0.0, foliage.deadTreeSnow, false);
    const mtnSpruceNarrowMat = makeBakedTierMaterial(foliage.mtnSpruceNarrow, this.uniforms, 'full', 0.022, foliage.mtnSpruceNarrowSnow, false);
    const mtnSpruceFullMat = makeBakedTierMaterial(foliage.mtnSpruceFull, this.uniforms, 'full', 0.024, foliage.mtnSpruceFullSnow, false);
    const mtnFirMat = makeBakedTierMaterial(foliage.mtnFir, this.uniforms, 'full', 0.022, foliage.mtnFirSnow, false);
    const mtnPineMat = makeBakedTierMaterial(foliage.mtnPine, this.uniforms, 'full', 0.022, foliage.mtnPineSnow, false);
    const mtnSaplingMat = makeBakedTierMaterial(foliage.mtnSapling, this.uniforms, 'full', 0.036, foliage.mtnSaplingSnow, false, 9.0);
    const mtnDeadConiferMat = makeBakedTierMaterial(foliage.mtnDeadConifer, this.uniforms, 'full', 0.0, foliage.mtnDeadConiferSnow, false);
    const beechMat = makeBakedTierMaterial(foliage.beech, this.uniforms, 'full', 0.032, foliage.beechBare, true);
    const aspenMat = makeBakedTierMaterial(foliage.aspen, this.uniforms, 'full', 0.048, foliage.aspenBare, true);
    const mapleMat = makeBakedTierMaterial(foliage.maple, this.uniforms, 'full', 0.036, foliage.mapleBare, true);
    const larchMat = makeBakedTierMaterial(foliage.larch, this.uniforms, 'full', 0.034, foliage.larchSnow, true);
    const alderMat = makeBakedTierMaterial(foliage.alder, this.uniforms, 'full', 0.038, foliage.alderBare, true);
    const oldOakMat = makeBakedTierMaterial(foliage.oldOak, this.uniforms, 'full', 0.015, foliage.oldOakBare, true);
    const holmOakMat = makeBakedTierMaterial(foliage.holmOak, this.uniforms, 'full', 0.022, foliage.holmOakSnow, false);
    const corkOakMat = makeBakedTierMaterial(foliage.corkOak, this.uniforms, 'full', 0.020, foliage.corkOakSnow, false);
    const aleppoPineMat = makeBakedTierMaterial(foliage.aleppoPine, this.uniforms, 'full', 0.028, foliage.aleppoPineSnow, false);
    const umbrellaPineMat = makeBakedTierMaterial(foliage.umbrellaPine, this.uniforms, 'full', 0.020, foliage.umbrellaPineSnow, false);
    const cypressMat = makeBakedTierMaterial(foliage.cypress, this.uniforms, 'full', 0.024, foliage.cypressSnow, false);
    const oliveTreeMat = makeBakedTierMaterial(foliage.oliveTree, this.uniforms, 'full', 0.022, foliage.oliveTreeSnow, false);
    const orangeTreeMat = makeBakedTierMaterial(foliage.orangeTree, this.uniforms, 'full', 0.026, foliage.orangeTreeSnow, false);
    const datePalmMat = makeBakedTierMaterial(foliage.datePalm, this.uniforms, 'full', 0.036, foliage.datePalmSnow, false);
    this.datePalmMat = datePalmMat;
    this.datePalmTex = foliage.datePalm;
    this.datePalmAutumnTex = foliage.datePalmAutumn;
    const fanPalmMat = makeBakedTierMaterial(foliage.fanPalm, this.uniforms, 'full', 0.034, foliage.fanPalmSnow, false);
    const acaciaMat = makeBakedTierMaterial(foliage.acacia, this.uniforms, 'full', 0.024, foliage.acaciaSnow, false, 4.2, 0.56);
    const whistlingThornMat = makeBakedTierMaterial(foliage.whistlingThorn ?? foliage.acacia, this.uniforms, 'full', 0.022, foliage.whistlingThornSnow ?? foliage.acaciaSnow, false, 4.2, 0.50);
    const candelabraMat = makeBakedTierMaterial(foliage.candelabraEuphorbia ?? foliage.acacia, this.uniforms, 'full', 0.0, foliage.candelabraEuphorbiaSnow ?? foliage.acaciaSnow, false, 4.2, 1.0);
    const sausageMat = makeBakedTierMaterial(foliage.sausageTree ?? foliage.acacia, this.uniforms, 'full', 0.020, foliage.sausageTreeSnow ?? foliage.acaciaSnow, false, 4.2, 0.48);
    const feverMat = makeBakedTierMaterial(foliage.feverTree ?? foliage.acacia, this.uniforms, 'full', 0.028, foliage.feverTreeSnow ?? foliage.acaciaSnow, false, 4.2, 0.58);
    const baobabMat = makeBakedTierMaterial(foliage.baobab, this.uniforms, 'full', 0.014, foliage.baobabSnow, false, 4.2, 0.66);
    const canopyTreeMat = makeBakedTierMaterial(foliage.canopyTree, this.uniforms, 'full', 0.028, foliage.canopyTreeSnow, false);
    const junglePalmMat = makeBakedTierMaterial(foliage.junglePalm, this.uniforms, 'full', 0.036, foliage.junglePalmSnow, false);
    const westernHemlockMat = makeBakedTierMaterial(foliage.westernHemlock, this.uniforms, 'full', 0.024, foliage.westernHemlockSnow, false);
    const douglasFirMat = makeBakedTierMaterial(foliage.douglasFir, this.uniforms, 'full', 0.020, foliage.douglasFirSnow, false);
    const sitkaSpruceMat = makeBakedTierMaterial(foliage.sitkaSpruce, this.uniforms, 'full', 0.022, foliage.sitkaSpruceSnow, false);
    const westernRedcedarMat = makeBakedTierMaterial(foliage.westernRedcedar, this.uniforms, 'full', 0.018, foliage.westernRedcedarSnow, false);
    const redAlderMat = makeBakedTierMaterial(foliage.redAlder, this.uniforms, 'full', 0.036, foliage.redAlderBare, true);
    const siberianSpruceMat = makeBakedTierMaterial(foliage.siberianSpruce, this.uniforms, 'full', 0.020, foliage.siberianSpruceSnow, false);

    const bbAtlasMat = makeBakedTierMaterial(foliage.billboardAtlas, this.uniforms, 'billboard', 0.0);
    const impAtlasMat = makeBakedTierMaterial(foliage.impostorAtlas, this.uniforms, 'impostor', 0.0);

    const coniferDepth = makeBakedCrownDepthMaterial(foliage.conifer, this.uniforms, 0.032);
    const broadDepth = makeBakedCrownDepthMaterial(foliage.broadleaf, this.uniforms, 0.036);
    const birchDepth = makeBakedCrownDepthMaterial(foliage.birch, this.uniforms, 0.04);
    const dwarfDepth = makeBakedCrownDepthMaterial(foliage.dwarfPine, this.uniforms, 0.025);
    const pineDepth = makeBakedCrownDepthMaterial(foliage.pine, this.uniforms, 0.028);
    const willowDepth = makeBakedCrownDepthMaterial(foliage.willow, this.uniforms, 0.055);
    const autumnDepth = makeBakedCrownDepthMaterial(foliage.autumnBroadleaf, this.uniforms, 0.036);
    const deadDepth = makeBakedCrownDepthMaterial(foliage.deadTree, this.uniforms, 0.0);
    const mtnSpruceNarrowDepth = makeBakedCrownDepthMaterial(foliage.mtnSpruceNarrow, this.uniforms, 0.022);
    const mtnSpruceFullDepth = makeBakedCrownDepthMaterial(foliage.mtnSpruceFull, this.uniforms, 0.024);
    const mtnFirDepth = makeBakedCrownDepthMaterial(foliage.mtnFir, this.uniforms, 0.022);
    const mtnPineDepth = makeBakedCrownDepthMaterial(foliage.mtnPine, this.uniforms, 0.022);
    const mtnSaplingDepth = makeBakedCrownDepthMaterial(foliage.mtnSapling, this.uniforms, 0.036, 9.0);
    const mtnDeadConiferDepth = makeBakedCrownDepthMaterial(foliage.mtnDeadConifer, this.uniforms, 0.0);
    const beechDepth = makeBakedCrownDepthMaterial(foliage.beech, this.uniforms, 0.032);
    const aspenDepth = makeBakedCrownDepthMaterial(foliage.aspen, this.uniforms, 0.048);
    const mapleDepth = makeBakedCrownDepthMaterial(foliage.maple, this.uniforms, 0.036);
    const larchDepth = makeBakedCrownDepthMaterial(foliage.larch, this.uniforms, 0.034);
    const alderDepth = makeBakedCrownDepthMaterial(foliage.alder, this.uniforms, 0.038);
    const oldOakDepth = makeBakedCrownDepthMaterial(foliage.oldOak, this.uniforms, 0.015);
    const holmOakDepth = makeBakedCrownDepthMaterial(foliage.holmOak, this.uniforms, 0.022);
    const corkOakDepth = makeBakedCrownDepthMaterial(foliage.corkOak, this.uniforms, 0.020);
    const aleppoPineDepth = makeBakedCrownDepthMaterial(foliage.aleppoPine, this.uniforms, 0.028);
    const umbrellaPineDepth = makeBakedCrownDepthMaterial(foliage.umbrellaPine, this.uniforms, 0.020);
    const cypressDepth = makeBakedCrownDepthMaterial(foliage.cypress, this.uniforms, 0.024);
    const oliveTreeDepth = makeBakedCrownDepthMaterial(foliage.oliveTree, this.uniforms, 0.022);
    const orangeTreeDepth = makeBakedCrownDepthMaterial(foliage.orangeTree, this.uniforms, 0.026);
    const datePalmDepth = makeBakedCrownDepthMaterial(foliage.datePalm, this.uniforms, 0.036);
    const fanPalmDepth = makeBakedCrownDepthMaterial(foliage.fanPalm, this.uniforms, 0.034);
    const acaciaDepth = makeBakedCrownDepthMaterial(foliage.acacia, this.uniforms, 0.024);
    const whistlingThornDepth = makeBakedCrownDepthMaterial(foliage.whistlingThorn ?? foliage.acacia, this.uniforms, 0.022);
    const candelabraDepth = makeBakedCrownDepthMaterial(foliage.candelabraEuphorbia ?? foliage.acacia, this.uniforms, 0.008);
    const sausageDepth = makeBakedCrownDepthMaterial(foliage.sausageTree ?? foliage.acacia, this.uniforms, 0.020);
    const feverDepth = makeBakedCrownDepthMaterial(foliage.feverTree ?? foliage.acacia, this.uniforms, 0.028);
    const baobabDepth = makeBakedCrownDepthMaterial(foliage.baobab, this.uniforms, 0.014);
    const canopyTreeDepth = makeBakedCrownDepthMaterial(foliage.canopyTree, this.uniforms, 0.028);
    const junglePalmDepth = makeBakedCrownDepthMaterial(foliage.junglePalm, this.uniforms, 0.036);
    const westernHemlockDepth = makeBakedCrownDepthMaterial(foliage.westernHemlock, this.uniforms, 0.024);
    const douglasFirDepth = makeBakedCrownDepthMaterial(foliage.douglasFir, this.uniforms, 0.020);
    const sitkaSpruceDepth = makeBakedCrownDepthMaterial(foliage.sitkaSpruce, this.uniforms, 0.022);
    const westernRedcedarDepth = makeBakedCrownDepthMaterial(foliage.westernRedcedar, this.uniforms, 0.018);
    const redAlderDepth = makeBakedCrownDepthMaterial(foliage.redAlder, this.uniforms, 0.036);
    const siberianSpruceDepth = makeBakedCrownDepthMaterial(foliage.siberianSpruce, this.uniforms, 0.020);

    this.mats.push(
      coniferMat, broadMat, birchMat, dwarfMat, pineMat, willowMat, autumnMat, deadMat,
      mtnSpruceNarrowMat, mtnSpruceFullMat, mtnFirMat, mtnPineMat, mtnSaplingMat, mtnDeadConiferMat,
      beechMat, aspenMat, mapleMat, larchMat, alderMat, oldOakMat,
      holmOakMat, corkOakMat, aleppoPineMat, umbrellaPineMat, cypressMat,
      oliveTreeMat, orangeTreeMat, datePalmMat, fanPalmMat,
      acaciaMat, whistlingThornMat, candelabraMat, sausageMat, feverMat,
      baobabMat, canopyTreeMat, junglePalmMat,
      westernHemlockMat, douglasFirMat, sitkaSpruceMat, westernRedcedarMat, redAlderMat, siberianSpruceMat,
      bbAtlasMat, impAtlasMat,
    );
    this.depthMats.push(
      coniferDepth, broadDepth, birchDepth, dwarfDepth, pineDepth, willowDepth, autumnDepth, deadDepth,
      mtnSpruceNarrowDepth, mtnSpruceFullDepth, mtnFirDepth, mtnPineDepth, mtnSaplingDepth, mtnDeadConiferDepth,
      beechDepth, aspenDepth, mapleDepth, larchDepth, alderDepth, oldOakDepth,
      holmOakDepth, corkOakDepth, aleppoPineDepth, umbrellaPineDepth, cypressDepth,
      oliveTreeDepth, orangeTreeDepth, datePalmDepth, fanPalmDepth,
      acaciaDepth, whistlingThornDepth, candelabraDepth, sausageDepth, feverDepth,
      baobabDepth, canopyTreeDepth, junglePalmDepth,
      westernHemlockDepth, douglasFirDepth, sitkaSpruceDepth, westernRedcedarDepth, redAlderDepth, siberianSpruceDepth,
    );

    this.t1Conifers = this.createBucket(this.cardGeo, coniferMat, 4096, true, false, true, true, true, coniferDepth);
    this.t1Broads = this.createBucket(this.cardGeo, broadMat, 4096, true, false, true, true, true, broadDepth);
    this.t1Birches = this.createBucket(this.cardGeo, birchMat, 2048, true, false, true, true, true, birchDepth);
    this.t1Dwarves = this.createBucket(this.cardGeo, dwarfMat, 1024, true, false, true, true, true, dwarfDepth);
    this.t1Pines = this.createBucket(this.cardGeo, pineMat, 2048, true, false, true, true, true, pineDepth);
    this.t1Willows = this.createBucket(this.cardGeo, willowMat, 512, true, false, true, true, true, willowDepth);
    this.t1Autumns = this.createBucket(this.cardGeo, autumnMat, 2048, true, false, true, true, true, autumnDepth);
    this.t1DeadTrees = this.createBucket(this.cardGeo, deadMat, 1024, true, false, true, true, true, deadDepth);
    this.t1MtnSpruceNarrow = this.createBucket(this.cardGeo, mtnSpruceNarrowMat, 2048, true, false, true, true, true, mtnSpruceNarrowDepth);
    this.t1MtnSpruceFull = this.createBucket(this.cardGeo, mtnSpruceFullMat, 2048, true, false, true, true, true, mtnSpruceFullDepth);
    this.t1MtnFir = this.createBucket(this.cardGeo, mtnFirMat, 1536, true, false, true, true, true, mtnFirDepth);
    this.t1MtnPine = this.createBucket(this.cardGeo, mtnPineMat, 1536, true, false, true, true, true, mtnPineDepth);
    this.t1MtnSapling = this.createBucket(this.cardGeo, mtnSaplingMat, 1024, true, false, true, true, true, mtnSaplingDepth);
    this.t1MtnDeadConifer = this.createBucket(this.cardGeo, mtnDeadConiferMat, 256, true, false, true, true, true, mtnDeadConiferDepth);
    this.t1Beeches = this.createBucket(this.cardGeo, beechMat, 2048, true, false, true, true, true, beechDepth);
    this.t1Aspens = this.createBucket(this.cardGeo, aspenMat, 1024, true, false, true, true, true, aspenDepth);
    this.t1Maples = this.createBucket(this.cardGeo, mapleMat, 1536, true, false, true, true, true, mapleDepth);
    this.t1Larches = this.createBucket(this.cardGeo, larchMat, 1536, true, false, true, true, true, larchDepth);
    this.t1Alders = this.createBucket(this.cardGeo, alderMat, 512, true, false, true, true, true, alderDepth);
    this.t1OldOaks = this.createBucket(this.cardGeo, oldOakMat, 256, true, false, true, true, true, oldOakDepth);
    this.t1HolmOaks = this.createBucket(this.cardGeo, holmOakMat, 1024, true, false, true, true, true, holmOakDepth);
    this.t1CorkOaks = this.createBucket(this.cardGeo, corkOakMat, 1024, true, false, true, true, true, corkOakDepth);
    this.t1AleppoPines = this.createBucket(this.cardGeo, aleppoPineMat, 1024, true, false, true, true, true, aleppoPineDepth);
    this.t1UmbrellaPines = this.createBucket(this.cardGeo, umbrellaPineMat, 1024, true, false, true, true, true, umbrellaPineDepth);
    this.t1Cypresses = this.createBucket(this.cardGeo, cypressMat, 1024, true, false, true, true, true, cypressDepth);
    this.t1OliveTrees = this.createBucket(this.cardGeo, oliveTreeMat, 1024, true, false, true, true, true, oliveTreeDepth);
    this.t1OrangeTrees = this.createBucket(this.cardGeo, orangeTreeMat, 1024, true, false, true, true, true, orangeTreeDepth);
    this.t1DatePalms = this.createBucket(this.cardGeo, datePalmMat, 1024, true, false, true, true, true, datePalmDepth);
    this.t1FanPalms = this.createBucket(this.cardGeo, fanPalmMat, 1024, true, false, true, true, true, fanPalmDepth);
    this.t1Acacias = this.createBucket(this.cardGeo, acaciaMat, 512, true, false, true, true, true, acaciaDepth);
    this.t1WhistlingThorns = this.createBucket(this.cardGeo, whistlingThornMat, 384, true, false, true, true, true, whistlingThornDepth);
    this.t1CandelabraEuphorbias = this.createBucket(this.cardGeo, candelabraMat, 256, true, false, true, true, true, candelabraDepth);
    this.t1SausageTrees = this.createBucket(this.cardGeo, sausageMat, 256, true, false, true, true, true, sausageDepth);
    this.t1FeverTrees = this.createBucket(this.cardGeo, feverMat, 256, true, false, true, true, true, feverDepth);
    this.t1Baobabs = this.createBucket(this.cardGeo, baobabMat, 256, true, false, true, true, true, baobabDepth);
    this.t1CanopyTrees = this.createBucket(this.cardGeo, canopyTreeMat, 1536, true, false, true, true, true, canopyTreeDepth);
    this.t1JunglePalms = this.createBucket(this.cardGeo, junglePalmMat, 1024, true, false, true, true, true, junglePalmDepth);
    this.t1WesternHemlocks = this.createBucket(this.cardGeo, westernHemlockMat, 1536, true, false, true, true, true, westernHemlockDepth);
    this.t1DouglasFirs = this.createBucket(this.cardGeo, douglasFirMat, 1536, true, false, true, true, true, douglasFirDepth);
    this.t1SitkaSpruces = this.createBucket(this.cardGeo, sitkaSpruceMat, 1024, true, false, true, true, true, sitkaSpruceDepth);
    this.t1WesternRedcedars = this.createBucket(this.cardGeo, westernRedcedarMat, 1024, true, false, true, true, true, westernRedcedarDepth);
    this.t1RedAlders = this.createBucket(this.cardGeo, redAlderMat, 512, true, false, true, true, true, redAlderDepth);
    this.t1SiberianSpruces = this.createBucket(this.cardGeo, siberianSpruceMat, 1024, true, false, true, true, true, siberianSpruceDepth);

    this.t2Billboards = this.createBucket(this.billboardGeo, bbAtlasMat, 24576, true, false, true, false, false);
    this.t3Impostors = this.createBucket(this.billboardGeo, impAtlasMat, 24576, true, true, true, false, false);

    this.group.name = 'baked-trees';
    this.group.visible = false;
    scene.add(this.group);
  }

  private createBucket(
    baseGeo: THREE.BufferGeometry,
    mat: THREE.Material,
    initialCap: number,
    hasInfo: boolean,
    hasBlockAttrs: boolean,
    hasSnowAttr = false,
    castShadow = false,
    receiveShadow = false,
    customDepthMaterial?: THREE.Material,
  ): MatrixBucket {
    const cap = Math.max(256, initialCap);
    const geo = baseGeo.clone();
    if (hasInfo) {
      const infoAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
      infoAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aTreeInfo', infoAttr);
    }
    if (hasBlockAttrs) {
      const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
      colAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aBlockColor', colAttr);
      const shapeAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2);
      shapeAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aBlockShape', shapeAttr);
    }
    if (hasSnowAttr) {
      const snowAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      snowAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aSnowFrost', snowAttr);
    }
    const mesh = new THREE.InstancedMesh(geo, mat, cap);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    if (customDepthMaterial) mesh.customDepthMaterial = customDepthMaterial;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);
    return { mesh, capacity: cap, used: 0, hasInfo, hasBlockAttrs, hasSnowAttr };
  }

  /** Grows an InstancedMesh capacity cleanly so NO individual tree is ever randomly dropped. */
  private ensureBucketCapacity(b: MatrixBucket, needed: number): void {
    if (needed <= b.capacity) return;
    const newCap = Math.max(needed, Math.ceil(b.capacity * 1.5));
    const oldMesh = b.mesh;
    const oldGeo = oldMesh.geometry;
    const newGeo = oldGeo.clone();

    if (b.hasInfo) {
      const oldInfo = oldGeo.getAttribute('aTreeInfo') as THREE.InstancedBufferAttribute;
      const newInfoArr = new Float32Array(newCap * 4);
      newInfoArr.set((oldInfo.array as Float32Array).subarray(0, b.used * 4));
      const newInfoAttr = new THREE.InstancedBufferAttribute(newInfoArr, 4);
      newInfoAttr.setUsage(THREE.DynamicDrawUsage);
      newGeo.setAttribute('aTreeInfo', newInfoAttr);
    }
    if (b.hasBlockAttrs) {
      const oldCol = oldGeo.getAttribute('aBlockColor') as THREE.InstancedBufferAttribute;
      const newColArr = new Float32Array(newCap * 4);
      newColArr.set((oldCol.array as Float32Array).subarray(0, b.used * 4));
      const newColAttr = new THREE.InstancedBufferAttribute(newColArr, 4);
      newColAttr.setUsage(THREE.DynamicDrawUsage);
      newGeo.setAttribute('aBlockColor', newColAttr);

      const oldShape = oldGeo.getAttribute('aBlockShape') as THREE.InstancedBufferAttribute;
      const newShapeArr = new Float32Array(newCap * 2);
      newShapeArr.set((oldShape.array as Float32Array).subarray(0, b.used * 2));
      const newShapeAttr = new THREE.InstancedBufferAttribute(newShapeArr, 2);
      newShapeAttr.setUsage(THREE.DynamicDrawUsage);
      newGeo.setAttribute('aBlockShape', newShapeAttr);
    }
    if (b.hasSnowAttr) {
      const oldSnow = oldGeo.getAttribute('aSnowFrost') as THREE.InstancedBufferAttribute;
      const newSnowArr = new Float32Array(newCap);
      newSnowArr.set((oldSnow.array as Float32Array).subarray(0, b.used));
      const newSnowAttr = new THREE.InstancedBufferAttribute(newSnowArr, 1);
      newSnowAttr.setUsage(THREE.DynamicDrawUsage);
      newGeo.setAttribute('aSnowFrost', newSnowAttr);
    }

    const newMesh = new THREE.InstancedMesh(newGeo, oldMesh.material, newCap);
    newMesh.frustumCulled = false;
    newMesh.castShadow = oldMesh.castShadow;
    newMesh.receiveShadow = oldMesh.receiveShadow;
    if (oldMesh.customDepthMaterial) {
      newMesh.customDepthMaterial = oldMesh.customDepthMaterial;
    }
    newMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const oldMatArr = oldMesh.instanceMatrix.array as Float32Array;
    const newMatArr = newMesh.instanceMatrix.array as Float32Array;
    newMatArr.set(oldMatArr.subarray(0, b.used * 16));
    newMesh.count = b.used;
    this.group.remove(oldMesh);
    oldGeo.dispose();
    oldMesh.dispose();
    this.group.add(newMesh);
    b.mesh = newMesh;
    b.capacity = newCap;
  }

  private resetBucket(b: MatrixBucket): void {
    b.used = 0;
  }

  private appendBucketData(
    b: MatrixBucket,
    mats: Float32Array,
    info?: Float32Array,
    blockCols?: Float32Array,
    blockShapes?: Float32Array,
    snow?: Float32Array,
  ): number {
    const count = (mats.length / 16) | 0;
    if (count === 0) return 0;
    this.ensureBucketCapacity(b, b.used + count);
    const dstM = b.mesh.instanceMatrix.array as Float32Array;
    dstM.set(mats, b.used * 16);
    if (b.hasInfo && info) {
      const attr = b.mesh.geometry.getAttribute('aTreeInfo') as THREE.InstancedBufferAttribute;
      (attr.array as Float32Array).set(info, b.used * 4);
    }
    if (b.hasBlockAttrs && blockCols && blockShapes) {
      const colAttr = b.mesh.geometry.getAttribute('aBlockColor') as THREE.InstancedBufferAttribute;
      (colAttr.array as Float32Array).set(blockCols, b.used * 4);
      const shapeAttr = b.mesh.geometry.getAttribute('aBlockShape') as THREE.InstancedBufferAttribute;
      (shapeAttr.array as Float32Array).set(blockShapes, b.used * 2);
    }
    if (b.hasSnowAttr && snow) {
      const sAttr = b.mesh.geometry.getAttribute('aSnowFrost') as THREE.InstancedBufferAttribute;
      (sAttr.array as Float32Array).set(snow, b.used);
    }
    b.used += count;
    return count;
  }

  private finalizeBucket(b: MatrixBucket): void {
    b.mesh.count = b.used;
    if (b.used > 0) {
      b.mesh.instanceMatrix.clearUpdateRanges();
      b.mesh.instanceMatrix.addUpdateRange(0, b.used * 16);
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.hasInfo) {
        const attr = b.mesh.geometry.getAttribute('aTreeInfo') as THREE.InstancedBufferAttribute;
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, b.used * 4);
        attr.needsUpdate = true;
      }
      if (b.hasBlockAttrs) {
        const colAttr = b.mesh.geometry.getAttribute('aBlockColor') as THREE.InstancedBufferAttribute;
        colAttr.clearUpdateRanges();
        colAttr.addUpdateRange(0, b.used * 4);
        colAttr.needsUpdate = true;
        const shapeAttr = b.mesh.geometry.getAttribute('aBlockShape') as THREE.InstancedBufferAttribute;
        shapeAttr.clearUpdateRanges();
        shapeAttr.addUpdateRange(0, b.used * 2);
        shapeAttr.needsUpdate = true;
      }
      if (b.hasSnowAttr) {
        const sAttr = b.mesh.geometry.getAttribute('aSnowFrost') as THREE.InstancedBufferAttribute;
        sAttr.clearUpdateRanges();
        sAttr.addUpdateRange(0, b.used);
        sAttr.needsUpdate = true;
      }
    }
  }

  setBakedMap(
    data: BakedTreeData | null,
    removedTreeIds: ReadonlyArray<number> = [],
    mapHalfM = 3500,
    viewDistanceM = 6600,
  ): void {
    this.clear();
    this.bakedData = data;
    this.removedIds = new Set(removedTreeIds);
    this.mapHalfM = mapHalfM;
    this.viewDistanceM = Math.max(600, viewDistanceM);
    if (data) {
      this.cellMap = indexBakedTreeCells(data);
    }
    this.lastScanX = Infinity;
    this.lastPackX = Infinity;
    this.packDirty = true;
  }

  hasBakedMap(): boolean {
    return this.bakedData !== null;
  }

  private customNearEndM: number | null = null;
  private customBillboardEndM: number | null = null;
  private customFarEndM: number | null = null;

  private syncTierUniforms(): void {
    this.uniforms.uNearEnd.value = this.getEffectiveNearEnd();
    this.uniforms.uBillboardEnd.value = this.getEffectiveBillboardEnd();
    this.uniforms.uViewEnd.value = this.getEffectiveViewEnd();
  }

  setViewDistance(viewDistM: number): void {
    this.viewDistanceM = Math.max(600, viewDistM);
    this.syncTierUniforms();
    this.lastScanX = Infinity;
    this.lastPackX = Infinity;
    this.packDirty = true;
    if (this.bakedData && Number.isFinite(this.lastPlayerX)) {
      this.warmAround(this.lastPlayerX, this.lastPlayerZ);
    }
  }

  /** Sets explicit tier cutoff distances without moving, scaling, or dropping individual baked trees. */
  setTierDistances(fullTreeDistM: number, billboardDistM: number, farForestDistM: number): void {
    const near = clamp(fullTreeDistM, 60, 260);
    const bb = Math.max(MIN_TREE_IMPOSTOR_DIST_M, near + 60, clamp(billboardDistM, MIN_TREE_IMPOSTOR_DIST_M, 1000));
    const far = Math.max(bb + 150, clamp(farForestDistM, 600, 8500));
    if (
      this.customNearEndM === near &&
      this.customBillboardEndM === bb &&
      this.customFarEndM === far
    ) {
      return;
    }
    this.customNearEndM = near;
    this.customBillboardEndM = bb;
    this.customFarEndM = far;
    this.syncTierUniforms();
    this.lastScanX = Infinity;
    this.lastPackX = Infinity;
    this.packDirty = true;
    if (this.bakedData && Number.isFinite(this.lastPlayerX)) {
      this.warmAround(this.lastPlayerX, this.lastPlayerZ);
    }
  }

  setQualityRadiusScale(radiusScale: number): void {
    const s = clamp(radiusScale, 0.5, 1.0);
    if (Math.abs(s - this.qualityRadiusScale) < 0.02) return;
    this.qualityRadiusScale = s;
    this.syncTierUniforms();
    this.lastScanX = Infinity;
    this.lastPackX = Infinity;
    this.packDirty = true;
    if (this.bakedData && Number.isFinite(this.lastPlayerX)) {
      this.warmAround(this.lastPlayerX, this.lastPlayerZ);
    }
  }

  /** Syncs directional sun vector and night factor for crown shading & night ridgelines. */
  setLightingState(sunDir: THREE.Vector3, nightFactor: number): void {
    this.uniforms.uSunDir.value.copy(sunDir).normalize();
    this.uniforms.uNightFactor.value = clamp(nightFactor, 0, 1);
  }

  /** Swaps oasis date palms to vibrant orange date clusters during autumn fruiting season. */
  setDateFruitingAutumn(active: boolean): void {
    if (this.datePalmIsAutumn === active) return;
    this.datePalmIsAutumn = active;
    this.datePalmMat.map = active ? this.datePalmAutumnTex : this.datePalmTex;
    this.datePalmMat.needsUpdate = true;
  }

  setSunnyGlades(sites: ReadonlyArray<SunnyGladeSite>): void {
    const count = Math.min(MAX_ACTIVE_GLADES, sites.length);
    this.uniforms.uGladeCount.value = count;
    const arr = this.uniforms.uGladeCenters.value;
    for (let i = 0; i < MAX_ACTIVE_GLADES; i++) {
      const s = sites[i];
      if (s) arr[i].set(s.cx, s.cz, s.radiusM * s.aspect * 0.92, 1);
      else arr[i].set(0, 0, 1, 0);
    }
  }

  setGladeGoldenFactor(factor01: number): void {
    this.uniforms.uGladeGolden.value = clamp(factor01, 0, 1);
  }

  setSnowConfig(enabled: boolean, baseSnowLineM: number, seed: number): void {
    const changed =
      this.snowEnabled !== enabled ||
      Math.abs(this.snowLineM - baseSnowLineM) > 1 ||
      this.snowSeed !== seed;
    this.snowEnabled = enabled;
    this.snowLineM = baseSnowLineM;
    this.snowSeed = seed;
    this.uniforms.uSnowEnabled.value = enabled ? 1 : 0;
    if (changed && this.bakedData && this.builtCells.size > 0) {
      this.builtCells.clear();
      this.buildQueue.length = 0;
      this.buildQueuedKeys.clear();
      this.lastScanX = Infinity;
      this.lastPackX = Infinity;
      this.packDirty = true;
      if (Number.isFinite(this.lastPlayerX)) {
        this.warmAround(this.lastPlayerX, this.lastPlayerZ);
      }
    }
  }

  setVisible(v: boolean): void {
    this.group.visible = v && this.bakedData !== null;
  }

  /** Removes a tree by stable ID (e.g. chopping), refreshes only its 64 m cell & 16 m impostor block. */
  removeTreeById(treeId: number): number[] {
    if (!this.bakedData || this.removedIds.has(treeId)) {
      return Array.from(this.removedIds);
    }
    this.removedIds.add(treeId);
    for (const [k, cell] of this.cellMap.entries()) {
      for (let i = 0; i < cell.count; i++) {
        if (cell.id[i] === treeId) {
          const rebuilt = this.buildCell(cell, this.builtCells.get(k)?.lastTier);
          if (rebuilt) this.builtCells.set(k, rebuilt);
          else this.builtCells.delete(k);
          this.packDirty = true;
          return Array.from(this.removedIds);
        }
      }
    }
    return Array.from(this.removedIds);
  }

  getRemovedTreeIds(): number[] {
    return Array.from(this.removedIds);
  }

  private getEffectiveNearEnd(): number {
    if (this.customNearEndM !== null) return this.customNearEndM;
    return TREE_TIER_NEAR_END_M * this.qualityRadiusScale;
  }

  private getEffectiveBillboardEnd(): number {
    if (this.customBillboardEndM !== null) {
      return Math.max(MIN_TREE_IMPOSTOR_DIST_M, this.getEffectiveNearEnd() + 60, this.customBillboardEndM);
    }
    return Math.max(
      MIN_TREE_IMPOSTOR_DIST_M,
      this.getEffectiveNearEnd() + 120,
      TREE_TIER_BILLBOARD_END_M * this.qualityRadiusScale,
    );
  }

  private getEffectiveViewEnd(): number {
    const maxMapSpan = this.mapHalfM * 2.9;
    const desired = this.customFarEndM !== null ? this.customFarEndM : this.viewDistanceM * this.qualityRadiusScale;
    return Math.min(maxMapSpan, Math.max(this.getEffectiveBillboardEnd() + 150, desired));
  }

  private buildCell(cell: BakedTreeCell, prevTier?: BakedTreeTier): BuiltBakedCell | null {
    const data = this.bakedData;
    if (!data) return null;
    const cellSizeM = data.cellSizeM;
    const seed = data.seed;
    const heightAt = (wx: number, wz: number) => this.sampler.heightAt(wx, wz) ?? 0;

    const s = this.cellScratch;
    const conifers = s.conifers; conifers.length = 0;
    const coniferInfo = s.coniferInfo; coniferInfo.length = 0;
    const coniferSnow = s.coniferSnow; coniferSnow.length = 0;
    const broads = s.broads; broads.length = 0;
    const broadInfo = s.broadInfo; broadInfo.length = 0;
    const broadSnow = s.broadSnow; broadSnow.length = 0;
    const birches = s.birches; birches.length = 0;
    const birchInfo = s.birchInfo; birchInfo.length = 0;
    const birchSnow = s.birchSnow; birchSnow.length = 0;
    const dwarves = s.dwarves; dwarves.length = 0;
    const dwarfInfo = s.dwarfInfo; dwarfInfo.length = 0;
    const dwarfSnow = s.dwarfSnow; dwarfSnow.length = 0;
    const pines = s.pines; pines.length = 0;
    const pineInfo = s.pineInfo; pineInfo.length = 0;
    const pineSnow = s.pineSnow; pineSnow.length = 0;
    const willows = s.willows; willows.length = 0;
    const willowInfo = s.willowInfo; willowInfo.length = 0;
    const willowSnow = s.willowSnow; willowSnow.length = 0;
    const autumns = s.autumns; autumns.length = 0;
    const autumnInfo = s.autumnInfo; autumnInfo.length = 0;
    const autumnSnow = s.autumnSnow; autumnSnow.length = 0;
    const deadTrees = s.deadTrees; deadTrees.length = 0;
    const deadInfo = s.deadInfo; deadInfo.length = 0;
    const deadSnow = s.deadSnow; deadSnow.length = 0;
    const mtnSpruceNarrow = s.mtnSpruceNarrow; mtnSpruceNarrow.length = 0;
    const mtnSpruceNarrowInfo = s.mtnSpruceNarrowInfo; mtnSpruceNarrowInfo.length = 0;
    const mtnSpruceNarrowSnow = s.mtnSpruceNarrowSnow; mtnSpruceNarrowSnow.length = 0;
    const mtnSpruceFull = s.mtnSpruceFull; mtnSpruceFull.length = 0;
    const mtnSpruceFullInfo = s.mtnSpruceFullInfo; mtnSpruceFullInfo.length = 0;
    const mtnSpruceFullSnow = s.mtnSpruceFullSnow; mtnSpruceFullSnow.length = 0;
    const mtnFir = s.mtnFir; mtnFir.length = 0;
    const mtnFirInfo = s.mtnFirInfo; mtnFirInfo.length = 0;
    const mtnFirSnow = s.mtnFirSnow; mtnFirSnow.length = 0;
    const mtnPine = s.mtnPine; mtnPine.length = 0;
    const mtnPineInfo = s.mtnPineInfo; mtnPineInfo.length = 0;
    const mtnPineSnow = s.mtnPineSnow; mtnPineSnow.length = 0;
    const mtnSapling = s.mtnSapling; mtnSapling.length = 0;
    const mtnSaplingInfo = s.mtnSaplingInfo; mtnSaplingInfo.length = 0;
    const mtnSaplingSnow = s.mtnSaplingSnow; mtnSaplingSnow.length = 0;
    const mtnDeadConifer = s.mtnDeadConifer; mtnDeadConifer.length = 0;
    const mtnDeadConiferInfo = s.mtnDeadConiferInfo; mtnDeadConiferInfo.length = 0;
    const mtnDeadConiferSnow = s.mtnDeadConiferSnow; mtnDeadConiferSnow.length = 0;
    const beeches = s.beeches; beeches.length = 0;
    const beechInfo = s.beechInfo; beechInfo.length = 0;
    const beechSnow = s.beechSnow; beechSnow.length = 0;
    const aspens = s.aspens; aspens.length = 0;
    const aspenInfo = s.aspenInfo; aspenInfo.length = 0;
    const aspenSnow = s.aspenSnow; aspenSnow.length = 0;
    const maples = s.maples; maples.length = 0;
    const mapleInfo = s.mapleInfo; mapleInfo.length = 0;
    const mapleSnow = s.mapleSnow; mapleSnow.length = 0;
    const larches = s.larches; larches.length = 0;
    const larchInfo = s.larchInfo; larchInfo.length = 0;
    const larchSnow = s.larchSnow; larchSnow.length = 0;
    const alders = s.alders; alders.length = 0;
    const alderInfo = s.alderInfo; alderInfo.length = 0;
    const alderSnow = s.alderSnow; alderSnow.length = 0;
    const oldOaks = s.oldOaks; oldOaks.length = 0;
    const oldOakInfo = s.oldOakInfo; oldOakInfo.length = 0;
    const oldOakSnow = s.oldOakSnow; oldOakSnow.length = 0;
    const holmOaks = s.holmOaks; holmOaks.length = 0;
    const holmOakInfo = s.holmOakInfo; holmOakInfo.length = 0;
    const holmOakSnow = s.holmOakSnow; holmOakSnow.length = 0;
    const corkOaks = s.corkOaks; corkOaks.length = 0;
    const corkOakInfo = s.corkOakInfo; corkOakInfo.length = 0;
    const corkOakSnow = s.corkOakSnow; corkOakSnow.length = 0;
    const aleppoPines = s.aleppoPines; aleppoPines.length = 0;
    const aleppoPineInfo = s.aleppoPineInfo; aleppoPineInfo.length = 0;
    const aleppoPineSnow = s.aleppoPineSnow; aleppoPineSnow.length = 0;
    const umbrellaPines = s.umbrellaPines; umbrellaPines.length = 0;
    const umbrellaPineInfo = s.umbrellaPineInfo; umbrellaPineInfo.length = 0;
    const umbrellaPineSnow = s.umbrellaPineSnow; umbrellaPineSnow.length = 0;
    const cypresses = s.cypresses; cypresses.length = 0;
    const cypressInfo = s.cypressInfo; cypressInfo.length = 0;
    const cypressSnow = s.cypressSnow; cypressSnow.length = 0;
    const oliveTrees = s.oliveTrees; oliveTrees.length = 0;
    const oliveTreeInfo = s.oliveTreeInfo; oliveTreeInfo.length = 0;
    const oliveTreeSnow = s.oliveTreeSnow; oliveTreeSnow.length = 0;
    const orangeTrees = s.orangeTrees; orangeTrees.length = 0;
    const orangeTreeInfo = s.orangeTreeInfo; orangeTreeInfo.length = 0;
    const orangeTreeSnow = s.orangeTreeSnow; orangeTreeSnow.length = 0;
    const datePalms = s.datePalms; datePalms.length = 0;
    const datePalmInfo = s.datePalmInfo; datePalmInfo.length = 0;
    const datePalmSnow = s.datePalmSnow; datePalmSnow.length = 0;
    const fanPalms = s.fanPalms; fanPalms.length = 0;
    const fanPalmInfo = s.fanPalmInfo; fanPalmInfo.length = 0;
    const fanPalmSnow = s.fanPalmSnow; fanPalmSnow.length = 0;
    const acacias = s.acacias; acacias.length = 0;
    const acaciaInfo = s.acaciaInfo; acaciaInfo.length = 0;
    const acaciaSnow = s.acaciaSnow; acaciaSnow.length = 0;
    const whistlingThorns = s.whistlingThorns; whistlingThorns.length = 0;
    const whistlingThornInfo = s.whistlingThornInfo; whistlingThornInfo.length = 0;
    const whistlingThornSnow = s.whistlingThornSnow; whistlingThornSnow.length = 0;
    const candelabraEuphorbias = s.candelabraEuphorbias; candelabraEuphorbias.length = 0;
    const candelabraEuphorbiaInfo = s.candelabraEuphorbiaInfo; candelabraEuphorbiaInfo.length = 0;
    const candelabraEuphorbiaSnow = s.candelabraEuphorbiaSnow; candelabraEuphorbiaSnow.length = 0;
    const sausageTrees = s.sausageTrees; sausageTrees.length = 0;
    const sausageTreeInfo = s.sausageTreeInfo; sausageTreeInfo.length = 0;
    const sausageTreeSnow = s.sausageTreeSnow; sausageTreeSnow.length = 0;
    const feverTrees = s.feverTrees; feverTrees.length = 0;
    const feverTreeInfo = s.feverTreeInfo; feverTreeInfo.length = 0;
    const feverTreeSnow = s.feverTreeSnow; feverTreeSnow.length = 0;
    const baobabs = s.baobabs; baobabs.length = 0;
    const baobabInfo = s.baobabInfo; baobabInfo.length = 0;
    const baobabSnow = s.baobabSnow; baobabSnow.length = 0;
    const canopyTrees = s.canopyTrees; canopyTrees.length = 0;
    const canopyTreeInfo = s.canopyTreeInfo; canopyTreeInfo.length = 0;
    const canopyTreeSnow = s.canopyTreeSnow; canopyTreeSnow.length = 0;
    const junglePalms = s.junglePalms; junglePalms.length = 0;
    const junglePalmInfo = s.junglePalmInfo; junglePalmInfo.length = 0;
    const junglePalmSnow = s.junglePalmSnow; junglePalmSnow.length = 0;
    const westernHemlocks = s.westernHemlocks; westernHemlocks.length = 0;
    const westernHemlockInfo = s.westernHemlockInfo; westernHemlockInfo.length = 0;
    const westernHemlockSnow = s.westernHemlockSnow; westernHemlockSnow.length = 0;
    const douglasFirs = s.douglasFirs; douglasFirs.length = 0;
    const douglasFirInfo = s.douglasFirInfo; douglasFirInfo.length = 0;
    const douglasFirSnow = s.douglasFirSnow; douglasFirSnow.length = 0;
    const sitkaSpruces = s.sitkaSpruces; sitkaSpruces.length = 0;
    const sitkaSpruceInfo = s.sitkaSpruceInfo; sitkaSpruceInfo.length = 0;
    const sitkaSpruceSnow = s.sitkaSpruceSnow; sitkaSpruceSnow.length = 0;
    const westernRedcedars = s.westernRedcedars; westernRedcedars.length = 0;
    const westernRedcedarInfo = s.westernRedcedarInfo; westernRedcedarInfo.length = 0;
    const westernRedcedarSnow = s.westernRedcedarSnow; westernRedcedarSnow.length = 0;
    const redAlders = s.redAlders; redAlders.length = 0;
    const redAlderInfo = s.redAlderInfo; redAlderInfo.length = 0;
    const redAlderSnow = s.redAlderSnow; redAlderSnow.length = 0;
    const siberianSpruces = s.siberianSpruces; siberianSpruces.length = 0;
    const siberianSpruceInfo = s.siberianSpruceInfo; siberianSpruceInfo.length = 0;
    const siberianSpruceSnow = s.siberianSpruceSnow; siberianSpruceSnow.length = 0;

    const bbMats = s.bbMats; bbMats.length = 0;
    const bbInfo = s.bbInfo; bbInfo.length = 0;
    const bbSnow = s.bbSnow; bbSnow.length = 0;

    const trunksColl: TrunkCollider[] = [];
    const torchTrees: TorchTreeCollider[] = [];
    const casters: BlobCaster[] = [];

    let minY = Infinity;
    let maxY = -Infinity;
    let activeTrees = 0;

    for (let i = 0; i < cell.count; i++) {
      const id = cell.id[i];
      if (this.removedIds.has(id)) continue;

      const t = decodeBakedTree(cell, i, cellSizeM, seed, heightAt);
      const baseY = t.wy - TREE_ROOT_SINK_M;
      if (baseY < minY) minY = baseY;
      if (baseY + t.heightM > maxY) maxY = baseY + t.heightM;

      // Exact shared snow frost progression (0..1), starting gradually inside dusting zone
      let snowFrost = 0;
      if (this.snowEnabled) {
        const s = evaluateSnowAt({
          wx: t.wx,
          wz: t.wz,
          elevM: t.wy,
          slopeDeg: 10,
          ridgeCurv: 0,
          northFacing: 0,
          baseSnowLineM: this.snowLineM,
          enabled: true,
          seed: this.snowSeed,
        });
        snowFrost = s.vegetationFrost;
      }

      // Tier 1: pure classic crossed-plane tree (2 intersecting planes at 90°, fixed world yaw)
      if (t.species === SPECIES_DATE_PALM) {
        const leanRoll = ((id * 2654435761) >>> 0) / 4294967296;
        _euler.set(0, t.yaw, computeOasisPalmLeanRad(leanRoll));
      } else {
        _euler.set(0, t.yaw, 0);
      }
      _quat.setFromEuler(_euler);
      const crownBaseFrac = speciesCrownBaseFrac(t.species);
      const crownH = t.heightM * (1 - crownBaseFrac);
      _pos.set(t.wx, baseY + t.heightM * crownBaseFrac, t.wz);
      _scale.set(t.widthM, crownH, t.widthM);
      _m4.compose(_pos, _quat, _scale);

      let targetMats: number[];
      let targetInfo: number[];
      let targetSnow: number[];
      switch (t.species) {
        case SPECIES_CONIFER:
          targetMats = conifers;
          targetInfo = coniferInfo;
          targetSnow = coniferSnow;
          break;
        case SPECIES_BROADLEAF:
          targetMats = broads;
          targetInfo = broadInfo;
          targetSnow = broadSnow;
          break;
        case SPECIES_BIRCH:
          targetMats = birches;
          targetInfo = birchInfo;
          targetSnow = birchSnow;
          break;
        case SPECIES_PINE:
          targetMats = pines;
          targetInfo = pineInfo;
          targetSnow = pineSnow;
          break;
        case SPECIES_WILLOW:
          targetMats = willows;
          targetInfo = willowInfo;
          targetSnow = willowSnow;
          break;
        case SPECIES_AUTUMN_BROADLEAF:
          targetMats = autumns;
          targetInfo = autumnInfo;
          targetSnow = autumnSnow;
          break;
        case SPECIES_DEAD_TREE:
          targetMats = deadTrees;
          targetInfo = deadInfo;
          targetSnow = deadSnow;
          break;
        case SPECIES_MTN_SPRUCE_NARROW:
          targetMats = mtnSpruceNarrow;
          targetInfo = mtnSpruceNarrowInfo;
          targetSnow = mtnSpruceNarrowSnow;
          break;
        case SPECIES_MTN_SPRUCE_FULL:
          targetMats = mtnSpruceFull;
          targetInfo = mtnSpruceFullInfo;
          targetSnow = mtnSpruceFullSnow;
          break;
        case SPECIES_MTN_FIR:
          targetMats = mtnFir;
          targetInfo = mtnFirInfo;
          targetSnow = mtnFirSnow;
          break;
        case SPECIES_MTN_PINE:
          targetMats = mtnPine;
          targetInfo = mtnPineInfo;
          targetSnow = mtnPineSnow;
          break;
        case SPECIES_MTN_SAPLING:
          targetMats = mtnSapling;
          targetInfo = mtnSaplingInfo;
          targetSnow = mtnSaplingSnow;
          break;
        case SPECIES_MTN_DEAD_CONIFER:
          targetMats = mtnDeadConifer;
          targetInfo = mtnDeadConiferInfo;
          targetSnow = mtnDeadConiferSnow;
          break;
        case SPECIES_BEECH:
          targetMats = beeches;
          targetInfo = beechInfo;
          targetSnow = beechSnow;
          break;
        case SPECIES_ASPEN:
          targetMats = aspens;
          targetInfo = aspenInfo;
          targetSnow = aspenSnow;
          break;
        case SPECIES_MAPLE:
          targetMats = maples;
          targetInfo = mapleInfo;
          targetSnow = mapleSnow;
          break;
        case SPECIES_LARCH:
          targetMats = larches;
          targetInfo = larchInfo;
          targetSnow = larchSnow;
          break;
        case SPECIES_ALDER:
          targetMats = alders;
          targetInfo = alderInfo;
          targetSnow = alderSnow;
          break;
        case SPECIES_OLD_OAK:
          targetMats = oldOaks;
          targetInfo = oldOakInfo;
          targetSnow = oldOakSnow;
          break;
        case SPECIES_HOLM_OAK:
          targetMats = holmOaks;
          targetInfo = holmOakInfo;
          targetSnow = holmOakSnow;
          break;
        case SPECIES_CORK_OAK:
          targetMats = corkOaks;
          targetInfo = corkOakInfo;
          targetSnow = corkOakSnow;
          break;
        case SPECIES_ALEPPO_PINE:
          targetMats = aleppoPines;
          targetInfo = aleppoPineInfo;
          targetSnow = aleppoPineSnow;
          break;
        case SPECIES_UMBRELLA_PINE:
          targetMats = umbrellaPines;
          targetInfo = umbrellaPineInfo;
          targetSnow = umbrellaPineSnow;
          break;
        case SPECIES_CYPRESS:
          targetMats = cypresses;
          targetInfo = cypressInfo;
          targetSnow = cypressSnow;
          break;
        case SPECIES_OLIVE_TREE:
          targetMats = oliveTrees;
          targetInfo = oliveTreeInfo;
          targetSnow = oliveTreeSnow;
          break;
        case SPECIES_ORANGE_TREE:
          targetMats = orangeTrees;
          targetInfo = orangeTreeInfo;
          targetSnow = orangeTreeSnow;
          break;
        case SPECIES_DATE_PALM:
          targetMats = datePalms;
          targetInfo = datePalmInfo;
          targetSnow = datePalmSnow;
          break;
        case SPECIES_FAN_PALM:
          targetMats = fanPalms;
          targetInfo = fanPalmInfo;
          targetSnow = fanPalmSnow;
          break;
        case SPECIES_ACACIA: {
          const savRoll = (((id * 1664525 + 1013904223) >>> 0) / 4294967296);
          const wDist = this.waterDistAtFn ? this.waterDistAtFn(t.wx, t.wz) : Infinity;
          const savSub = pickSavannaSubSpeciesFromAcacia(savRoll, wDist);
          if (savSub !== 'acacia') {
            const subH = t.heightM * savannaSubSpeciesHeightMult(savSub);
            const subW = subH * savannaSubSpeciesWidthRatio(savSub);
            const subCrownH = subH * (1 - crownBaseFrac);
            _pos.set(t.wx, baseY + subH * crownBaseFrac, t.wz);
            _scale.set(subW, subCrownH, subW);
            _m4.compose(_pos, _quat, _scale);
          }
          if (savSub === 'whistlingThorn') {
            targetMats = whistlingThorns;
            targetInfo = whistlingThornInfo;
            targetSnow = whistlingThornSnow;
          } else if (savSub === 'candelabraEuphorbia') {
            targetMats = candelabraEuphorbias;
            targetInfo = candelabraEuphorbiaInfo;
            targetSnow = candelabraEuphorbiaSnow;
          } else if (savSub === 'sausageTree') {
            targetMats = sausageTrees;
            targetInfo = sausageTreeInfo;
            targetSnow = sausageTreeSnow;
          } else if (savSub === 'feverTree') {
            targetMats = feverTrees;
            targetInfo = feverTreeInfo;
            targetSnow = feverTreeSnow;
          } else {
            targetMats = acacias;
            targetInfo = acaciaInfo;
            targetSnow = acaciaSnow;
          }
          break;
        }
        case SPECIES_BAOBAB:
          targetMats = baobabs;
          targetInfo = baobabInfo;
          targetSnow = baobabSnow;
          break;
        case SPECIES_CANOPY_TREE:
          targetMats = canopyTrees;
          targetInfo = canopyTreeInfo;
          targetSnow = canopyTreeSnow;
          break;
        case SPECIES_JUNGLE_PALM:
          targetMats = junglePalms;
          targetInfo = junglePalmInfo;
          targetSnow = junglePalmSnow;
          break;
        case SPECIES_WESTERN_HEMLOCK:
          targetMats = westernHemlocks;
          targetInfo = westernHemlockInfo;
          targetSnow = westernHemlockSnow;
          break;
        case SPECIES_DOUGLAS_FIR:
          targetMats = douglasFirs;
          targetInfo = douglasFirInfo;
          targetSnow = douglasFirSnow;
          break;
        case SPECIES_SITKA_SPRUCE:
          targetMats = sitkaSpruces;
          targetInfo = sitkaSpruceInfo;
          targetSnow = sitkaSpruceSnow;
          break;
        case SPECIES_WESTERN_REDCEDAR:
          targetMats = westernRedcedars;
          targetInfo = westernRedcedarInfo;
          targetSnow = westernRedcedarSnow;
          break;
        case SPECIES_RED_ALDER:
          targetMats = redAlders;
          targetInfo = redAlderInfo;
          targetSnow = redAlderSnow;
          break;
        case SPECIES_SIBERIAN_SPRUCE:
          targetMats = siberianSpruces;
          targetInfo = siberianSpruceInfo;
          targetSnow = siberianSpruceSnow;
          break;
        default:
          targetMats = dwarves;
          targetInfo = dwarfInfo;
          targetSnow = dwarfSnow;
          break;
      }
      for (let k = 0; k < 16; k++) targetMats.push(_m4.elements[k]);
      targetInfo.push(0, 0, t.visual.hueShift, t.visual.brightnessMult);
      targetSnow.push(snowFrost);

      // Collision cylinder & torch-placement metadata preserved without rendering 3D trunk meshes
      if (t.species !== SPECIES_DWARF_PINE && t.trunkRadiusM > 0) {
        const trunkH = t.heightM * (t.species === SPECIES_CONIFER ? 0.68 : t.species === SPECIES_PINE ? 0.62 : 0.60);
        trunksColl.push({ x: t.wx, z: t.wz, radius: t.trunkRadiusM });
        torchTrees.push({ id: t.id, x: t.wx, baseY, z: t.wz, heightM: trunkH, radiusM: t.trunkRadiusM });
      }

      if (t.species !== SPECIES_DEAD_TREE && t.species !== SPECIES_MTN_DEAD_CONIFER && casters.length < 20) {
        casters.push({ x: t.wx, y: t.wy, z: t.wz, radius: clamp(t.widthM * 0.42, 1.8, 5.4) });
      }

      // Tier 2: exact same tree as ONE camera-facing billboard (identical anchor, height, width, species sprite + ID tint + snow frost)
      _pos.set(t.wx, baseY, t.wz);
      _quat.identity();
      _scale.set(t.widthM, t.heightM, t.widthM);
      _m4.compose(_pos, _quat, _scale);
      for (let k = 0; k < 16; k++) bbMats.push(_m4.elements[k]);
      bbInfo.push(
        t.visual.variantIndex,
        speciesToBillboardRow(t.species),
        t.visual.hueShift,
        t.visual.brightnessMult,
      );
      bbSnow.push(snowFrost);

      activeTrees++;
    }

    if (activeTrees === 0) return null;

    // Tier 3: 16 m uneven-ridgeline block impostors built strictly from active member baked trees
    const blocks = buildImpostorBlocksForCell(cell, cellSizeM, seed, heightAt, this.removedIds);
    const impMats = s.impMats; impMats.length = 0;
    const impInfo = s.impInfo; impInfo.length = 0;
    const impCols = s.impCols; impCols.length = 0;
    const impShapes = s.impShapes; impShapes.length = 0;
    const impSnow = s.impSnow; impSnow.length = 0;

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const baseY = b.wy - TREE_ROOT_SINK_M;
      if (baseY < minY) minY = baseY;
      if (baseY + b.heightM > maxY) maxY = baseY + b.heightM;
      _pos.set(b.wx, baseY, b.wz);
      _quat.identity();
      _scale.set(b.widthM, b.heightM, b.widthM);
      _m4.compose(_pos, _quat, _scale);
      for (let k = 0; k < 16; k++) impMats.push(_m4.elements[k]);

      const canopyRow = isMtnConiferSpecies(b.species)
        ? 3
        : isConiferLikeSpecies(b.species)
          ? 0
          : isBroadleafLikeSpecies(b.species)
            ? 1
            : 2;
      const variantCol = Math.min(IMPOSTOR_ATLAS_COLS - 1, Math.floor(b.outlineSeed * IMPOSTOR_ATLAS_COLS));
      impInfo.push(variantCol, canopyRow, b.hueShift, b.brightMult);
      impCols.push(b.r, b.g, b.b, b.outlineSeed);
      impShapes.push(b.coniferFrac, b.heightSpread);
      let bFrost = 0;
      if (this.snowEnabled) {
        bFrost = evaluateSnowAt({
          wx: b.wx,
          wz: b.wz,
          elevM: b.wy,
          slopeDeg: 10,
          ridgeCurv: 0,
          northFacing: 0,
          baseSnowLineM: this.snowLineM,
          enabled: true,
          seed: this.snowSeed,
        }).vegetationFrost;
      }
      impSnow.push(bFrost);
    }

    const centerX = (cell.cx + 0.5) * cellSizeM;
    const centerZ = (cell.cz + 0.5) * cellSizeM;
    const centerY = (minY + maxY) * 0.5;
    const radius = Math.hypot(cellSizeM * 0.72, (maxY - minY) * 0.5) + 12;

    return {
      key: treeCellKey(cell.cx, cell.cz),
      cx: cell.cx,
      cz: cell.cz,
      centerX,
      centerY,
      centerZ,
      radius,
      lastTier: prevTier ?? 'impostor',
      conifers: new Float32Array(conifers),
      coniferInfo: new Float32Array(coniferInfo),
      coniferSnow: new Float32Array(coniferSnow),
      broads: new Float32Array(broads),
      broadInfo: new Float32Array(broadInfo),
      broadSnow: new Float32Array(broadSnow),
      birches: new Float32Array(birches),
      birchInfo: new Float32Array(birchInfo),
      birchSnow: new Float32Array(birchSnow),
      dwarves: new Float32Array(dwarves),
      dwarfInfo: new Float32Array(dwarfInfo),
      dwarfSnow: new Float32Array(dwarfSnow),
      pines: new Float32Array(pines),
      pineInfo: new Float32Array(pineInfo),
      pineSnow: new Float32Array(pineSnow),
      willows: new Float32Array(willows),
      willowInfo: new Float32Array(willowInfo),
      willowSnow: new Float32Array(willowSnow),
      autumns: new Float32Array(autumns),
      autumnInfo: new Float32Array(autumnInfo),
      autumnSnow: new Float32Array(autumnSnow),
      deadTrees: new Float32Array(deadTrees),
      deadInfo: new Float32Array(deadInfo),
      deadSnow: new Float32Array(deadSnow),
      mtnSpruceNarrow: new Float32Array(mtnSpruceNarrow),
      mtnSpruceNarrowInfo: new Float32Array(mtnSpruceNarrowInfo),
      mtnSpruceNarrowSnow: new Float32Array(mtnSpruceNarrowSnow),
      mtnSpruceFull: new Float32Array(mtnSpruceFull),
      mtnSpruceFullInfo: new Float32Array(mtnSpruceFullInfo),
      mtnSpruceFullSnow: new Float32Array(mtnSpruceFullSnow),
      mtnFir: new Float32Array(mtnFir),
      mtnFirInfo: new Float32Array(mtnFirInfo),
      mtnFirSnow: new Float32Array(mtnFirSnow),
      mtnPine: new Float32Array(mtnPine),
      mtnPineInfo: new Float32Array(mtnPineInfo),
      mtnPineSnow: new Float32Array(mtnPineSnow),
      mtnSapling: new Float32Array(mtnSapling),
      mtnSaplingInfo: new Float32Array(mtnSaplingInfo),
      mtnSaplingSnow: new Float32Array(mtnSaplingSnow),
      mtnDeadConifer: new Float32Array(mtnDeadConifer),
      mtnDeadConiferInfo: new Float32Array(mtnDeadConiferInfo),
      mtnDeadConiferSnow: new Float32Array(mtnDeadConiferSnow),
      beeches: new Float32Array(beeches),
      beechInfo: new Float32Array(beechInfo),
      beechSnow: new Float32Array(beechSnow),
      aspens: new Float32Array(aspens),
      aspenInfo: new Float32Array(aspenInfo),
      aspenSnow: new Float32Array(aspenSnow),
      maples: new Float32Array(maples),
      mapleInfo: new Float32Array(mapleInfo),
      mapleSnow: new Float32Array(mapleSnow),
      larches: new Float32Array(larches),
      larchInfo: new Float32Array(larchInfo),
      larchSnow: new Float32Array(larchSnow),
      alders: new Float32Array(alders),
      alderInfo: new Float32Array(alderInfo),
      alderSnow: new Float32Array(alderSnow),
      oldOaks: new Float32Array(oldOaks),
      oldOakInfo: new Float32Array(oldOakInfo),
      oldOakSnow: new Float32Array(oldOakSnow),
      holmOaks: new Float32Array(holmOaks),
      holmOakInfo: new Float32Array(holmOakInfo),
      holmOakSnow: new Float32Array(holmOakSnow),
      corkOaks: new Float32Array(corkOaks),
      corkOakInfo: new Float32Array(corkOakInfo),
      corkOakSnow: new Float32Array(corkOakSnow),
      aleppoPines: new Float32Array(aleppoPines),
      aleppoPineInfo: new Float32Array(aleppoPineInfo),
      aleppoPineSnow: new Float32Array(aleppoPineSnow),
      umbrellaPines: new Float32Array(umbrellaPines),
      umbrellaPineInfo: new Float32Array(umbrellaPineInfo),
      umbrellaPineSnow: new Float32Array(umbrellaPineSnow),
      cypresses: new Float32Array(cypresses),
      cypressInfo: new Float32Array(cypressInfo),
      cypressSnow: new Float32Array(cypressSnow),
      oliveTrees: new Float32Array(oliveTrees),
      oliveTreeInfo: new Float32Array(oliveTreeInfo),
      oliveTreeSnow: new Float32Array(oliveTreeSnow),
      orangeTrees: new Float32Array(orangeTrees),
      orangeTreeInfo: new Float32Array(orangeTreeInfo),
      orangeTreeSnow: new Float32Array(orangeTreeSnow),
      datePalms: new Float32Array(datePalms),
      datePalmInfo: new Float32Array(datePalmInfo),
      datePalmSnow: new Float32Array(datePalmSnow),
      fanPalms: new Float32Array(fanPalms),
      fanPalmInfo: new Float32Array(fanPalmInfo),
      fanPalmSnow: new Float32Array(fanPalmSnow),
      acacias: new Float32Array(acacias),
      acaciaInfo: new Float32Array(acaciaInfo),
      acaciaSnow: new Float32Array(acaciaSnow),
      whistlingThorns: new Float32Array(whistlingThorns),
      whistlingThornInfo: new Float32Array(whistlingThornInfo),
      whistlingThornSnow: new Float32Array(whistlingThornSnow),
      candelabraEuphorbias: new Float32Array(candelabraEuphorbias),
      candelabraEuphorbiaInfo: new Float32Array(candelabraEuphorbiaInfo),
      candelabraEuphorbiaSnow: new Float32Array(candelabraEuphorbiaSnow),
      sausageTrees: new Float32Array(sausageTrees),
      sausageTreeInfo: new Float32Array(sausageTreeInfo),
      sausageTreeSnow: new Float32Array(sausageTreeSnow),
      feverTrees: new Float32Array(feverTrees),
      feverTreeInfo: new Float32Array(feverTreeInfo),
      feverTreeSnow: new Float32Array(feverTreeSnow),
      baobabs: new Float32Array(baobabs),
      baobabInfo: new Float32Array(baobabInfo),
      baobabSnow: new Float32Array(baobabSnow),
      canopyTrees: new Float32Array(canopyTrees),
      canopyTreeInfo: new Float32Array(canopyTreeInfo),
      canopyTreeSnow: new Float32Array(canopyTreeSnow),
      junglePalms: new Float32Array(junglePalms),
      junglePalmInfo: new Float32Array(junglePalmInfo),
      junglePalmSnow: new Float32Array(junglePalmSnow),
      westernHemlocks: new Float32Array(westernHemlocks),
      westernHemlockInfo: new Float32Array(westernHemlockInfo),
      westernHemlockSnow: new Float32Array(westernHemlockSnow),
      douglasFirs: new Float32Array(douglasFirs),
      douglasFirInfo: new Float32Array(douglasFirInfo),
      douglasFirSnow: new Float32Array(douglasFirSnow),
      sitkaSpruces: new Float32Array(sitkaSpruces),
      sitkaSpruceInfo: new Float32Array(sitkaSpruceInfo),
      sitkaSpruceSnow: new Float32Array(sitkaSpruceSnow),
      westernRedcedars: new Float32Array(westernRedcedars),
      westernRedcedarInfo: new Float32Array(westernRedcedarInfo),
      westernRedcedarSnow: new Float32Array(westernRedcedarSnow),
      redAlders: new Float32Array(redAlders),
      redAlderInfo: new Float32Array(redAlderInfo),
      redAlderSnow: new Float32Array(redAlderSnow),
      siberianSpruces: new Float32Array(siberianSpruces),
      siberianSpruceInfo: new Float32Array(siberianSpruceInfo),
      siberianSpruceSnow: new Float32Array(siberianSpruceSnow),
      billboardMats: new Float32Array(bbMats),
      billboardInfo: new Float32Array(bbInfo),
      billboardSnow: new Float32Array(bbSnow),
      impostorMats: new Float32Array(impMats),
      impostorInfo: new Float32Array(impInfo),
      impostorCols: new Float32Array(impCols),
      impostorShapes: new Float32Array(impShapes),
      impostorSnow: new Float32Array(impSnow),
      trunksColl,
      torchTrees,
      casters,
      treeCount: activeTrees,
      impostorCount: blocks.length,
      blocks,
    };
  }

  private scanPrefetchCells(px: number, pz: number): void {
    const data = this.bakedData;
    if (!data) return;
    const cellSizeM = data.cellSizeM;
    const viewEnd = this.getEffectiveViewEnd();
    const prefetchR = viewEnd + TREE_PREFETCH_MARGIN_M;
    const evictR = prefetchR + TREE_CELL_M * 3;

    // Evict far cells far beyond prefetch ring
    for (const [k, c] of this.builtCells.entries()) {
      if (Math.hypot(c.centerX - px, c.centerZ - pz) > evictR) {
        this.builtCells.delete(k);
        this.packDirty = true;
      }
    }

    // Recompute distSq for already-queued cells relative to the current player position
    // so cells near a teleport destination are never stuck behind stale queue priorities.
    const evictSq = evictR * evictR;
    let writeIdx = 0;
    for (let i = 0; i < this.buildQueue.length; i++) {
      const item = this.buildQueue[i];
      const cx = (item.cell.cx + 0.5) * cellSizeM;
      const cz = (item.cell.cz + 0.5) * cellSizeM;
      const dSq = (cx - px) * (cx - px) + (cz - pz) * (cz - pz);
      if (dSq > evictSq) {
        this.buildQueuedKeys.delete(item.key);
        continue;
      }
      item.distSq = dSq;
      this.buildQueue[writeIdx++] = item;
    }
    this.buildQueue.length = writeIdx;

    const gx0 = Math.floor((px - prefetchR) / cellSizeM);
    const gx1 = Math.floor((px + prefetchR) / cellSizeM);
    const gz0 = Math.floor((pz - prefetchR) / cellSizeM);
    const gz1 = Math.floor((pz + prefetchR) / cellSizeM);

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const k = treeCellKey(gx, gz);
        if (this.builtCells.has(k) || this.buildQueuedKeys.has(k)) continue;
        const raw = this.cellMap.get(k);
        if (!raw) continue;
        const cx = (gx + 0.5) * cellSizeM;
        const cz = (gz + 0.5) * cellSizeM;
        const dSq = (cx - px) * (cx - px) + (cz - pz) * (cz - pz);
        this.buildQueuedKeys.add(k);
        this.buildQueue.push({ key: k, cell: raw, distSq: dSq });
      }
    }

    this.buildQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private pumpBuilds(budgetMs = 6.0): void {
    if (this.buildQueue.length === 0) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let built = 0;
    while (this.buildQueue.length > 0) {
      const next = this.buildQueue.shift()!;
      this.buildQueuedKeys.delete(next.key);
      const cell = this.buildCell(next.cell);
      if (cell) {
        this.builtCells.set(next.key, cell);
        this.packDirty = true;
      }
      built++;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (built >= 1 && now - t0 >= budgetMs) break;
    }
  }

  /** Pre-builds nearby cells synchronously right after spawn/teleport/options change so zero near cells lag behind. */
  warmAround(px: number, pz: number, radiusM?: number): void {
    if (!this.bakedData) return;
    this.syncTierUniforms();
    this.lastPlayerX = px;
    this.lastPlayerZ = pz;
    const effectiveRadius = Math.max(radiusM ?? 0, this.getEffectiveBillboardEnd() + TREE_CELL_M * 1.5);
    this.scanPrefetchCells(px, pz);
    const maxSq = effectiveRadius * effectiveRadius;
    const deferred: typeof this.buildQueue = [];
    while (this.buildQueue.length > 0) {
      const next = this.buildQueue.shift()!;
      this.buildQueuedKeys.delete(next.key);
      if (next.distSq <= maxSq) {
        const cell = this.buildCell(next.cell);
        if (cell) this.builtCells.set(next.key, cell);
      } else {
        this.buildQueuedKeys.add(next.key);
        deferred.push(next);
      }
    }
    this.buildQueue = deferred;
    this.lastScanX = px;
    this.lastScanZ = pz;
    this.lastPackX = Infinity;
    this.packDirty = true;
  }

  private packVisible(camera: THREE.Camera, px: number, pz: number, forcePack = false): void {
    camera.updateMatrixWorld();
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreen);

    const nearEnd = this.getEffectiveNearEnd();
    const billboardEnd = this.getEffectiveBillboardEnd();
    const viewEnd = this.getEffectiveViewEnd();
    const halfDiag = TREE_CELL_M * 0.72;
    const crossPad = Math.max(TREE_FADE_HALF_M, 48) + TREE_HYSTERESIS_M + 4;

    const toPack = this.packScratch;
    toPack.length = 0;
    let cellSig = '';

    for (const c of this.builtCells.values()) {
      const dx = c.centerX - px;
      const dz = c.centerZ - pz;
      const centerDist = Math.hypot(dx, dz);
      const minD = Math.max(0, centerDist - halfDiag);
      const maxD = centerDist + halfDiag;

      if (minD > viewEnd + crossPad) continue;

      if (minD > 90) {
        _sphere.set(_pos.set(c.centerX, c.centerY, c.centerZ), c.radius);
        if (!_frustum.intersectsSphere(_sphere)) continue;
      }

      // Update hysteresis state for this cell
      c.lastTier = resolveTreeTierWithHysteresis(
        centerDist,
        c.lastTier,
        nearEnd,
        billboardEnd,
        TREE_HYSTERESIS_M,
      );

      // Overlap across Bayer cross-fade zones guarantees complementary seamless pixels
      const wantT1 = minD <= nearEnd + crossPad;
      const wantT2 = maxD >= nearEnd - crossPad && minD <= billboardEnd + crossPad;
      const wantT3 = maxD >= billboardEnd - crossPad && minD <= viewEnd + crossPad;
      if (!wantT1 && !wantT2 && !wantT3) continue;
      toPack.push({ cell: c, wantT1, wantT2, wantT3 });
      cellSig += `|${c.key}:${(wantT1 ? 1 : 0) | (wantT2 ? 2 : 0) | (wantT3 ? 4 : 0)}`;
    }

    if (!forcePack && cellSig === this.lastPackedCellSig) return;
    this.lastPackedCellSig = cellSig;

    this.resetBucket(this.t1Conifers);
    this.resetBucket(this.t1Broads);
    this.resetBucket(this.t1Birches);
    this.resetBucket(this.t1Dwarves);
    this.resetBucket(this.t1Pines);
    this.resetBucket(this.t1Willows);
    this.resetBucket(this.t1Autumns);
    this.resetBucket(this.t1DeadTrees);
    this.resetBucket(this.t1MtnSpruceNarrow);
    this.resetBucket(this.t1MtnSpruceFull);
    this.resetBucket(this.t1MtnFir);
    this.resetBucket(this.t1MtnPine);
    this.resetBucket(this.t1MtnSapling);
    this.resetBucket(this.t1MtnDeadConifer);
    this.resetBucket(this.t1Beeches);
    this.resetBucket(this.t1Aspens);
    this.resetBucket(this.t1Maples);
    this.resetBucket(this.t1Larches);
    this.resetBucket(this.t1Alders);
    this.resetBucket(this.t1OldOaks);
    this.resetBucket(this.t1HolmOaks);
    this.resetBucket(this.t1CorkOaks);
    this.resetBucket(this.t1AleppoPines);
    this.resetBucket(this.t1UmbrellaPines);
    this.resetBucket(this.t1Cypresses);
    this.resetBucket(this.t1OliveTrees);
    this.resetBucket(this.t1OrangeTrees);
    this.resetBucket(this.t1DatePalms);
    this.resetBucket(this.t1FanPalms);
    this.resetBucket(this.t1Acacias);
    this.resetBucket(this.t1WhistlingThorns);
    this.resetBucket(this.t1CandelabraEuphorbias);
    this.resetBucket(this.t1SausageTrees);
    this.resetBucket(this.t1FeverTrees);
    this.resetBucket(this.t1Baobabs);
    this.resetBucket(this.t1CanopyTrees);
    this.resetBucket(this.t1JunglePalms);
    this.resetBucket(this.t1WesternHemlocks);
    this.resetBucket(this.t1DouglasFirs);
    this.resetBucket(this.t1SitkaSpruces);
    this.resetBucket(this.t1WesternRedcedars);
    this.resetBucket(this.t1RedAlders);
    this.resetBucket(this.t1SiberianSpruces);
    this.resetBucket(this.t2Billboards);
    this.resetBucket(this.t3Impostors);

    let fullTrees = 0;
    let billboards = 0;
    let impostorBlocks = 0;

    for (let i = 0; i < toPack.length; i++) {
      const { cell: c, wantT1, wantT2, wantT3 } = toPack[i];

      if (wantT1) {
        this.appendBucketData(this.t1Conifers, c.conifers, c.coniferInfo, undefined, undefined, c.coniferSnow);
        this.appendBucketData(this.t1Broads, c.broads, c.broadInfo, undefined, undefined, c.broadSnow);
        this.appendBucketData(this.t1Birches, c.birches, c.birchInfo, undefined, undefined, c.birchSnow);
        this.appendBucketData(this.t1Dwarves, c.dwarves, c.dwarfInfo, undefined, undefined, c.dwarfSnow);
        this.appendBucketData(this.t1Pines, c.pines, c.pineInfo, undefined, undefined, c.pineSnow);
        this.appendBucketData(this.t1Willows, c.willows, c.willowInfo, undefined, undefined, c.willowSnow);
        this.appendBucketData(this.t1Autumns, c.autumns, c.autumnInfo, undefined, undefined, c.autumnSnow);
        this.appendBucketData(this.t1DeadTrees, c.deadTrees, c.deadInfo, undefined, undefined, c.deadSnow);
        this.appendBucketData(this.t1MtnSpruceNarrow, c.mtnSpruceNarrow, c.mtnSpruceNarrowInfo, undefined, undefined, c.mtnSpruceNarrowSnow);
        this.appendBucketData(this.t1MtnSpruceFull, c.mtnSpruceFull, c.mtnSpruceFullInfo, undefined, undefined, c.mtnSpruceFullSnow);
        this.appendBucketData(this.t1MtnFir, c.mtnFir, c.mtnFirInfo, undefined, undefined, c.mtnFirSnow);
        this.appendBucketData(this.t1MtnPine, c.mtnPine, c.mtnPineInfo, undefined, undefined, c.mtnPineSnow);
        this.appendBucketData(this.t1MtnSapling, c.mtnSapling, c.mtnSaplingInfo, undefined, undefined, c.mtnSaplingSnow);
        this.appendBucketData(this.t1MtnDeadConifer, c.mtnDeadConifer, c.mtnDeadConiferInfo, undefined, undefined, c.mtnDeadConiferSnow);
        this.appendBucketData(this.t1Beeches, c.beeches, c.beechInfo, undefined, undefined, c.beechSnow);
        this.appendBucketData(this.t1Aspens, c.aspens, c.aspenInfo, undefined, undefined, c.aspenSnow);
        this.appendBucketData(this.t1Maples, c.maples, c.mapleInfo, undefined, undefined, c.mapleSnow);
        this.appendBucketData(this.t1Larches, c.larches, c.larchInfo, undefined, undefined, c.larchSnow);
        this.appendBucketData(this.t1Alders, c.alders, c.alderInfo, undefined, undefined, c.alderSnow);
        this.appendBucketData(this.t1OldOaks, c.oldOaks, c.oldOakInfo, undefined, undefined, c.oldOakSnow);
        this.appendBucketData(this.t1HolmOaks, c.holmOaks, c.holmOakInfo, undefined, undefined, c.holmOakSnow);
        this.appendBucketData(this.t1CorkOaks, c.corkOaks, c.corkOakInfo, undefined, undefined, c.corkOakSnow);
        this.appendBucketData(this.t1AleppoPines, c.aleppoPines, c.aleppoPineInfo, undefined, undefined, c.aleppoPineSnow);
        this.appendBucketData(this.t1UmbrellaPines, c.umbrellaPines, c.umbrellaPineInfo, undefined, undefined, c.umbrellaPineSnow);
        this.appendBucketData(this.t1Cypresses, c.cypresses, c.cypressInfo, undefined, undefined, c.cypressSnow);
        this.appendBucketData(this.t1OliveTrees, c.oliveTrees, c.oliveTreeInfo, undefined, undefined, c.oliveTreeSnow);
        this.appendBucketData(this.t1OrangeTrees, c.orangeTrees, c.orangeTreeInfo, undefined, undefined, c.orangeTreeSnow);
        this.appendBucketData(this.t1DatePalms, c.datePalms, c.datePalmInfo, undefined, undefined, c.datePalmSnow);
        this.appendBucketData(this.t1FanPalms, c.fanPalms, c.fanPalmInfo, undefined, undefined, c.fanPalmSnow);
        this.appendBucketData(this.t1Acacias, c.acacias, c.acaciaInfo, undefined, undefined, c.acaciaSnow);
        this.appendBucketData(this.t1WhistlingThorns, c.whistlingThorns, c.whistlingThornInfo, undefined, undefined, c.whistlingThornSnow);
        this.appendBucketData(this.t1CandelabraEuphorbias, c.candelabraEuphorbias, c.candelabraEuphorbiaInfo, undefined, undefined, c.candelabraEuphorbiaSnow);
        this.appendBucketData(this.t1SausageTrees, c.sausageTrees, c.sausageTreeInfo, undefined, undefined, c.sausageTreeSnow);
        this.appendBucketData(this.t1FeverTrees, c.feverTrees, c.feverTreeInfo, undefined, undefined, c.feverTreeSnow);
        this.appendBucketData(this.t1Baobabs, c.baobabs, c.baobabInfo, undefined, undefined, c.baobabSnow);
        this.appendBucketData(this.t1CanopyTrees, c.canopyTrees, c.canopyTreeInfo, undefined, undefined, c.canopyTreeSnow);
        this.appendBucketData(this.t1JunglePalms, c.junglePalms, c.junglePalmInfo, undefined, undefined, c.junglePalmSnow);
        this.appendBucketData(this.t1WesternHemlocks, c.westernHemlocks, c.westernHemlockInfo, undefined, undefined, c.westernHemlockSnow);
        this.appendBucketData(this.t1DouglasFirs, c.douglasFirs, c.douglasFirInfo, undefined, undefined, c.douglasFirSnow);
        this.appendBucketData(this.t1SitkaSpruces, c.sitkaSpruces, c.sitkaSpruceInfo, undefined, undefined, c.sitkaSpruceSnow);
        this.appendBucketData(this.t1WesternRedcedars, c.westernRedcedars, c.westernRedcedarInfo, undefined, undefined, c.westernRedcedarSnow);
        this.appendBucketData(this.t1RedAlders, c.redAlders, c.redAlderInfo, undefined, undefined, c.redAlderSnow);
        this.appendBucketData(this.t1SiberianSpruces, c.siberianSpruces, c.siberianSpruceInfo, undefined, undefined, c.siberianSpruceSnow);
        fullTrees += c.treeCount;
      }
      if (wantT2) {
        this.appendBucketData(this.t2Billboards, c.billboardMats, c.billboardInfo, undefined, undefined, c.billboardSnow);
        billboards += c.treeCount;
      }
      if (wantT3) {
        this.appendBucketData(
          this.t3Impostors,
          c.impostorMats,
          c.impostorInfo,
          c.impostorCols,
          c.impostorShapes,
          c.impostorSnow,
        );
        impostorBlocks += c.impostorCount;
      }
    }

    this.finalizeBucket(this.t1Conifers);
    this.finalizeBucket(this.t1Broads);
    this.finalizeBucket(this.t1Birches);
    this.finalizeBucket(this.t1Dwarves);
    this.finalizeBucket(this.t1Pines);
    this.finalizeBucket(this.t1Willows);
    this.finalizeBucket(this.t1Autumns);
    this.finalizeBucket(this.t1DeadTrees);
    this.finalizeBucket(this.t1MtnSpruceNarrow);
    this.finalizeBucket(this.t1MtnSpruceFull);
    this.finalizeBucket(this.t1MtnFir);
    this.finalizeBucket(this.t1MtnPine);
    this.finalizeBucket(this.t1MtnSapling);
    this.finalizeBucket(this.t1MtnDeadConifer);
    this.finalizeBucket(this.t1Beeches);
    this.finalizeBucket(this.t1Aspens);
    this.finalizeBucket(this.t1Maples);
    this.finalizeBucket(this.t1Larches);
    this.finalizeBucket(this.t1Alders);
    this.finalizeBucket(this.t1OldOaks);
    this.finalizeBucket(this.t1HolmOaks);
    this.finalizeBucket(this.t1CorkOaks);
    this.finalizeBucket(this.t1AleppoPines);
    this.finalizeBucket(this.t1UmbrellaPines);
    this.finalizeBucket(this.t1Cypresses);
    this.finalizeBucket(this.t1OliveTrees);
    this.finalizeBucket(this.t1OrangeTrees);
    this.finalizeBucket(this.t1DatePalms);
    this.finalizeBucket(this.t1FanPalms);
    this.finalizeBucket(this.t1Acacias);
    this.finalizeBucket(this.t1WhistlingThorns);
    this.finalizeBucket(this.t1CandelabraEuphorbias);
    this.finalizeBucket(this.t1SausageTrees);
    this.finalizeBucket(this.t1FeverTrees);
    this.finalizeBucket(this.t1Baobabs);
    this.finalizeBucket(this.t1CanopyTrees);
    this.finalizeBucket(this.t1JunglePalms);
    this.finalizeBucket(this.t1WesternHemlocks);
    this.finalizeBucket(this.t1DouglasFirs);
    this.finalizeBucket(this.t1SitkaSpruces);
    this.finalizeBucket(this.t1WesternRedcedars);
    this.finalizeBucket(this.t1RedAlders);
    this.finalizeBucket(this.t1SiberianSpruces);
    this.finalizeBucket(this.t2Billboards);
    this.finalizeBucket(this.t3Impostors);

    this.activeCounts = { fullTrees, billboards, impostorBlocks };
  }

  update(
    elapsed: number,
    weather: WeatherState,
    camera: THREE.Camera,
    playerPos: THREE.Vector3,
    enabled: boolean,
  ): void {
    this.uniforms.uWindTime.value = elapsed;
    this.uniforms.uWindDir.value.set(weather.windDirX, weather.windDirZ);
    this.uniforms.uWindStrength.value = weather.windSpeed;
    this.uniforms.uWetness.value = weather.wetness;
    this.uniforms.uCameraPos.value.copy(camera.position);
    this.syncTierUniforms();

    if (!enabled || !this.bakedData) {
      this.group.visible = false;
      this.activeCounts = { fullTrees: 0, billboards: 0, impostorBlocks: 0 };
      return;
    }
    this.group.visible = true;

    const px = playerPos.x;
    const pz = playerPos.z;
    if (this.lastMoveTime >= 0 && Number.isFinite(this.lastPlayerX)) {
      const dt = elapsed - this.lastMoveTime;
      if (dt > 0.001 && dt < 1.0) {
        const instSpeed = Math.hypot(px - this.lastPlayerX, pz - this.lastPlayerZ) / dt;
        this.playerSpeedMps = this.playerSpeedMps * 0.72 + instSpeed * 0.28;
      }
    }
    this.lastMoveTime = elapsed;
    this.lastPlayerX = px;
    this.lastPlayerZ = pz;
    if (!Number.isFinite(this.lastScanX) || Math.hypot(px - this.lastScanX, pz - this.lastScanZ) > 40) {
      this.scanPrefetchCells(px, pz);
      this.lastScanX = px;
      this.lastScanZ = pz;
    }

    const buildBudgetMs = this.playerSpeedMps > 20 ? 2.6 : 4.2;
    this.pumpBuilds(buildBudgetMs);

    const yaw = camera.rotation.y;
    const pitch = camera.rotation.x;
    const camMoved = !Number.isFinite(this.lastPackX) ? Infinity : Math.hypot(px - this.lastPackX, pz - this.lastPackZ);
    const camTurned = Math.abs(yaw - this.lastPackYaw) + Math.abs(pitch - this.lastPackPitch);
    if (this.packDirty || camMoved > 5.0 || camTurned > 0.055) {
      this.packVisible(camera, px, pz, this.packDirty);
      this.packDirty = false;
      this.lastPackX = px;
      this.lastPackZ = pz;
      this.lastPackYaw = yaw;
      this.lastPackPitch = pitch;
    }
  }

  getCounts(): BakedTreeCounts {
    return this.activeCounts;
  }

  collectNearbyTrunks(px: number, pz: number, radiusM: number, out: TrunkCollider[]): void {
    if (!this.bakedData) return;
    const cellSizeM = this.bakedData.cellSizeM;
    const gx0 = Math.floor((px - radiusM) / cellSizeM);
    const gx1 = Math.floor((px + radiusM) / cellSizeM);
    const gz0 = Math.floor((pz - radiusM) / cellSizeM);
    const gz1 = Math.floor((pz + radiusM) / cellSizeM);
    const maxSq = radiusM * radiusM;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.builtCells.get(treeCellKey(gx, gz));
        if (!cell) continue;
        const list = cell.trunksColl;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          const dx = t.x - px;
          const dz = t.z - pz;
          if (dx * dx + dz * dz <= maxSq) out.push(t);
        }
      }
    }
  }

  /** Fast immutable check against baked tall trees (excludes SPECIES_DWARF_PINE & removed trees; no streaming race). */
  hasRealTreeNear(wx: number, wz: number, radiusM: number): boolean {
    if (!this.bakedData || this.cellMap.size === 0) return false;
    const cellSizeM = this.bakedData.cellSizeM;
    const gx0 = Math.floor((wx - radiusM) / cellSizeM);
    const gx1 = Math.floor((wx + radiusM) / cellSizeM);
    const gz0 = Math.floor((wz - radiusM) / cellSizeM);
    const gz1 = Math.floor((wz + radiusM) / cellSizeM);
    const maxSq = radiusM * radiusM;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.cellMap.get(treeCellKey(gx, gz));
        if (!cell) continue;
        const baseX = cell.cx * cellSizeM;
        const baseZ = cell.cz * cellSizeM;
        for (let i = 0; i < cell.count; i++) {
          if (cell.species[i] === SPECIES_DWARF_PINE) continue;
          if (this.removedIds.size > 0 && this.removedIds.has(cell.id[i])) continue;
          const tx = baseX + (cell.localX[i] / 65535) * cellSizeM;
          const tz = baseZ + (cell.localZ[i] / 65535) * cellSizeM;
          const dx = tx - wx;
          const dz = tz - wz;
          if (dx * dx + dz * dz <= maxSq) return true;
        }
      }
    }
    return false;
  }

  collectNearbyCasters(px: number, pz: number, maxDist: number, limit: number, out: BlobCaster[]): void {
    if (!this.bakedData) return;
    const cellSizeM = this.bakedData.cellSizeM;
    const gx0 = Math.floor((px - maxDist) / cellSizeM);
    const gx1 = Math.floor((px + maxDist) / cellSizeM);
    const gz0 = Math.floor((pz - maxDist) / cellSizeM);
    const gz1 = Math.floor((pz + maxDist) / cellSizeM);
    const maxSq = maxDist * maxDist;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.builtCells.get(treeCellKey(gx, gz));
        if (!cell) continue;
        const list = cell.casters;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          const dx = c.x - px;
          const dz = c.z - pz;
          if (dx * dx + dz * dz <= maxSq) {
            out.push(c);
            if (out.length >= limit) return;
          }
        }
      }
    }
  }

  /** Collects active baked tree trunk cylinders within radiusM (exact IDs for torch placement & removal refund). */
  collectNearbyTorchTrees(px: number, pz: number, radiusM: number, out: TorchTreeCollider[]): void {
    if (!this.bakedData) return;
    const cellSizeM = this.bakedData.cellSizeM;
    const gx0 = Math.floor((px - radiusM) / cellSizeM);
    const gx1 = Math.floor((px + radiusM) / cellSizeM);
    const gz0 = Math.floor((pz - radiusM) / cellSizeM);
    const gz1 = Math.floor((pz + radiusM) / cellSizeM);
    const maxSq = radiusM * radiusM;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.builtCells.get(treeCellKey(gx, gz));
        if (!cell) continue;
        const list = cell.torchTrees;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          const dx = t.x - px;
          const dz = t.z - pz;
          if (dx * dx + dz * dz <= maxSq) out.push(t);
        }
      }
    }
  }

  clear(): void {
    this.bakedData = null;
    this.cellMap.clear();
    this.builtCells.clear();
    this.removedIds.clear();
    this.buildQueue.length = 0;
    this.buildQueuedKeys.clear();
    this.lastPlayerX = Infinity;
    this.lastPlayerZ = Infinity;
    this.lastScanX = Infinity;
    this.lastPackX = Infinity;
    this.packDirty = true;
    this.activeCounts = { fullTrees: 0, billboards: 0, impostorBlocks: 0 };
    const buckets = [
      this.t1Conifers, this.t1Broads, this.t1Birches, this.t1Dwarves,
      this.t1Pines, this.t1Willows, this.t1Autumns, this.t1DeadTrees,
      this.t1MtnSpruceNarrow, this.t1MtnSpruceFull, this.t1MtnFir,
      this.t1MtnPine, this.t1MtnSapling, this.t1MtnDeadConifer,
      this.t1Beeches, this.t1Aspens, this.t1Maples,
      this.t1Larches, this.t1Alders, this.t1OldOaks,
      this.t1HolmOaks, this.t1CorkOaks, this.t1AleppoPines, this.t1UmbrellaPines, this.t1Cypresses,
      this.t1OliveTrees, this.t1OrangeTrees, this.t1DatePalms, this.t1FanPalms,
      this.t1Acacias, this.t1WhistlingThorns, this.t1CandelabraEuphorbias, this.t1SausageTrees, this.t1FeverTrees,
      this.t1Baobabs, this.t1CanopyTrees, this.t1JunglePalms,
      this.t1WesternHemlocks, this.t1DouglasFirs, this.t1SitkaSpruces,
      this.t1WesternRedcedars, this.t1RedAlders, this.t1SiberianSpruces,
      this.t2Billboards, this.t3Impostors,
    ];
    for (const b of buckets) {
      b.used = 0;
      b.mesh.count = 0;
    }
    this.group.visible = false;
  }

  dispose(): void {
    this.clear();
    const buckets = [
      this.t1Conifers, this.t1Broads, this.t1Birches, this.t1Dwarves,
      this.t1Pines, this.t1Willows, this.t1Autumns, this.t1DeadTrees,
      this.t1MtnSpruceNarrow, this.t1MtnSpruceFull, this.t1MtnFir,
      this.t1MtnPine, this.t1MtnSapling, this.t1MtnDeadConifer,
      this.t1Beeches, this.t1Aspens, this.t1Maples,
      this.t1Larches, this.t1Alders, this.t1OldOaks,
      this.t1HolmOaks, this.t1CorkOaks, this.t1AleppoPines, this.t1UmbrellaPines, this.t1Cypresses,
      this.t1OliveTrees, this.t1OrangeTrees, this.t1DatePalms, this.t1FanPalms,
      this.t1Acacias, this.t1WhistlingThorns, this.t1CandelabraEuphorbias, this.t1SausageTrees, this.t1FeverTrees,
      this.t1Baobabs, this.t1CanopyTrees, this.t1JunglePalms,
      this.t1WesternHemlocks, this.t1DouglasFirs, this.t1SitkaSpruces,
      this.t1WesternRedcedars, this.t1RedAlders, this.t1SiberianSpruces,
      this.t2Billboards, this.t3Impostors,
    ];
    for (const b of buckets) {
      this.group.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh.dispose();
    }
    this.cardGeo.dispose();
    this.billboardGeo.dispose();
    for (const m of this.mats) m.dispose();
    for (const dm of this.depthMats) dm.dispose();
    this.group.parent?.remove(this.group);
  }
}
