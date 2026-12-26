/**
 * Distance-based PSX VegetationSystem:
 * - Procedural undergrowth (bushes, ferns, grass, wildflowers, mushrooms, fallen logs) near the player
 * - For streamed real-world tiles only, also draws near individual crossed-plane billboard trees (no 3D trunk cylinders)
 * - For baked generated maps (`undergrowthOnly === true`), ALL trees come strictly from BakedTreeRenderer
 * - Separate random mid-band clumps have been removed so trees never double or pop across distances
 */

import * as THREE from 'three';
import type { AppConfig } from '../config';
import { clamp, lerp } from '../core/math';
import { hash2D } from '../core/noise';
import type { HeightSampler } from '../terrain/heightSampler';
import { BIOME_ROCK, BIOME_SAND, BIOME_WATER } from '../terrain/mapTypes';
import type { FoliageTextureSet } from '../textures/foliage';
import type { BlobCaster } from './blobShadows';
import type { TorchRockCollider, TorchStumpCollider } from './torchPlacement';
import {
  fitFallenLogToTerrain,
  generateCellInstances,
  sampleForestFieldUV,
  SPECIES_ALDER,
  SPECIES_ASPEN,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DEAD_TREE,
  SPECIES_DWARF_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_PINE,
  SPECIES_RED_ALDER,
  SPECIES_WILLOW,
  type ForestField,
  type ForestInstance,
  type ForestSample,
} from './forestField';
import type { LogCollider } from '../player/collision';
import { FOREST_TYPE_SUNNY_GLADE, WARM_BELT_ZONES, type SeasonId } from './biomeEcology';
import { isMediterraneanSpecies } from './mediterraneanData';
import { isWarmBiomeSpecies } from './warmBiomeData';
import {
  computeGladeNormDist,
  MAX_ACTIVE_GLADES,
  type SunnyGladeSite,
} from './sunnyGlade';
import type { WeatherState } from './weather';
import { buildCrossedTreeCardGeometry } from './treeGeometry';

export type { LogCollider };

export interface TrunkCollider {
  x: number;
  z: number;
  radius: number;
}

export interface VegetationCounts {
  nearTrees: number;
  midClumps: number;
  undergrowth: number;
}

const NEAR_CELL_M = 64;
const _slopeNorm = { x: 0, y: 1, z: 0 };

/**
 * Returns false if terrain at (wx, wz) is too steep for trees/shrubs or sits right on a sheer cliff lip.
 * Matches biomeTerrainShader cliff onset (slope = 1 - ny >= 0.18 => ny <= 0.82) with a clean margin.
 */
export function shouldPlaceOnTerrainSlope(
  sampler: HeightSampler,
  wx: number,
  wz: number,
  centerH: number,
  isUndergrowth: boolean,
  groundKind?: string,
): boolean {
  if (!sampler.normalAt(wx, wz, _slopeNorm)) return true;

  if (isUndergrowth) {
    const minNy = groundKind === 'fallenLog' ? 0.89 : 0.845;
    return _slopeNorm.y >= minNy;
  }

  // Full trees & mid clumps must stay off cracked cliff rock faces (<= ~31.2 deg)
  if (_slopeNorm.y < 0.855) return false;

  // Immediate root-zone cliff-lip guard (~32.6 deg max drop over 2.0 m)
  const lipR = 2.0;
  const maxDropM = 1.28;
  const hW = sampler.heightAt(wx - lipR, wz);
  if (hW !== null && Math.abs(centerH - hW) > maxDropM) return false;
  const hE = sampler.heightAt(wx + lipR, wz);
  if (hE !== null && Math.abs(centerH - hE) > maxDropM) return false;
  const hN = sampler.heightAt(wx, wz - lipR);
  if (hN !== null && Math.abs(centerH - hN) > maxDropM) return false;
  const hS = sampler.heightAt(wx, wz + lipR);
  if (hS !== null && Math.abs(centerH - hS) > maxDropM) return false;

  return true;
}

interface FieldBounds {
  minX: number;
  minZ: number;
  sizeM: number;
  field: ForestField;
}

interface PooledBucket {
  mesh: THREE.InstancedMesh;
  capacity: number;
  used: number;
  hasColor: boolean;
}

export interface GroundContext {
  biomeCode?: number;
  bankCode?: number;
  bankWeight?: number;
  moisture?: number;
  altRatio?: number;
  slopeDeg?: number;
  waterDistM?: number;
  valley?: number;
  snowCoverage?: number;
  snowDeep?: number;
  season?: SeasonId;
  absLat?: number;
  tempNorm?: number;
  isExcluded?: boolean;
  nearRottingWood?: boolean;
}

const GROUND_RADIUS_M = 94;
const MICRO_RADIUS_M = 68;
const FAR_GRASS_CELL_M = 128;
const FAR_GRASS_RADIUS_M = 340;

interface FarGrassCell {
  key: string;
  cellX: number;
  cellZ: number;
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  stale?: boolean;
  grass: Float32Array;
  grassCol: Float32Array;
  tallGrass: Float32Array;
  tallGrassCol: Float32Array;
  wildflowers: Float32Array;
  wildflowersCol: Float32Array;
}

interface CachedCell {
  key: string;
  cellX: number;
  cellZ: number;
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  // Packed 4x4 matrices per bucket
  conifers: Float32Array;
  broads: Float32Array;
  birches: Float32Array;
  dwarves: Float32Array;
  pines: Float32Array;
  willows: Float32Array;
  autumns: Float32Array;
  deadTrees: Float32Array;
  fallenLogs: Float32Array;
  logsMossy: Float32Array;
  logsBranch: Float32Array;
  stumps: Float32Array;
  stumpsSnag: Float32Array;
  deadBranches: Float32Array;
  barkDebris: Float32Array;
  bushes: Float32Array;
  ferns: Float32Array;
  fernsShade: Float32Array;
  grass: Float32Array;
  broadGrass: Float32Array;
  tallGrass: Float32Array;
  dryTufts: Float32Array;
  wildflowers: Float32Array;
  wildflowersCool: Float32Array;
  stones: Float32Array;
  reeds: Float32Array;
  sedges: Float32Array;
  saplingsConifer: Float32Array;
  saplingsBroad: Float32Array;
  saplingsMtn: Float32Array;
  mushrooms: Float32Array;
  mushroomsSingle: Float32Array;
  mushroomsBrown: Float32Array;
  mushroomsBrownSingle: Float32Array;
  mushroomsChanterelle: Float32Array;
  mushroomsChanterelleSingle: Float32Array;
  mushroomsShelf: Float32Array;
  mushroomsPale: Float32Array;
  mushroomsFlat: Float32Array;
  mushroomsHoney: Float32Array;
  junipers: Float32Array;
  maquisBushes: Float32Array;
  rosemaries: Float32Array;
  goldenGrasses: Float32Array;
  thornBushes: Float32Array;
  termiteMounds: Float32Array;
  redOatGrasses: Float32Array;
  elephantGrasses: Float32Array;
  bleachedBranches: Float32Array;
  graniteOutcrops: Float32Array;
  desertShrubs: Float32Array;
  pomegranates: Float32Array;
  figs: Float32Array;
  oleanders: Float32Array;
  tamarisks: Float32Array;
  saltbushes: Float32Array;
  camelThorns: Float32Array;
  fallenFronds: Float32Array;
  tropicalFerns: Float32Array;
  lianas: Float32Array;
  heathers: Float32Array;
  blueberries: Float32Array;
  alpineMosses: Float32Array;
  woodlandMosses: Float32Array;
  leafLitters: Float32Array;
  coniferLitters: Float32Array;
  woodlandClovers: Float32Array;
  lichenBoulders: Float32Array;
  snowBushes: Float32Array;
  frostedGrass: Float32Array;
  frozenSeedHeads: Float32Array;
  hardyWhiteFlowers: Float32Array;
  snowStones: Float32Array;
  snowJunipers: Float32Array;
  // Packed RGB tint arrays for primary flora buckets (3 floats per instance)
  bushesCol: Float32Array;
  fernsCol: Float32Array;
  fernsShadeCol: Float32Array;
  grassCol: Float32Array;
  broadGrassCol: Float32Array;
  tallGrassCol: Float32Array;
  dryTuftsCol: Float32Array;
  wildflowersCol: Float32Array;
  wildflowersCoolCol: Float32Array;
  trunksColl: TrunkCollider[];
  logsColl: LogCollider[];
  casters: BlobCaster[];
  torchPropCasters: BlobCaster[];
  torchStumps: TorchStumpCollider[];
  torchRocks: TorchRockCollider[];
  treeCount: number;
  undergrowthCount: number;
  stale?: boolean;
}

function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function forestDensityOrSpeciesEqual(a: ForestField, b: ForestField): boolean {
  if (a === b) return true;
  if (a.size !== b.size || a.coverage !== b.coverage) return false;
  return arraysEqual(a.density, b.density) && arraysEqual(a.species, b.species);
}

interface BandUniforms {
  uWindTime: THREE.IUniform<number>;
  uWindDir: THREE.IUniform<THREE.Vector2>;
  uWindStrength: THREE.IUniform<number>;
  uCameraPos: THREE.IUniform<THREE.Vector3>;
  uNearRadius: THREE.IUniform<number>;
  uGroundRadius: THREE.IUniform<number>;
  uMicroRadius: THREE.IUniform<number>;
  uFarGrassRadius: THREE.IUniform<number>;
  uGladeGolden: THREE.IUniform<number>;
  uGladeCount: THREE.IUniform<number>;
  uGladeCenters: THREE.IUniform<THREE.Vector4[]>;
  uSnowEnabled: THREE.IUniform<number>;
  uSnowLineM: THREE.IUniform<number>;
  uSnowFrostTex: THREE.IUniform<THREE.Texture>;
  uWetness: THREE.IUniform<number>;
  uCloudShadowTex: THREE.IUniform<THREE.Texture>;
  uCloudShadowOffset: THREE.IUniform<THREE.Vector2>;
  uCloudShadowScale: THREE.IUniform<number>;
  uCloudCoverage: THREE.IUniform<number>;
  uCloudShadowsOn: THREE.IUniform<number>;
}

// Crossed-plane tree geometry is shared with BakedTreeRenderer via ./treeGeometry.ts

/**
 * Centered 6-sided PS1 fallen log geometry:
 * - Length runs along local Z from -0.5 to +0.5 (never shoots off to one side!)
 * - Radius = 1.0 (slight natural taper 1.0 -> 0.88)
 * - Jagged splintered broken end caps carrying pale heartwood vertex color
 * - Bark sides carry near-white vertex color so bark texture dominates
 */
export function buildCenteredLogGeometry(): THREE.BufferGeometry {
  const segs = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  const ring = (endSign: -1 | 1, rBase: number, phaseSeed: number): Array<[number, number, number]> => {
    const pts: Array<[number, number, number]> = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const jag = Math.sin(i * 2.7 + phaseSeed) * 0.055 + Math.cos(i * 4.3 + phaseSeed * 0.7) * 0.03;
      const z = endSign * (0.5 + jag);
      const r = rBase * (0.94 + Math.sin(i * 3.1 + phaseSeed) * 0.08);
      pts.push([Math.cos(ang) * r, Math.sin(ang) * r, z]);
    }
    return pts;
  };

  const aPts = ring(-1, 1.0, 0.4);
  const bPts = ring(1, 0.88, 2.3);

  // Side quads (darkened slightly on underside for grounded weight)
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const a0 = aPts[i];
    const a1 = aPts[j];
    const b0 = bPts[i];
    const b1 = bPts[j];
    const u0 = i / segs;
    const u1 = (i + 1) / segs;

    const pushSide = (p: [number, number, number], u: number, v: number) => {
      positions.push(p[0], p[1], p[2]);
      uvs.push(u, v);
      const shade = 0.72 + Math.max(0, p[1]) * 0.28;
      colors.push(shade, shade * 0.98, shade * 0.94);
    };

    pushSide(a0, u0, 0);
    pushSide(a1, u1, 0);
    pushSide(b0, u0, 2.5);
    pushSide(a1, u1, 0);
    pushSide(b1, u1, 2.5);
    pushSide(b0, u0, 2.5);
  }

  // Splintered pale heartwood end caps
  const pushCap = (pts: Array<[number, number, number]>, endSign: -1 | 1) => {
    const cz = endSign * 0.54;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const p0 = endSign > 0 ? pts[i] : pts[j];
      const p1 = endSign > 0 ? pts[j] : pts[i];
      // Center splinter tip (warmer pale heartwood)
      positions.push(0, 0.04, cz);
      uvs.push(0.5, 0.5);
      colors.push(1.85, 1.56, 1.10);
      // Outer jagged rim
      positions.push(p0[0], p0[1], p0[2]);
      uvs.push(0.25, 0.25);
      colors.push(1.38, 1.14, 0.80);
      positions.push(p1[0], p1[1], p1[2]);
      uvs.push(0.75, 0.75);
      colors.push(1.32, 1.08, 0.76);
    }
  };

  pushCap(aPts, -1);
  pushCap(bPts, 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Grounded 6-sided tree stump (base y=0 with root flare, broken pale heartwood top at y=1). */
export function buildStumpGeometry(): THREE.BufferGeometry {
  const segs = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const bot: Array<[number, number, number]> = [];
  const top: Array<[number, number, number]> = [];

  for (let i = 0; i < segs; i++) {
    const ang = (i / segs) * Math.PI * 2;
    const flare = i % 2 === 0 ? 1.24 : 0.98;
    const rBot = 1.0 * flare;
    const rTop = 0.74 + Math.sin(i * 2.1) * 0.07;
    const yTop = 0.88 + Math.sin(i * 3.4 + 0.8) * 0.14;
    bot.push([Math.cos(ang) * rBot, 0, Math.sin(ang) * rBot]);
    top.push([Math.cos(ang) * rTop, yTop, Math.sin(ang) * rTop]);
  }

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const pushSide = (p: [number, number, number], u: number, v: number) => {
      positions.push(p[0], p[1], p[2]);
      uvs.push(u, v);
      const s = 0.70 + v * 0.30;
      colors.push(s, s * 0.97, s * 0.92);
    };
    pushSide(bot[i], u0, 0);
    pushSide(top[i], u0, 1.2);
    pushSide(bot[j], u1, 0);
    pushSide(top[i], u0, 1.2);
    pushSide(top[j], u1, 1.2);
    pushSide(bot[j], u1, 0);
  }

  // Jagged cut/broken top cap (pale heartwood)
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    positions.push(0, 1.0, 0);
    uvs.push(0.5, 0.5);
    colors.push(1.88, 1.60, 1.14);
    positions.push(top[j][0], top[j][1], top[j][2]);
    uvs.push(0.8, 0.3);
    colors.push(1.42, 1.18, 0.84);
    positions.push(top[i][0], top[i][1], top[i][2]);
    uvs.push(0.2, 0.7);
    colors.push(1.36, 1.12, 0.78);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Pushes a triangle guaranteed to have outward winding along outDir. */
function pushTriOutward(
  positions: number[],
  uvs: number[],
  colors: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  ua: [number, number],
  ub: [number, number],
  uc: [number, number],
  ca: [number, number, number],
  cb: [number, number, number],
  cc: [number, number, number],
  outDir: [number, number, number],
): void {
  const e1x = b[0] - a[0];
  const e1y = b[1] - a[1];
  const e1z = b[2] - a[2];
  const e2x = c[0] - a[0];
  const e2y = c[1] - a[1];
  const e2z = c[2] - a[2];
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const flip = nx * outDir[0] + ny * outDir[1] + nz * outDir[2] < 0;
  if (!flip) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    colors.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
  } else {
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    uvs.push(ua[0], ua[1], uc[0], uc[1], ub[0], ub[1]);
    colors.push(ca[0], ca[1], ca[2], cc[0], cc[1], cc[2], cb[0], cb[1], cb[2]);
  }
}

/**
 * Low-profile slightly cupped ground mat card on XZ (-0.5..+0.5) for leaf litter, conifer needles, and bark debris.
 * Front faces point +Y so normals align naturally with terrain slope when composed with setFromUnitVectors.
 */
export function buildGroundMatGeometry(): THREE.BufferGeometry {
  const positions = [
    -0.5, 0.0, -0.5,
    -0.5, 0.0, 0.5,
    0.5, 0.0, 0.5,
    -0.5, 0.0, -0.5,
    0.5, 0.0, 0.5,
    0.5, 0.0, -0.5,
  ];
  const uvs = [
    0, 0,
    0, 1,
    1, 1,
    0, 0,
    1, 1,
    1, 0,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Low gently domed 2x2 moss cushion/mat geometry on XZ (-0.5..+0.5) with soft +Y mound profile.
 * Gives woodland moss real low-poly early-2000s relief instead of flat paint.
 */
export function buildMossCushionGeometry(): THREE.BufferGeometry {
  const xs = [-0.5, 0.0, 0.5];
  const zs = [-0.5, 0.0, 0.5];
  const hs = [
    [0.0, 0.07, 0.0],
    [0.07, 0.16, 0.07],
    [0.0, 0.07, 0.0],
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  for (let iz = 0; iz < 2; iz++) {
    for (let ix = 0; ix < 2; ix++) {
      const x0 = xs[ix];
      const x1 = xs[ix + 1];
      const z0 = zs[iz];
      const z1 = zs[iz + 1];
      const y00 = hs[iz][ix];
      const y10 = hs[iz][ix + 1];
      const y01 = hs[iz + 1][ix];
      const y11 = hs[iz + 1][ix + 1];
      const u0 = ix * 0.5;
      const u1 = (ix + 1) * 0.5;
      const v0 = iz * 0.5;
      const v1 = (iz + 1) * 0.5;
      // CCW viewed from +Y
      positions.push(
        x0, y00, z0,
        x0, y01, z1,
        x1, y11, z1,
        x0, y00, z0,
        x1, y11, z1,
        x1, y10, z0,
      );
      uvs.push(
        u0, v0,
        u0, v1,
        u1, v1,
        u0, v0,
        u1, v1,
        u1, v0,
      );
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Compact grounded low-poly boulder dome with a deep skirt down to y=-0.35 so stones
 * never clip like flat X-plane cards or float on sloped meadow terrain.
 */
export function buildLowPolyBoulderGeometry(): THREE.BufferGeometry {
  const segs = 7;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const basePts: Array<[number, number, number]> = [];
  const midPts: Array<[number, number, number]> = [];
  const topPt: [number, number, number] = [0.04, 0.72, -0.02];

  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const radJit = 0.86 + Math.sin(i * 2.3 + 0.6) * 0.14;
    const rBase = 0.56 * radJit;
    const rMid = 0.44 * (0.88 + Math.cos(i * 1.9 + 1.2) * 0.12);
    const yMid = 0.44 + Math.sin(i * 2.7 + 0.4) * 0.08;
    basePts.push([Math.cos(a) * rBase, -0.35, Math.sin(a) * rBase]);
    midPts.push([Math.cos(a) * rMid, yMid, Math.sin(a) * rMid]);
  }

  const pushTri = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number],
    c0: [number, number, number],
    c1: [number, number, number],
    c2: [number, number, number],
  ) => {
    positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
    colors.push(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]);
  };

  // Subtle AO & per-face stone tint (keeps PS1 boulder texture crisp without crushing brightness)
  const cTop: [number, number, number] = [1.0, 0.99, 0.97];
  const cMid: [number, number, number] = [0.92, 0.91, 0.90];
  const cBase: [number, number, number] = [0.56, 0.58, 0.54];
  const topCapUv = (p: [number, number, number]): [number, number] => [0.5 + p[0] * 1.05, 0.74 + p[2] * 0.65];

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const vMid0 = 0.56 + (midPts[i][1] - 0.44) * 0.45;
    const vMid1 = 0.56 + (midPts[j][1] - 0.44) * 0.45;
    const shade = 0.92 + Math.sin(i * 2.1 + 0.5) * 0.08;
    const cm0: [number, number, number] = [cMid[0] * shade, cMid[1] * shade, cMid[2] * shade];
    const cm1: [number, number, number] = [cMid[0] * (shade * 0.96), cMid[1] * (shade * 0.96), cMid[2] * (shade * 0.96)];
    // Cap fan (CCW from above) with planar crown UV into mossy/weathered upper stone region
    pushTri(topPt, midPts[j], midPts[i], topCapUv(topPt), topCapUv(midPts[j]), topCapUv(midPts[i]), cTop, cm1, cm0);
    // Side skirt (deep into ground) with seamless cylindrical UV around perimeter
    pushTri(midPts[i], midPts[j], basePts[j], [u0, vMid0], [u1, vMid1], [u1, 0.04], cm0, cm1, cBase);
    pushTri(midPts[i], basePts[j], basePts[i], [u0, vMid0], [u1, 0.04], [u0, 0.04], cm0, cBase, cBase);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Slightly flattened, heavily mossy decayed fallen log (local Z -0.5..+0.5).
 * Carries rich green moss vertex colors on upper faces and dark damp heartwood ends.
 */
export function buildMossyDecayedLogGeometry(): THREE.BufferGeometry {
  const segs = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  const ring = (endSign: -1 | 1, rBase: number, phaseSeed: number): Array<[number, number, number]> => {
    const pts: Array<[number, number, number]> = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const jag = Math.sin(i * 2.9 + phaseSeed) * 0.065 + Math.cos(i * 4.1 + phaseSeed) * 0.03;
      const z = endSign * (0.5 + jag);
      const r = rBase * (0.93 + Math.sin(i * 3.3 + phaseSeed) * 0.09);
      pts.push([Math.cos(ang) * r * 1.12, Math.sin(ang) * r * 0.80, z]);
    }
    return pts;
  };

  const aPts = ring(-1, 1.0, 1.1);
  const bPts = ring(1, 0.84, 3.0);

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const midY = (aPts[i][1] + aPts[j][1] + bPts[i][1] + bPts[j][1]) * 0.25;
    const midX = (aPts[i][0] + aPts[j][0] + bPts[i][0] + bPts[j][0]) * 0.25;
    const colFor = (p: [number, number, number]): [number, number, number] => {
      if (p[1] > 0.28) return [0.78, 0.90, 0.64];
      if (p[1] > -0.15) return [0.86, 0.84, 0.78];
      return [0.60, 0.56, 0.50];
    };
    pushTriOutward(positions, uvs, colors, aPts[i], aPts[j], bPts[i], [u0, 0], [u1, 0], [u0, 2.4], colFor(aPts[i]), colFor(aPts[j]), colFor(bPts[i]), [midX, midY, 0]);
    pushTriOutward(positions, uvs, colors, aPts[j], bPts[j], bPts[i], [u1, 0], [u1, 2.4], [u0, 2.4], colFor(aPts[j]), colFor(bPts[j]), colFor(bPts[i]), [midX, midY, 0]);
  }

  const pushCap = (pts: Array<[number, number, number]>, endSign: -1 | 1) => {
    const cz = endSign * 0.54;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      pushTriOutward(
        positions, uvs, colors,
        [0, 0.0, cz], pts[i], pts[j],
        [0.5, 0.5], [0.25, 0.25], [0.75, 0.25],
        [0.95, 0.78, 0.54], [0.68, 0.56, 0.38], [0.66, 0.54, 0.36],
        [0, 0, endSign],
      );
    }
  };
  pushCap(aPts, -1);
  pushCap(bPts, 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Tapered 6-sided fallen log with two stubby low-poly broken side branches (local Z -0.5..+0.5).
 * Strong distinctive PS1 silhouette compared to plain cylinder logs.
 */
export function buildBrokenBranchLogGeometry(): THREE.BufferGeometry {
  const segs = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  const ring = (endSign: -1 | 1, rBase: number, phaseSeed: number): Array<[number, number, number]> => {
    const pts: Array<[number, number, number]> = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const jag = Math.sin(i * 2.5 + phaseSeed) * 0.05;
      const z = endSign * (0.5 + jag);
      const r = rBase * (0.94 + Math.cos(i * 3.1 + phaseSeed) * 0.07);
      pts.push([Math.cos(ang) * r, Math.sin(ang) * r, z]);
    }
    return pts;
  };

  const aPts = ring(-1, 1.0, 0.2);
  const bPts = ring(1, 0.78, 1.9);
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const midY = (aPts[i][1] + aPts[j][1] + bPts[i][1] + bPts[j][1]) * 0.25;
    const midX = (aPts[i][0] + aPts[j][0] + bPts[i][0] + bPts[j][0]) * 0.25;
    const shade = (p: [number, number, number]): [number, number, number] => {
      const s = 0.70 + Math.max(0, p[1]) * 0.28;
      return [s, s * 0.96, s * 0.90];
    };
    pushTriOutward(positions, uvs, colors, aPts[i], aPts[j], bPts[i], [u0, 0], [u1, 0], [u0, 2.5], shade(aPts[i]), shade(aPts[j]), shade(bPts[i]), [midX, midY, 0]);
    pushTriOutward(positions, uvs, colors, aPts[j], bPts[j], bPts[i], [u1, 0], [u1, 2.5], [u0, 2.5], shade(aPts[j]), shade(bPts[j]), shade(bPts[i]), [midX, midY, 0]);
  }
  for (const [pts, endSign] of [[aPts, -1], [bPts, 1]] as const) {
    const cz = endSign * 0.54;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      pushTriOutward(
        positions, uvs, colors,
        [0, 0.03, cz], pts[i], pts[j],
        [0.5, 0.5], [0.25, 0.25], [0.75, 0.25],
        [1.82, 1.52, 1.06], [1.34, 1.10, 0.78], [1.30, 1.06, 0.74],
        [0, 0, endSign],
      );
    }
  }

  // Helper to append a 4-sided broken branch stub
  const addStub = (baseZ: number, dirX: number, dirY: number, dirZ: number, lenZ: number, rBase: number, rTip: number) => {
    const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
    const dx = dirX / dLen;
    const dy = dirY / dLen;
    const dz = dirZ / dLen;
    // Orthogonal basis (u, v) perpendicular to d
    const refX = Math.abs(dy) < 0.8 ? 0 : 1;
    const refY = Math.abs(dy) < 0.8 ? 1 : 0;
    let ux = dy * 0 - dz * refY;
    let uy = dz * refX - dx * 0;
    let uz = dx * refY - dy * refX;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen; uy /= uLen; uz /= uLen;
    const vx = dy * uz - dz * uy;
    const vy = dz * ux - dx * uz;
    const vz = dx * uy - dy * ux;

    const base: Array<[number, number, number]> = [];
    const tip: Array<[number, number, number]> = [];
    const bx0 = dx * 0.48;
    const by0 = dy * 0.48;
    const bz0 = baseZ + dz * 0.02;
    const tx0 = bx0 + dx * lenZ;
    const ty0 = by0 + dy * lenZ;
    const tz0 = bz0 + dz * lenZ;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.35;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      base.push([bx0 + (ux * ca + vx * sa) * rBase, by0 + (uy * ca + vy * sa) * rBase, bz0 + (uz * ca + vz * sa) * rBase]);
      tip.push([tx0 + (ux * ca + vx * sa) * rTip, ty0 + (uy * ca + vy * sa) * rTip, tz0 + (uz * ca + vz * sa) * rTip]);
    }
    const stubMid: [number, number, number] = [(bx0 + tx0) * 0.5, (by0 + ty0) * 0.5, (bz0 + tz0) * 0.5];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const outX = (base[i][0] + base[j][0] + tip[i][0] + tip[j][0]) * 0.25 - stubMid[0];
      const outY = (base[i][1] + base[j][1] + tip[i][1] + tip[j][1]) * 0.25 - stubMid[1];
      const outZ = (base[i][2] + base[j][2] + tip[i][2] + tip[j][2]) * 0.25 - stubMid[2];
      pushTriOutward(positions, uvs, colors, base[i], base[j], tip[i], [0, 0], [0.5, 0], [0, 1], [0.76, 0.72, 0.66], [0.76, 0.72, 0.66], [0.92, 0.86, 0.76], [outX, outY, outZ]);
      pushTriOutward(positions, uvs, colors, base[j], tip[j], tip[i], [0.5, 0], [0.5, 1], [0, 1], [0.76, 0.72, 0.66], [0.92, 0.86, 0.76], [0.92, 0.86, 0.76], [outX, outY, outZ]);
      // Splintered pale tip cap
      pushTriOutward(positions, uvs, colors, [tx0 + dx * 0.04, ty0 + dy * 0.04, tz0 + dz * 0.04], tip[i], tip[j], [0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [1.75, 1.48, 1.05], [1.30, 1.06, 0.76], [1.30, 1.06, 0.76], [dx, dy, dz]);
    }
  };

  addStub(-0.14, 1.15, 0.92, 0.08, 0.95, 0.44, 0.24);
  addStub(0.18, -0.95, 1.05, -0.06, 0.78, 0.36, 0.20);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Tall jagged lightning-split snag stump (base y=0 with root flare, asymmetric splintered peak y~1.18).
 */
export function buildTallSnagStumpGeometry(): THREE.BufferGeometry {
  const segs = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const bot: Array<[number, number, number]> = [];
  const top: Array<[number, number, number]> = [];
  const jaggedHeights = [0.74, 1.12, 0.96, 0.68, 0.84, 1.18];

  for (let i = 0; i < segs; i++) {
    const ang = (i / segs) * Math.PI * 2;
    const flare = i % 2 === 0 ? 1.24 : 0.98;
    const rBot = 1.0 * flare;
    const rTop = 0.78 + (i % 2 === 0 ? 0.06 : -0.04);
    bot.push([Math.cos(ang) * rBot, 0, Math.sin(ang) * rBot]);
    top.push([Math.cos(ang) * rTop, jaggedHeights[i], Math.sin(ang) * rTop]);
  }

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const midX = (bot[i][0] + bot[j][0] + top[i][0] + top[j][0]) * 0.25;
    const midZ = (bot[i][2] + bot[j][2] + top[i][2] + top[j][2]) * 0.25;
    const bCol: [number, number, number] = i % 2 === 0 ? [0.74, 0.70, 0.62] : [0.68, 0.65, 0.58];
    const tCol: [number, number, number] = [0.98, 0.94, 0.86];
    pushTriOutward(positions, uvs, colors, bot[i], top[i], bot[j], [u0, 0], [u0, 1.6], [u1, 0], bCol, tCol, bCol, [midX, 0.1, midZ]);
    pushTriOutward(positions, uvs, colors, top[i], top[j], bot[j], [u0, 1.6], [u1, 1.6], [u1, 0], tCol, tCol, bCol, [midX, 0.1, midZ]);
  }

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    pushTriOutward(
      positions, uvs, colors,
      [0.05, 1.02, -0.04], top[j], top[i],
      [0.5, 0.5], [0.8, 0.3], [0.2, 0.7],
      [1.82, 1.56, 1.12], [1.38, 1.15, 0.82], [1.32, 1.10, 0.78],
      [0, 1, 0],
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

const BAYER_GLSL = `
float bayer4Threshold(vec2 fragCoord) {
  vec2 c = floor(mod(fragCoord, 4.0));
  float x0 = mod(c.x, 2.0);
  float x1 = floor(c.x * 0.5);
  float y0 = mod(c.y, 2.0);
  float y1 = floor(c.y * 0.5);
  float b = abs(x0 - y0) * 8.0 + y0 * 4.0 + abs(x1 - y1) * 2.0 + y1;
  return b * 0.0625;
}
`;

const VEG_SNOW_GLSL = `
float vegWorldDither(vec3 worldPos, float cellScale) {
  vec3 cell = floor(worldPos * cellScale + 0.5);
  return fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}
float vegSnowLineWave(vec2 xz) {
  return (sin(xz.x * 0.0042 + xz.y * 0.0029) * 0.55
    + sin(xz.x * 0.011 - xz.y * 0.009) * 0.30
    + sin(xz.x * 0.023 + xz.y * 0.019) * 0.15) * 62.0;
}
float vegSnowFrost(vec3 worldPos, float snowLineM) {
  float localSL = snowLineM + vegSnowLineWave(worldPos.xz);
  float rawT = clamp((worldPos.y - localSL) / 290.0, 0.0, 1.0);
  return smoothstep(0.04, 0.78, rawT);
}
`;

interface FoliageBandOptions {
  snowMap?: THREE.Texture;
  alreadySnowy?: boolean;
}

function makeFoliageBandMaterial(
  map: THREE.Texture,
  u: BandUniforms,
  swayAmp: number,
  fadeMode: 'near' | 'shrub' | 'micro' | 'trunk' | 'farGrass',
  leafFlutterAmp = 0.0,
  isDeciduous = false,
  opts?: FoliageBandOptions,
): THREE.MeshLambertMaterial {
  const isTrunk = fadeMode === 'trunk';
  const isGroundCard = fadeMode === 'shrub' || fadeMode === 'micro' || fadeMode === 'farGrass';
  const hasLeafFlutter = !isTrunk && leafFlutterAmp > 0;
  const snowMap = opts?.snowMap ?? null;
  const hasSnowMap = Boolean(snowMap);
  const alreadySnowy = Boolean(opts?.alreadySnowy);
  const needsSnowUniforms = isGroundCard || hasSnowMap;
  const useCloudShadow = isGroundCard && fadeMode !== 'farGrass';
  const mat = new THREE.MeshLambertMaterial({
    map,
    color: 0xffffff,
    alphaTest: isTrunk ? 0.0 : fadeMode === 'farGrass' ? 0.42 : 0.48,
    side: isTrunk ? THREE.FrontSide : THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () =>
    `psx-veg-v13-${fadeMode}-${swayAmp.toFixed(3)}-${leafFlutterAmp.toFixed(3)}-${isDeciduous ? 'd' : 'e'}-${hasSnowMap ? 'sm' : 'ns'}-${alreadySnowy ? 'as' : 'rn'}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = u.uWindTime;
    shader.uniforms.uWindDir = u.uWindDir;
    shader.uniforms.uWindStrength = u.uWindStrength;
    shader.uniforms.uCameraPos = u.uCameraPos;
    shader.uniforms.uNearRadius = u.uNearRadius;
    shader.uniforms.uGroundRadius = u.uGroundRadius;
    shader.uniforms.uMicroRadius = u.uMicroRadius;
    shader.uniforms.uFarGrassRadius = u.uFarGrassRadius;
    shader.uniforms.uGladeGolden = u.uGladeGolden;
    shader.uniforms.uGladeCount = u.uGladeCount;
    shader.uniforms.uGladeCenters = u.uGladeCenters;
    shader.uniforms.uWetness = u.uWetness;
    shader.uniforms.uSwayAmp = { value: swayAmp };
    if (needsSnowUniforms) {
      shader.uniforms.uSnowEnabled = u.uSnowEnabled;
      shader.uniforms.uSnowLineM = u.uSnowLineM;
    }
    if (hasSnowMap && snowMap) {
      shader.uniforms.uSnowMap = { value: snowMap };
    }
    if (isGroundCard) {
      shader.uniforms.uSnowFrostTex = u.uSnowFrostTex;
    }
    if (useCloudShadow) {
      shader.uniforms.uCloudShadowTex = u.uCloudShadowTex;
      shader.uniforms.uCloudShadowOffset = u.uCloudShadowOffset;
      shader.uniforms.uCloudShadowScale = u.uCloudShadowScale;
      shader.uniforms.uCloudCoverage = u.uCloudCoverage;
      shader.uniforms.uCloudShadowsOn = u.uCloudShadowsOn;
    }
    if (hasLeafFlutter) {
      shader.uniforms.uLeafFlutterAmp = { value: leafFlutterAmp };
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
        uniform float uSwayAmp;
        uniform vec3 uCameraPos;
        uniform float uNearRadius;
        uniform float uGroundRadius;
        uniform float uMicroRadius;
        uniform float uFarGrassRadius;
        ${needsSnowUniforms ? `uniform float uSnowEnabled;
        uniform float uSnowLineM;
        varying float vVegSnowFrost;
        ${VEG_SNOW_GLSL}` : ''}
        varying vec3 vVegWorldPos;
        varying float vInstJitter;
        varying float vCamDist;
        ${isGroundCard ? 'varying float vVegLocalV;' : ''}
        ${hasLeafFlutter || isGroundCard ? 'varying vec2 vVegQuadUv;' : ''}
        ${hasLeafFlutter ? 'varying vec2 vVegInstXZ;' : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vInstJitter = 0.0;
        vCamDist = 0.0;
        ${needsSnowUniforms ? 'vVegSnowFrost = 0.0;' : ''}
        bool _vgCulled = false;
        ${isGroundCard ? 'vVegLocalV = uv.y;' : ''}
        ${hasLeafFlutter || isGroundCard ? 'vVegQuadUv = uv;' : ''}
        ${hasLeafFlutter ? 'vVegInstXZ = vec2(0.0);' : ''}
        #ifdef USE_INSTANCING
          vec2 _vgInstXZ = instanceMatrix[3].xz;
          vInstJitter = fract(sin(dot(_vgInstXZ, vec2(12.9898, 78.233))) * 43758.5453);
          vCamDist = length(_vgInstXZ - uCameraPos.xz);
          ${
            fadeMode === 'micro'
              ? `_vgCulled = vCamDist > uMicroRadius * (0.82 + vInstJitter * 0.20) + 2.5;`
              : fadeMode === 'shrub'
                ? `_vgCulled = vCamDist > uGroundRadius * (0.80 + vInstJitter * 0.24) + 3.0;`
                : fadeMode === 'farGrass'
                  ? `_vgCulled = vCamDist < uGroundRadius * 0.44 || vCamDist > uFarGrassRadius * (0.86 + vInstJitter * 0.16) + 8.0;`
                  : `_vgCulled = vCamDist > uNearRadius * 1.04 + 12.0;`
          }
          ${hasLeafFlutter ? 'vVegInstXZ = _vgInstXZ;' : ''}
        #endif`,
      )
      .replace(
        '#include <project_vertex>',
        `vec4 wPos4 = vec4(transformed, 1.0);
        vec4 mvPosition = vec4(0.0, 0.0, 0.0, 1.0);
        if (_vgCulled) {
          vVegWorldPos = vec3(0.0);
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        } else {
        #ifdef USE_INSTANCING
          wPos4 = instanceMatrix * wPos4;
        #endif
        ${
          swayAmp > 0
            ? `
        float _vy = clamp(uv.y, 0.0, 1.0);
        float _vwWeight = _vy * sqrt(_vy);
        if (_vwWeight > 0.001 && uSwayAmp > 0.0001) {
          vec2 _vwInstXZ = wPos4.xz;
          float _vwScaleY = 1.0;
          #ifdef USE_INSTANCING
            _vwInstXZ = instanceMatrix[3].xz;
            _vwScaleY = clamp(length(instanceMatrix[1].xyz), 0.48, 2.2);
          #endif
          float _vwPhase = _vwInstXZ.x * 0.14 + _vwInstXZ.y * 0.19;
          float _vwSoft = min(uWindStrength, 0.90 + max(0.0, uWindStrength - 0.90) * 0.48);
          float _vwWave = sin(_vwInstXZ.x * 0.12 + _vwInstXZ.y * 0.10 - uWindTime * (1.50 + _vwSoft * 0.65));
          float _vwGust = sin(uWindTime * (1.75 + _vwSoft * 0.45) + _vwPhase) * 0.46
            + sin(uWindTime * (3.40 + _vwSoft * 0.55) + _vwPhase * 1.7) * 0.24
            + _vwWave * 0.48;
          float _vwLean = smoothstep(0.55, 2.6, uWindStrength) * 0.26;
          float _vwSway = (_vwGust * _vwSoft + _vwLean) * _vwWeight * _vwScaleY * uSwayAmp;
          vec2 _vwPerp = vec2(-uWindDir.y, uWindDir.x);
          float _vwCross = sin(uWindTime * 2.5 + _vwPhase * 2.1) * 0.18 * _vwWeight * _vwScaleY * uSwayAmp * _vwSoft;
          wPos4.x += uWindDir.x * _vwSway + _vwPerp.x * _vwCross;
          wPos4.z += uWindDir.y * _vwSway + _vwPerp.y * _vwCross;
          wPos4.y -= abs(_vwSway) * 0.14;
        }`
            : ''
        }
        vVegWorldPos = (modelMatrix * wPos4).xyz;
        ${needsSnowUniforms ? 'if (uSnowEnabled > 0.5) { vVegSnowFrost = vegSnowFrost(vVegWorldPos, uSnowLineM); }' : ''}
        mvPosition = modelViewMatrix * wPos4;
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

    const fadeSnippet =
      fadeMode === 'near' || fadeMode === 'trunk'
        ? `
          float camD = length(vVegWorldPos.xz - uCameraPos.xz);
          float fadeVis = 1.0 - smoothstep(uNearRadius * 0.78, uNearRadius * 1.04, camD);
          if (fadeVis <= bayer4Threshold(gl_FragCoord.xy) + 0.02) discard;
        `
        : fadeMode === 'micro'
          ? `
          float camD = vCamDist;
          float fadeStart = uMicroRadius * (0.56 + vInstJitter * 0.24);
          float fadeEnd = uMicroRadius * (0.82 + vInstJitter * 0.20);
          float fadeVis = 1.0 - smoothstep(fadeStart, fadeEnd, camD);
          if (fadeVis <= bayer4Threshold(gl_FragCoord.xy) + 0.02) discard;
        `
          : fadeMode === 'farGrass'
            ? `
          float camD = vCamDist;
          float fadeIn = smoothstep(uGroundRadius * (0.48 + vInstJitter * 0.14), uGroundRadius * (0.82 + vInstJitter * 0.16), camD);
          float fadeOut = 1.0 - smoothstep(uFarGrassRadius * (0.66 + vInstJitter * 0.14), uFarGrassRadius * (0.86 + vInstJitter * 0.16), camD);
          float fadeVis = fadeIn * fadeOut;
          if (fadeVis <= bayer4Threshold(gl_FragCoord.xy) + 0.02) discard;
        `
            : `
          float camD = vCamDist;
          float fadeStart = uGroundRadius * (0.56 + vInstJitter * 0.24);
          float fadeEnd = uGroundRadius * (0.80 + vInstJitter * 0.24);
          float fadeVis = 1.0 - smoothstep(fadeStart, fadeEnd, camD);
          if (fadeVis <= bayer4Threshold(gl_FragCoord.xy) + 0.02) discard;
        `;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCameraPos;
        uniform float uNearRadius;
        uniform float uGroundRadius;
        uniform float uMicroRadius;
        uniform float uFarGrassRadius;
        uniform float uGladeGolden;
        uniform float uGladeCount;
        uniform vec4 uGladeCenters[${MAX_ACTIVE_GLADES}];
        uniform float uWetness;
        ${needsSnowUniforms ? `uniform float uSnowEnabled;
        varying float vVegSnowFrost;` : ''}
        ${hasSnowMap ? 'uniform sampler2D uSnowMap;' : ''}
        ${isGroundCard ? `uniform sampler2D uSnowFrostTex;
        varying float vVegLocalV;` : ''}
        ${useCloudShadow ? `uniform sampler2D uCloudShadowTex;
        uniform vec2 uCloudShadowOffset;
        uniform float uCloudShadowScale;
        uniform float uCloudCoverage;
        uniform float uCloudShadowsOn;` : ''}
        ${hasLeafFlutter || isGroundCard ? 'varying vec2 vVegQuadUv;' : ''}
        ${hasLeafFlutter ? 'uniform float uWindTime; uniform float uWindStrength; uniform float uLeafFlutterAmp; varying vec2 vVegInstXZ;' : ''}
        varying vec3 vVegWorldPos;
        varying float vInstJitter;
        varying float vCamDist;
        ${BAYER_GLSL}
        ${isGroundCard ? VEG_SNOW_GLSL : ''}`,
      )
      .replace(
        '#include <map_fragment>',
        hasLeafFlutter
          ? `#ifdef USE_MAP
              vec4 sampledDiffuseColor = texture2D( map, vMapUv );
              float _vtHalf = mix(0.075, 0.020, clamp(vVegQuadUv.y, 0.0, 1.0));
              float _vTrunkCore = 1.0 - smoothstep(_vtHalf * 0.72, _vtHalf * 1.18, abs(vVegQuadUv.x - 0.5));
              float _vOuterW = smoothstep(0.03, 0.14, abs(vVegQuadUv.x - 0.5)) * smoothstep(0.06, 0.22, vVegQuadUv.y);
              float _vTopW = smoothstep(0.36, 0.88, vVegQuadUv.y);
              float _vLeafReg = (1.0 - _vTrunkCore) * clamp(max(_vOuterW, _vTopW * 0.70), 0.0, 1.0);
              if (_vLeafReg > 0.02 && uWindStrength > 0.05 && vCamDist < 95.0) {
                float _vwSoft = min(uWindStrength, 0.85 + max(0.0, uWindStrength - 0.85) * 0.42);
                float _vlPhase = vVegInstXZ.x * 0.13 + vVegInstXZ.y * 0.17;
                float _vlWave = sin(vVegInstXZ.x * 0.07 + vVegInstXZ.y * 0.05 - uWindTime * (1.25 + _vwSoft * 0.52));
                float _vlGust = sin(uWindTime * (2.0 + _vwSoft * 0.65) + _vlPhase + vVegQuadUv.y * 4.8 + vVegQuadUv.x * 3.1) * 0.52
                  + sin(uWindTime * (3.6 + _vwSoft * 0.80) + _vlPhase * 1.4 - vVegQuadUv.y * 7.0 + vVegQuadUv.x * 5.6) * 0.24
                  + _vlWave * 0.36;
                float _vAmp = max(uLeafFlutterAmp, 0.024) * _vwSoft * 0.58 * _vLeafReg;
                float _vdU = clamp(_vlGust * _vAmp, -0.028, 0.028);
                float _vdV = clamp(sin(uWindTime * 2.5 + _vlPhase * 1.8 + vVegQuadUv.x * 5.5) * _vAmp * 0.30, -0.011, 0.011);
                vec2 _vcUv = clamp(vMapUv - vec2(_vdU, _vdV), vec2(0.002), vec2(0.998));
                float _voMx = max(max(sampledDiffuseColor.r, sampledDiffuseColor.g), sampledDiffuseColor.b);
                float _voMn = min(min(sampledDiffuseColor.r, sampledDiffuseColor.g), sampledDiffuseColor.b);
                float _voSat = (_voMx - _voMn) / max(_voMx, 0.004);
                bool _voLeaf = ((_voSat > 0.28) && (sampledDiffuseColor.g > sampledDiffuseColor.r * 1.03 || sampledDiffuseColor.b > sampledDiffuseColor.r * 1.05 || (sampledDiffuseColor.g > sampledDiffuseColor.r * 0.90 && sampledDiffuseColor.g > sampledDiffuseColor.b * 1.25)))
                  || ${isDeciduous ? '(_voSat > 0.50 && sampledDiffuseColor.r > 0.09 && sampledDiffuseColor.g > sampledDiffuseColor.b * 1.4 && vVegQuadUv.y > 0.22)' : 'false'};
                if (!(sampledDiffuseColor.a >= 0.45 && !_voLeaf)) {
                  vec4 _vcTex = texture2D( map, _vcUv );
                  float _vcMx = max(max(_vcTex.r, _vcTex.g), _vcTex.b);
                  float _vcMn = min(min(_vcTex.r, _vcTex.g), _vcTex.b);
                  float _vcSat = (_vcMx - _vcMn) / max(_vcMx, 0.004);
                  bool _vcLeaf = ((_vcSat > 0.28) && (_vcTex.g > _vcTex.r * 1.03 || _vcTex.b > _vcTex.r * 1.05 || (_vcTex.g > _vcTex.r * 0.90 && _vcTex.g > _vcTex.b * 1.25)))
                    || ${isDeciduous ? '(_vcSat > 0.50 && _vcTex.r > 0.09 && _vcTex.g > _vcTex.b * 1.4 && vVegQuadUv.y > 0.22)' : 'false'};
                  bool _vUse = (sampledDiffuseColor.a >= 0.45) ? (_vcTex.a < 0.45 || _vcLeaf) : (_vcTex.a >= 0.45 && _vcLeaf);
                  if (_vUse) sampledDiffuseColor = _vcTex;
                }
              }
              diffuseColor *= sampledDiffuseColor;
            #endif`
          : hasSnowMap
            ? `#ifdef USE_MAP
                vec4 _baseTex = texture2D( map, vMapUv );
                float _smFrost = uSnowEnabled > 0.5 ? vVegSnowFrost : 0.0;
                if (_smFrost > 0.02) {
                  vec4 _snowTex = texture2D( uSnowMap, vMapUv );
                  float _snMix = smoothstep(0.02, 0.78, _smFrost);
                  vec3 _snRgb = mix(_baseTex.rgb, _snowTex.rgb, _snMix);
                  float _snAlpha = mix(_baseTex.a, max(_baseTex.a, _snowTex.a), _snMix);
                  diffuseColor *= vec4(_snRgb, _snAlpha);
                } else {
                  diffuseColor *= _baseTex;
                }
              #endif`
            : '#include <map_fragment>',
      )
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
        ${fadeSnippet}
        if (uGladeGolden > 0.005 && uGladeCount > 0.5) {
          float gWeight = 0.0;
          for (int gi = 0; gi < ${MAX_ACTIVE_GLADES}; gi++) {
            vec4 g = uGladeCenters[gi];
            if (g.w < 0.5) continue;
            float d = length(vVegWorldPos.xz - g.xy) / max(12.0, g.z * 1.25);
            float w = 1.0 - smoothstep(0.65, 1.48, d);
            gWeight = max(gWeight, w);
          }
          if (gWeight > 0.01) {
            float gm = gWeight * uGladeGolden;
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.36, 1.26, 0.78) + vec3(0.08, 0.07, 0.015), gm * ${isTrunk ? '0.45' : '0.72'});
          }
        }
        float _vegSnowHold = 0.0;
        ${
          hasSnowMap
            ? `if (uSnowEnabled > 0.5) { _vegSnowHold = vVegSnowFrost; }`
            : ''
        }
        ${
          isGroundCard
            ? `
        // Ground-contact AO at blade base & muted natural lift toward blade tips (matches ground turf)
        diffuseColor.rgb *= mix(0.48, 0.84, smoothstep(0.0, 0.85, vVegLocalV));
        // Dynamic textured PS1/PS2 snow frosting (frost amount precomputed per vertex for FPS)
        if (uSnowEnabled > 0.5 && vVegSnowFrost > 0.02) {
          vec2 _sUv = vVegQuadUv * vec2(0.85, 0.85) + vec2(vInstJitter * 3.17, vInstJitter * 1.93);
          vec4 _sTex = texture2D(uSnowFrostTex, _sUv);
          float _sTip = smoothstep(0.18, 0.88, vVegLocalV);
          float _sNoise = vegWorldDither(vVegWorldPos, 7.0);
          float _sAccum = vVegSnowFrost * (0.28 + 0.72 * _sTip) * (0.48 + 0.82 * _sTex.a);
          ${
            alreadySnowy
              ? `float _sMask = smoothstep(0.28, 0.92, _sAccum) * 0.24;`
              : `float _sHard = smoothstep(0.16, 0.82, _sAccum);
                 float _sDith = _sHard > _sNoise * 0.72 ? _sHard : _sHard * 0.28;
                 float _sMask = clamp(_sDith * 0.78, 0.0, 0.78);`
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, _sTex.rgb, _sMask);
          _vegSnowHold = vVegSnowFrost;
        }`
            : ''
        }
        ${
          useCloudShadow
            ? `
        // Drifting cloud shadows matching terrain shader
        if (uCloudShadowsOn > 0.5) {
          vec2 _cUv = vVegWorldPos.xz * uCloudShadowScale + uCloudShadowOffset;
          float _cDen = texture2D(uCloudShadowTex, _cUv).r;
          float _cThresh = mix(0.76, 0.24, clamp(uCloudCoverage, 0.0, 1.0));
          float _cMask = smoothstep(_cThresh, _cThresh + 0.22, _cDen);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.76, 0.80, 0.88), _cMask);
        }`
            : ''
        }
        if (uWetness > 0.01) {
          diffuseColor.rgb *= mix(1.0, ${isTrunk ? '0.74' : '0.79'}, clamp(uWetness, 0.0, 1.0) * (1.0 - _vegSnowHold * 0.75));
        }`,
      );
    if (!isTrunk) {
      // Front and back faces of DoubleSide foliage MUST share the exact same rounded normal (never flip)
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        normal = normalize( vNormal );
        nonPerturbedNormal = normal;`,
      );
      // Soft two-sided wrap/translucency fill strictly for PointLight (torch) so tall grass,
      // bushes, ferns, and foliage cards never collapse to pure #000000 when dot(N, L) <= 0.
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
            float _plWrap = clamp( _plDot * 0.5 + 0.5, 0.38, 1.0 );
            float _plFill = max( 0.0, _plWrap * 0.88 - max( 0.0, _plDot ) );
            reflectedLight.directDiffuse += ( _plFill * directLight.color ) * BRDF_Lambert( material.diffuseColor );
          }`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <lights_fragment_begin>',
          lfb.slice(0, pStart) + patchedBlock + lfb.slice(pEnd),
        );
      }
    }
  };
  return mat;
}

function makeFallenLogMaterial(map: THREE.Texture, u: BandUniforms, tag = 'fallen-log'): THREE.MeshLambertMaterial {
  const mat = makeFoliageBandMaterial(map, u, 0.0, 'trunk');
  mat.vertexColors = true;
  mat.customProgramCacheKey = () => `psx-veg-v7-${tag}`;
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    shader.uniforms.uSnowEnabled = u.uSnowEnabled;
    shader.uniforms.uSnowLineM = u.uSnowLineM;
    shader.uniforms.uSnowFrostTex = u.uSnowFrostTex;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uSnowEnabled;
        uniform float uSnowLineM;
        varying float vLogUp;
        varying float vLogSnowFrost;
        ${VEG_SNOW_GLSL}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 _logWN = objectNormal;
        #ifdef USE_INSTANCING
          _logWN = mat3(instanceMatrix) * _logWN;
        #endif
        _logWN = normalize(mat3(modelMatrix) * _logWN);
        vLogUp = clamp(_logWN.y, 0.0, 1.0);
        vLogSnowFrost = 0.0;`,
      )
      .replace(
        'mvPosition = modelViewMatrix * wPos4;',
        `if (uSnowEnabled > 0.5) { vLogSnowFrost = vegSnowFrost(vVegWorldPos, uSnowLineM); }
        mvPosition = modelViewMatrix * wPos4;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uSnowEnabled;
        uniform sampler2D uSnowFrostTex;
        varying float vLogUp;
        varying float vLogSnowFrost;
        ${VEG_SNOW_GLSL}`,
      )
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
        // Subtle mossy accents strictly on upward-facing bark tops, preserving crisp PS1 bark furrows beneath
        vec2 mCell = floor(vVegWorldPos.xz * 7.0) + floor(vVegWorldPos.y * 5.0);
        float mPatch = fract(sin(dot(mCell, vec2(127.1, 311.7))) * 43758.5453);
        float mWeight = smoothstep(0.70, 0.94, vLogUp) * smoothstep(0.38, 0.78, mPatch + (vLogUp - 0.70) * 0.65);
        if (mWeight > 0.08 && mWeight > bayer4Threshold(gl_FragCoord.xy) * 0.85) {
          vec3 mossTint = diffuseColor.rgb * vec3(0.72, 1.24, 0.56) + vec3(0.02, 0.05, 0.01);
          diffuseColor.rgb = mix(diffuseColor.rgb, mossTint, clamp(mWeight * 0.56, 0.0, 0.56));
        }
        if (uSnowEnabled > 0.5 && vLogSnowFrost > 0.02) {
          vec2 sUv = vVegWorldPos.xz * 0.34 + vec2(vVegWorldPos.y * 0.18, vInstJitter * 2.13);
          vec4 sTex = texture2D(uSnowFrostTex, sUv);
          float sDith = vegWorldDither(vVegWorldPos, 7.0);
          float sAccum = smoothstep(0.28, 0.76, vLogUp) * vLogSnowFrost * (0.45 + 0.85 * sTex.a);
          float sMix = sAccum > sDith * 0.68 ? clamp(sAccum * 0.88, 0.0, 0.84) : clamp(sAccum * 0.20, 0.0, 0.20);
          diffuseColor.rgb = mix(diffuseColor.rgb, sTex.rgb, sMix);
        }`,
      );
  };
  return mat;
}

function makeVegSwayDepthMaterial(
  map: THREE.Texture,
  u: BandUniforms,
  swayAmp: number,
): THREE.MeshDepthMaterial {
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map,
    alphaTest: 0.48,
    side: THREE.DoubleSide,
  });
  depthMat.customProgramCacheKey = () => `psx-veg-depth-v4-${swayAmp.toFixed(3)}`;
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
        '#include <project_vertex>',
        `vec4 wPos4 = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wPos4 = instanceMatrix * wPos4;
        #endif
        ${
          swayAmp > 0
            ? `
        float _vy = clamp(uv.y, 0.0, 1.0);
        float _vwWeight = _vy * sqrt(_vy);
        if (_vwWeight > 0.001 && uSwayAmp > 0.0001) {
          vec2 _vwInstXZ = wPos4.xz;
          float _vwScaleY = 1.0;
          #ifdef USE_INSTANCING
            _vwInstXZ = instanceMatrix[3].xz;
            _vwScaleY = clamp(length(instanceMatrix[1].xyz), 0.48, 2.2);
          #endif
          float _vwPhase = _vwInstXZ.x * 0.14 + _vwInstXZ.y * 0.19;
          float _vwSoft = min(uWindStrength, 0.90 + max(0.0, uWindStrength - 0.90) * 0.48);
          float _vwWave = sin(_vwInstXZ.x * 0.12 + _vwInstXZ.y * 0.10 - uWindTime * (1.50 + _vwSoft * 0.65));
          float _vwGust = sin(uWindTime * (1.75 + _vwSoft * 0.45) + _vwPhase) * 0.46
            + sin(uWindTime * (3.40 + _vwSoft * 0.55) + _vwPhase * 1.7) * 0.24
            + _vwWave * 0.48;
          float _vwLean = smoothstep(0.55, 2.6, uWindStrength) * 0.26;
          float _vwSway = (_vwGust * _vwSoft + _vwLean) * _vwWeight * _vwScaleY * uSwayAmp;
          vec2 _vwPerp = vec2(-uWindDir.y, uWindDir.x);
          float _vwCross = sin(uWindTime * 2.5 + _vwPhase * 2.1) * 0.18 * _vwWeight * _vwScaleY * uSwayAmp * _vwSoft;
          wPos4.x += uWindDir.x * _vwSway + _vwPerp.x * _vwCross;
          wPos4.z += uWindDir.y * _vwSway + _vwPerp.y * _vwCross;
          wPos4.y -= abs(_vwSway) * 0.14;
        }`
            : ''
        }
        vec4 mvPosition = modelViewMatrix * wPos4;
        gl_Position = projectionMatrix * mvPosition;`,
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
const _up = new THREE.Vector3(0, 1, 0);
const _surfNorm = new THREE.Vector3(0, 1, 0);
const _yawQuat = new THREE.Quaternion();
const _matNormScratch = { x: 0, y: 1, z: 0 };

function createWhiteFallbackTexture(): THREE.DataTexture {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function createSnowFrostFallbackTexture(): THREE.DataTexture {
  const data = new Uint8Array([
    198, 206, 214, 210, 154, 170, 190, 110, 182, 194, 208, 175, 134, 152, 174, 80,
    164, 178, 196, 135, 202, 208, 216, 230, 146, 162, 182, 95, 184, 196, 208, 180,
    186, 196, 210, 190, 138, 156, 178, 85, 200, 208, 216, 220, 160, 176, 194, 130,
    144, 160, 182, 100, 178, 190, 204, 165, 152, 168, 188, 120, 204, 210, 218, 235,
  ]);
  const tex = new THREE.DataTexture(data, 4, 4, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class VegetationSystem {
  private readonly group = new THREE.Group();
  private readonly fields = new Map<string, FieldBounds>();
  private lastFieldHit: FieldBounds | null = null;
  private readonly nearCells = new Map<string, CachedCell>();
  private readonly buildQueue: Array<{ key: string; cellX: number; cellZ: number; distSq: number }> = [];
  private readonly buildQueuedKeys = new Set<string>();
  private readonly farGrassCells = new Map<string, FarGrassCell>();
  private readonly farGrassQueue: Array<{ key: string; cellX: number; cellZ: number; distSq: number }> = [];
  private readonly farGrassQueuedKeys = new Set<string>();
  private lastPackedFarSig = '';
  private farPackDirty = true;
  private readonly sampler: HeightSampler;
  private cfg: AppConfig;
  private undergrowthOnly = false;
  private qualityDensityScale = 1.0;
  private qualityRadiusScale = 1.0;

  private readonly uniforms: BandUniforms = {
    uWindTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.86, 0.51) },
    uWindStrength: { value: 1.0 },
    uCameraPos: { value: new THREE.Vector3() },
    uNearRadius: { value: 150 },
    uGroundRadius: { value: GROUND_RADIUS_M },
    uMicroRadius: { value: MICRO_RADIUS_M },
    uFarGrassRadius: { value: FAR_GRASS_RADIUS_M },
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
    uSnowLineM: { value: 1800 },
    uSnowFrostTex: { value: createSnowFrostFallbackTexture() },
    uWetness: { value: 0 },
    uCloudShadowTex: { value: createWhiteFallbackTexture() },
    uCloudShadowOffset: { value: new THREE.Vector2(0, 0) },
    uCloudShadowScale: { value: 0.00024 },
    uCloudCoverage: { value: 0.4 },
    uCloudShadowsOn: { value: 0 },
  };
  private readonly fallbackCloudTex: THREE.Texture = this.uniforms.uCloudShadowTex.value;
  private readonly fallbackSnowFrostTex: THREE.Texture = this.uniforms.uSnowFrostTex.value;
  private sunnyGlades: SunnyGladeSite[] = [];
  private mapSeed = 0;
  private groundContextProvider: ((wx: number, wz: number, out: GroundContext) => void) | null = null;
  private treeObstacleProvider: ((px: number, pz: number, radiusM: number, out: TrunkCollider[]) => void) | null = null;
  private hasNearbyTreeProvider: ((wx: number, wz: number, radiusM: number) => boolean) | null = null;
  private readonly _groundCtx: GroundContext = {};
  private readonly _obstaclesScratch: TrunkCollider[] = [];

  private readonly cardGeo: THREE.BufferGeometry;
  private readonly matGeo: THREE.BufferGeometry;
  private readonly boulderGeo: THREE.BufferGeometry;
  private readonly mossGeo: THREE.BufferGeometry;
  private readonly logGeo: THREE.BufferGeometry;
  private readonly logMossyGeo: THREE.BufferGeometry;
  private readonly logBranchGeo: THREE.BufferGeometry;

  private readonly coniferMat: THREE.MeshLambertMaterial;
  private readonly broadMat: THREE.MeshLambertMaterial;
  private readonly birchMat: THREE.MeshLambertMaterial;
  private readonly dwarfMat: THREE.MeshLambertMaterial;
  private readonly pineMat: THREE.MeshLambertMaterial;
  private readonly willowMat: THREE.MeshLambertMaterial;
  private readonly autumnMat: THREE.MeshLambertMaterial;
  private readonly deadTreeMat: THREE.MeshLambertMaterial;
  private readonly fallenLogMat: THREE.MeshLambertMaterial;
  private readonly stumpMat: THREE.MeshLambertMaterial;
  private readonly stumpSnagMat: THREE.MeshLambertMaterial;
  private readonly deadBranchMat: THREE.MeshLambertMaterial;
  private readonly barkDebrisMat: THREE.MeshLambertMaterial;
  private readonly bushMat: THREE.MeshLambertMaterial;
  private readonly fernMat: THREE.MeshLambertMaterial;
  private readonly fernShadeMat: THREE.MeshLambertMaterial;
  private readonly grassMat: THREE.MeshLambertMaterial;
  private readonly broadGrassMat: THREE.MeshLambertMaterial;
  private readonly tallGrassMat: THREE.MeshLambertMaterial;
  private readonly dryTuftMat: THREE.MeshLambertMaterial;
  private readonly wildflowerMat: THREE.MeshLambertMaterial;
  private readonly wildflowerCoolMat: THREE.MeshLambertMaterial;
  private readonly stoneMat: THREE.MeshLambertMaterial;
  private readonly reedMat: THREE.MeshLambertMaterial;
  private readonly sedgeMat: THREE.MeshLambertMaterial;
  private readonly saplingConiferMat: THREE.MeshLambertMaterial;
  private readonly saplingBroadMat: THREE.MeshLambertMaterial;
  private readonly saplingMtnMat: THREE.MeshLambertMaterial;
  private readonly mushroomMat: THREE.MeshLambertMaterial;
  private readonly mushroomSingleMat: THREE.MeshLambertMaterial;
  private readonly mushroomBrownMat: THREE.MeshLambertMaterial;
  private readonly mushroomBrownSingleMat: THREE.MeshLambertMaterial;
  private readonly mushroomChanterelleMat: THREE.MeshLambertMaterial;
  private readonly mushroomChanterelleSingleMat: THREE.MeshLambertMaterial;
  private readonly mushroomShelfMat: THREE.MeshLambertMaterial;
  private readonly mushroomPaleMat: THREE.MeshLambertMaterial;
  private readonly mushroomFlatMat: THREE.MeshLambertMaterial;
  private readonly mushroomHoneyMat: THREE.MeshLambertMaterial;
  private readonly juniperMat: THREE.MeshLambertMaterial;
  private readonly maquisBushMat: THREE.MeshLambertMaterial;
  private readonly rosemaryMat: THREE.MeshLambertMaterial;
  private readonly goldenGrassMat: THREE.MeshLambertMaterial;
  private readonly thornBushMat: THREE.MeshLambertMaterial;
  private readonly termiteMoundMat: THREE.MeshLambertMaterial;
  private readonly redOatGrassMat: THREE.MeshLambertMaterial;
  private readonly elephantGrassMat: THREE.MeshLambertMaterial;
  private readonly bleachedBranchMat: THREE.MeshLambertMaterial;
  private readonly graniteOutcropMat: THREE.MeshLambertMaterial;
  private readonly desertShrubMat: THREE.MeshLambertMaterial;
  private readonly pomegranateMat: THREE.MeshLambertMaterial;
  private readonly figMat: THREE.MeshLambertMaterial;
  private readonly oleanderMat: THREE.MeshLambertMaterial;
  private readonly tamariskMat: THREE.MeshLambertMaterial;
  private readonly saltbushMat: THREE.MeshLambertMaterial;
  private readonly camelThornMat: THREE.MeshLambertMaterial;
  private readonly fallenFrondMat: THREE.MeshLambertMaterial;
  private readonly tropicalFernMat: THREE.MeshLambertMaterial;
  private readonly lianaMat: THREE.MeshLambertMaterial;
  private readonly heatherMat: THREE.MeshLambertMaterial;
  private readonly blueberryMat: THREE.MeshLambertMaterial;
  private readonly alpineMossMat: THREE.MeshLambertMaterial;
  private readonly woodlandMossMat: THREE.MeshLambertMaterial;
  private readonly leafLitterMat: THREE.MeshLambertMaterial;
  private readonly coniferLitterMat: THREE.MeshLambertMaterial;
  private readonly woodlandCloverMat: THREE.MeshLambertMaterial;
  private readonly lichenBoulderMat: THREE.MeshLambertMaterial;
  private readonly snowBushMat: THREE.MeshLambertMaterial;
  private readonly frostedGrassMat: THREE.MeshLambertMaterial;
  private readonly frozenSeedHeadMat: THREE.MeshLambertMaterial;
  private readonly hardyWhiteFlowerMat: THREE.MeshLambertMaterial;
  private readonly snowStoneMat: THREE.MeshLambertMaterial;
  private readonly snowJuniperMat: THREE.MeshLambertMaterial;
  private readonly farGrassMat: THREE.MeshLambertMaterial;
  private readonly farTallGrassMat: THREE.MeshLambertMaterial;
  private readonly farWildflowerMat: THREE.MeshLambertMaterial;

  private readonly foliageRef: FoliageTextureSet;
  private readonly depthMats: THREE.Material[] = [];
  private readonly coniferDepthMat: THREE.MeshDepthMaterial;
  private readonly broadDepthMat: THREE.MeshDepthMaterial;
  private readonly birchDepthMat: THREE.MeshDepthMaterial;
  private readonly dwarfDepthMat: THREE.MeshDepthMaterial;
  private readonly pineDepthMat: THREE.MeshDepthMaterial;
  private readonly willowDepthMat: THREE.MeshDepthMaterial;
  private readonly autumnDepthMat: THREE.MeshDepthMaterial;
  private readonly deadTreeDepthMat: THREE.MeshDepthMaterial;
  private readonly bushDepthMat: THREE.MeshDepthMaterial;
  private readonly saplingConiferDepthMat: THREE.MeshDepthMaterial;
  private readonly saplingBroadDepthMat: THREE.MeshDepthMaterial;
  private readonly saplingMtnDepthMat: THREE.MeshDepthMaterial;
  private readonly juniperDepthMat: THREE.MeshDepthMaterial;
  private readonly snowBushDepthMat: THREE.MeshDepthMaterial;
  private readonly snowJuniperDepthMat: THREE.MeshDepthMaterial;
  private readonly stumpDepthMat: THREE.MeshDepthMaterial;
  private readonly stumpSnagDepthMat: THREE.MeshDepthMaterial;

  private nearConifers!: PooledBucket;
  private nearBroads!: PooledBucket;
  private nearBirches!: PooledBucket;
  private nearDwarves!: PooledBucket;
  private nearPines!: PooledBucket;
  private nearWillows!: PooledBucket;
  private nearAutumns!: PooledBucket;
  private nearDeadTrees!: PooledBucket;
  private nearFallenLogs!: PooledBucket;
  private nearLogsMossy!: PooledBucket;
  private nearLogsBranch!: PooledBucket;
  private nearStumps!: PooledBucket;
  private nearStumpsSnag!: PooledBucket;
  private nearDeadBranches!: PooledBucket;
  private nearBarkDebris!: PooledBucket;
  private nearBushes!: PooledBucket;
  private nearFerns!: PooledBucket;
  private nearFernsShade!: PooledBucket;
  private nearGrass!: PooledBucket;
  private nearBroadGrass!: PooledBucket;
  private nearTallGrass!: PooledBucket;
  private nearDryTufts!: PooledBucket;
  private nearWildflowers!: PooledBucket;
  private nearWildflowersCool!: PooledBucket;
  private nearStones!: PooledBucket;
  private nearReeds!: PooledBucket;
  private nearSedges!: PooledBucket;
  private nearSaplingsConifer!: PooledBucket;
  private nearSaplingsBroad!: PooledBucket;
  private nearSaplingsMtn!: PooledBucket;
  private nearMushrooms!: PooledBucket;
  private nearMushroomsSingle!: PooledBucket;
  private nearMushroomsBrown!: PooledBucket;
  private nearMushroomsBrownSingle!: PooledBucket;
  private nearMushroomsChanterelle!: PooledBucket;
  private nearMushroomsChanterelleSingle!: PooledBucket;
  private nearMushroomsShelf!: PooledBucket;
  private nearMushroomsPale!: PooledBucket;
  private nearMushroomsFlat!: PooledBucket;
  private nearMushroomsHoney!: PooledBucket;
  private nearJunipers!: PooledBucket;
  private nearMaquisBushes!: PooledBucket;
  private nearRosemaries!: PooledBucket;
  private nearGoldenGrasses!: PooledBucket;
  private nearThornBushes!: PooledBucket;
  private nearTermiteMounds!: PooledBucket;
  private nearRedOatGrasses!: PooledBucket;
  private nearElephantGrasses!: PooledBucket;
  private nearBleachedBranches!: PooledBucket;
  private nearGraniteOutcrops!: PooledBucket;
  private nearDesertShrubs!: PooledBucket;
  private nearPomegranates!: PooledBucket;
  private nearFigs!: PooledBucket;
  private nearOleanders!: PooledBucket;
  private nearTamarisks!: PooledBucket;
  private nearSaltbushes!: PooledBucket;
  private nearCamelThorns!: PooledBucket;
  private nearFallenFronds!: PooledBucket;
  private nearTropicalFerns!: PooledBucket;
  private nearLianas!: PooledBucket;
  private nearHeathers!: PooledBucket;
  private nearBlueberries!: PooledBucket;
  private nearAlpineMosses!: PooledBucket;
  private nearWoodlandMosses!: PooledBucket;
  private nearLeafLitters!: PooledBucket;
  private nearConiferLitters!: PooledBucket;
  private nearWoodlandClovers!: PooledBucket;
  private nearLichenBoulders!: PooledBucket;
  private nearSnowBushes!: PooledBucket;
  private nearFrostedGrass!: PooledBucket;
  private nearFrozenSeedHeads!: PooledBucket;
  private nearHardyWhiteFlowers!: PooledBucket;
  private nearSnowStones!: PooledBucket;
  private nearSnowJunipers!: PooledBucket;
  private farGrass!: PooledBucket;
  private farTallGrass!: PooledBucket;
  private farWildflowers!: PooledBucket;

  private lastScanX = Infinity;
  private lastScanZ = Infinity;
  private lastScanTime = -10;
  private lastPackX = Infinity;
  private lastPackZ = Infinity;
  private lastPackYaw = Infinity;
  private lastPackPitch = Infinity;
  private packDirty = true;
  private lastPackedCellSig = '';
  private activeCounts: VegetationCounts = { nearTrees: 0, midClumps: 0, undergrowth: 0 };
  private lastPlayerX = Infinity;
  private lastPlayerZ = Infinity;
  private lastMoveTime = -1;
  private playerSpeedMps = 0;
  private visibleNearScratch: Array<{ cell: CachedCell; distSq: number }> = [];
  private visibleFarScratch: Array<{ cell: FarGrassCell; distSq: number }> = [];

  constructor(
    scene: THREE.Scene,
    foliage: FoliageTextureSet,
    bark: THREE.Texture,
    sampler: HeightSampler,
    cfg: AppConfig,
    boulderTex?: THREE.Texture,
  ) {
    this.sampler = sampler;
    this.cfg = cfg;
    this.uniforms.uNearRadius.value = cfg.FOREST_NEAR_RADIUS_M;
    this.uniforms.uSnowFrostTex.value = foliage.snowFrostOverlay ?? this.fallbackSnowFrostTex;

    this.cardGeo = buildCrossedTreeCardGeometry();
    this.matGeo = buildGroundMatGeometry();
    this.boulderGeo = buildLowPolyBoulderGeometry();
    this.mossGeo = buildMossCushionGeometry();
    // Centered capped splintered fallen log variants; all stumps use X-plane cardGeo matching trees
    this.logGeo = buildCenteredLogGeometry();
    this.logMossyGeo = buildMossyDecayedLogGeometry();
    this.logBranchGeo = buildBrokenBranchLogGeometry();

    this.coniferMat = makeFoliageBandMaterial(foliage.conifer, this.uniforms, 0.0, 'near', 0.032, false);
    this.broadMat = makeFoliageBandMaterial(foliage.broadleaf, this.uniforms, 0.0, 'near', 0.036, true);
    this.birchMat = makeFoliageBandMaterial(foliage.birch, this.uniforms, 0.0, 'near', 0.040, true);
    this.dwarfMat = makeFoliageBandMaterial(foliage.dwarfPine, this.uniforms, 0.02, 'near', 0.026, false);
    this.pineMat = makeFoliageBandMaterial(foliage.pine, this.uniforms, 0.0, 'near', 0.028, false);
    this.willowMat = makeFoliageBandMaterial(foliage.willow, this.uniforms, 0.0, 'near', 0.050, true);
    this.autumnMat = makeFoliageBandMaterial(foliage.autumnBroadleaf, this.uniforms, 0.0, 'near', 0.036, true);
    this.deadTreeMat = makeFoliageBandMaterial(foliage.deadTree, this.uniforms, 0.0, 'near');
    this.fallenLogMat = makeFallenLogMaterial(bark, this.uniforms, 'fallen-log');
    this.stumpMat = makeFoliageBandMaterial(foliage.stump ?? bark, this.uniforms, 0.0, 'near', 0.0, false, {
      snowMap: foliage.stumpSnow,
    });
    this.stumpSnagMat = makeFoliageBandMaterial(foliage.stumpSnag ?? bark, this.uniforms, 0.0, 'near', 0.0, false, {
      snowMap: foliage.stumpSnagSnow,
    });
    this.deadBranchMat = makeFoliageBandMaterial(foliage.deadBranch, this.uniforms, 0.0, 'micro');
    this.barkDebrisMat = makeFoliageBandMaterial(foliage.barkDebris, this.uniforms, 0.0, 'micro');
    this.bushMat = makeFoliageBandMaterial(foliage.bush, this.uniforms, 0.055, 'shrub');
    this.fernMat = makeFoliageBandMaterial(foliage.fern, this.uniforms, 0.105, 'shrub');
    this.fernShadeMat = makeFoliageBandMaterial(foliage.fernShade, this.uniforms, 0.095, 'shrub');
    this.grassMat = makeFoliageBandMaterial(foliage.grassTuft, this.uniforms, 0.125, 'shrub');
    this.broadGrassMat = makeFoliageBandMaterial(foliage.broadGrass, this.uniforms, 0.115, 'shrub');
    this.tallGrassMat = makeFoliageBandMaterial(foliage.tallGrass, this.uniforms, 0.145, 'shrub');
    this.dryTuftMat = makeFoliageBandMaterial(foliage.dryTuft, this.uniforms, 0.105, 'shrub');
    this.wildflowerMat = makeFoliageBandMaterial(foliage.wildflower, this.uniforms, 0.115, 'micro');
    this.wildflowerCoolMat = makeFoliageBandMaterial(foliage.wildflowerCool, this.uniforms, 0.105, 'micro');
    this.stoneMat = new THREE.MeshLambertMaterial({
      color: 0xefefef,
      map: boulderTex ?? null,
      vertexColors: true,
      flatShading: true,
    });
    this.reedMat = makeFoliageBandMaterial(foliage.shoreReed, this.uniforms, 0.130, 'shrub');
    this.sedgeMat = makeFoliageBandMaterial(foliage.sedge, this.uniforms, 0.110, 'shrub');
    this.saplingConiferMat = makeFoliageBandMaterial(foliage.conifer, this.uniforms, 0.036, 'shrub');
    this.saplingBroadMat = makeFoliageBandMaterial(foliage.broadleaf, this.uniforms, 0.038, 'shrub');
    this.saplingMtnMat = makeFoliageBandMaterial(foliage.mtnSapling, this.uniforms, 0.036, 'shrub');
    this.mushroomMat = makeFoliageBandMaterial(foliage.mushroom, this.uniforms, 0.0, 'micro');
    this.mushroomSingleMat = makeFoliageBandMaterial(foliage.mushroomSingle, this.uniforms, 0.0, 'micro');
    this.mushroomBrownMat = makeFoliageBandMaterial(foliage.mushroomBrown, this.uniforms, 0.0, 'micro');
    this.mushroomBrownSingleMat = makeFoliageBandMaterial(foliage.mushroomBrownSingle, this.uniforms, 0.0, 'micro');
    this.mushroomChanterelleMat = makeFoliageBandMaterial(foliage.mushroomChanterelle, this.uniforms, 0.0, 'micro');
    this.mushroomChanterelleSingleMat = makeFoliageBandMaterial(foliage.mushroomChanterelleSingle, this.uniforms, 0.0, 'micro');
    this.mushroomShelfMat = makeFoliageBandMaterial(foliage.mushroomShelf, this.uniforms, 0.0, 'micro');
    this.mushroomPaleMat = makeFoliageBandMaterial(foliage.mushroomPale, this.uniforms, 0.0, 'micro');
    this.mushroomFlatMat = makeFoliageBandMaterial(foliage.mushroomFlat, this.uniforms, 0.0, 'micro');
    this.mushroomHoneyMat = makeFoliageBandMaterial(foliage.mushroomHoney, this.uniforms, 0.0, 'micro');
    this.juniperMat = makeFoliageBandMaterial(foliage.juniper, this.uniforms, 0.032, 'shrub');
    this.maquisBushMat = makeFoliageBandMaterial(foliage.maquisBush, this.uniforms, 0.030, 'shrub');
    this.rosemaryMat = makeFoliageBandMaterial(foliage.rosemary, this.uniforms, 0.068, 'shrub');
    this.goldenGrassMat = makeFoliageBandMaterial(foliage.goldenGrass, this.uniforms, 0.085, 'shrub');
    this.thornBushMat = makeFoliageBandMaterial(foliage.thornBush, this.uniforms, 0.028, 'shrub');
    this.termiteMoundMat = makeFoliageBandMaterial(foliage.termiteMound, this.uniforms, 0.0, 'shrub');
    this.redOatGrassMat = makeFoliageBandMaterial(foliage.redOatGrass ?? foliage.goldenGrass, this.uniforms, 0.092, 'shrub');
    this.elephantGrassMat = makeFoliageBandMaterial(foliage.elephantGrass ?? foliage.goldenGrass, this.uniforms, 0.135, 'shrub');
    this.bleachedBranchMat = makeFoliageBandMaterial(foliage.bleachedBranch ?? foliage.deadBranch, this.uniforms, 0.0, 'shrub');
    this.graniteOutcropMat = makeFoliageBandMaterial(foliage.graniteOutcrop ?? foliage.lichenBoulder, this.uniforms, 0.0, 'shrub');
    this.desertShrubMat = makeFoliageBandMaterial(foliage.desertShrub, this.uniforms, 0.030, 'shrub');
    this.pomegranateMat = makeFoliageBandMaterial(foliage.pomegranate, this.uniforms, 0.030, 'shrub');
    this.figMat = makeFoliageBandMaterial(foliage.fig, this.uniforms, 0.028, 'shrub');
    this.oleanderMat = makeFoliageBandMaterial(foliage.oleander, this.uniforms, 0.034, 'shrub');
    this.tamariskMat = makeFoliageBandMaterial(foliage.tamarisk, this.uniforms, 0.036, 'shrub');
    this.saltbushMat = makeFoliageBandMaterial(foliage.saltbush, this.uniforms, 0.024, 'shrub');
    this.camelThornMat = makeFoliageBandMaterial(foliage.camelThorn, this.uniforms, 0.024, 'shrub');
    this.fallenFrondMat = makeFoliageBandMaterial(foliage.fallenFrond, this.uniforms, 0.008, 'shrub');
    this.tropicalFernMat = makeFoliageBandMaterial(foliage.tropicalFern, this.uniforms, 0.062, 'shrub');
    this.lianaMat = makeFoliageBandMaterial(foliage.liana, this.uniforms, 0.038, 'shrub');
    this.heatherMat = makeFoliageBandMaterial(foliage.heather, this.uniforms, 0.085, 'shrub');
    this.blueberryMat = makeFoliageBandMaterial(foliage.blueberry, this.uniforms, 0.075, 'shrub');
    this.alpineMossMat = makeFoliageBandMaterial(foliage.alpineMoss, this.uniforms, 0.0, 'shrub');
    this.woodlandMossMat = makeFoliageBandMaterial(foliage.woodlandMoss, this.uniforms, 0.0, 'shrub');
    this.leafLitterMat = makeFoliageBandMaterial(foliage.leafLitter, this.uniforms, 0.0, 'shrub');
    this.coniferLitterMat = makeFoliageBandMaterial(foliage.coniferLitter, this.uniforms, 0.0, 'shrub');
    this.woodlandCloverMat = makeFoliageBandMaterial(foliage.woodlandClover, this.uniforms, 0.070, 'micro');
    this.lichenBoulderMat = makeFoliageBandMaterial(foliage.lichenBoulder, this.uniforms, 0.0, 'shrub');
    this.snowBushMat = makeFoliageBandMaterial(foliage.snowBush, this.uniforms, 0.045, 'shrub', 0.0, false, { alreadySnowy: true });
    this.frostedGrassMat = makeFoliageBandMaterial(foliage.frostedGrass, this.uniforms, 0.095, 'shrub', 0.0, false, { alreadySnowy: true });
    this.frozenSeedHeadMat = makeFoliageBandMaterial(foliage.frozenSeedHead, this.uniforms, 0.085, 'shrub', 0.0, false, { alreadySnowy: true });
    this.hardyWhiteFlowerMat = makeFoliageBandMaterial(foliage.hardyWhiteFlower, this.uniforms, 0.085, 'micro', 0.0, false, { alreadySnowy: true });
    this.snowStoneMat = makeFoliageBandMaterial(foliage.snowStone, this.uniforms, 0.0, 'shrub', 0.0, false, { alreadySnowy: true });
    this.snowJuniperMat = makeFoliageBandMaterial(foliage.snowJuniper, this.uniforms, 0.028, 'shrub', 0.0, false, { alreadySnowy: true });
    this.farGrassMat = makeFoliageBandMaterial(foliage.grassTuft, this.uniforms, 0.085, 'farGrass');
    this.farTallGrassMat = makeFoliageBandMaterial(foliage.tallGrass, this.uniforms, 0.105, 'farGrass');
    this.farWildflowerMat = makeFoliageBandMaterial(foliage.wildflower, this.uniforms, 0.080, 'farGrass');

    this.foliageRef = foliage;
    this.coniferDepthMat = makeVegSwayDepthMaterial(this.foliageRef.conifer, this.uniforms, 0.0);
    this.broadDepthMat = makeVegSwayDepthMaterial(this.foliageRef.broadleaf, this.uniforms, 0.0);
    this.birchDepthMat = makeVegSwayDepthMaterial(this.foliageRef.birch, this.uniforms, 0.0);
    this.dwarfDepthMat = makeVegSwayDepthMaterial(this.foliageRef.dwarfPine, this.uniforms, 0.020);
    this.pineDepthMat = makeVegSwayDepthMaterial(this.foliageRef.pine, this.uniforms, 0.0);
    this.willowDepthMat = makeVegSwayDepthMaterial(this.foliageRef.willow, this.uniforms, 0.0);
    this.autumnDepthMat = makeVegSwayDepthMaterial(this.foliageRef.autumnBroadleaf, this.uniforms, 0.0);
    this.deadTreeDepthMat = makeVegSwayDepthMaterial(this.foliageRef.deadTree, this.uniforms, 0.0);
    this.bushDepthMat = makeVegSwayDepthMaterial(this.foliageRef.bush, this.uniforms, 0.055);
    this.saplingConiferDepthMat = makeVegSwayDepthMaterial(this.foliageRef.conifer, this.uniforms, 0.036);
    this.saplingBroadDepthMat = makeVegSwayDepthMaterial(this.foliageRef.broadleaf, this.uniforms, 0.038);
    this.saplingMtnDepthMat = makeVegSwayDepthMaterial(this.foliageRef.mtnSapling, this.uniforms, 0.036);
    this.juniperDepthMat = makeVegSwayDepthMaterial(this.foliageRef.juniper, this.uniforms, 0.032);
    this.snowBushDepthMat = makeVegSwayDepthMaterial(this.foliageRef.snowBush, this.uniforms, 0.045);
    this.snowJuniperDepthMat = makeVegSwayDepthMaterial(this.foliageRef.snowJuniper, this.uniforms, 0.028);
    this.stumpDepthMat = makeVegSwayDepthMaterial(this.foliageRef.stump ?? bark, this.uniforms, 0.0);
    this.stumpSnagDepthMat = makeVegSwayDepthMaterial(this.foliageRef.stumpSnag ?? bark, this.uniforms, 0.0);
    this.depthMats.push(
      this.coniferDepthMat,
      this.broadDepthMat,
      this.birchDepthMat,
      this.dwarfDepthMat,
      this.pineDepthMat,
      this.willowDepthMat,
      this.autumnDepthMat,
      this.deadTreeDepthMat,
      this.bushDepthMat,
      this.saplingConiferDepthMat,
      this.saplingBroadDepthMat,
      this.saplingMtnDepthMat,
      this.juniperDepthMat,
      this.snowBushDepthMat,
      this.snowJuniperDepthMat,
      this.stumpDepthMat,
      this.stumpSnagDepthMat,
    );

    this.allocatePools();

    this.group.name = 'vegetation';
    scene.add(this.group);
  }

  private makeBucket(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    capacity: number,
    hasColor = false,
    castShadow = false,
    receiveShadow = true,
    customDepthMaterial?: THREE.Material,
  ): PooledBucket {
    const cap = Math.max(64, Math.round(capacity));
    const mesh = new THREE.InstancedMesh(geo, mat, cap);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false; // Per-cell CPU frustum culling fills only visible instances
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    if (customDepthMaterial) mesh.customDepthMaterial = customDepthMaterial;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (hasColor) {
      const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      colAttr.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = colAttr;
    }
    this.group.add(mesh);
    return { mesh, capacity: cap, used: 0, hasColor };
  }

  private disposeBucket(b: PooledBucket | undefined): void {
    if (!b) return;
    this.group.remove(b.mesh);
    b.mesh.dispose();
  }

  private allocatePools(): void {
    this.disposeBucket(this.nearConifers);
    this.disposeBucket(this.nearBroads);
    this.disposeBucket(this.nearBirches);
    this.disposeBucket(this.nearDwarves);
    this.disposeBucket(this.nearPines);
    this.disposeBucket(this.nearWillows);
    this.disposeBucket(this.nearAutumns);
    this.disposeBucket(this.nearDeadTrees);
    this.disposeBucket(this.nearFallenLogs);
    this.disposeBucket(this.nearLogsMossy);
    this.disposeBucket(this.nearLogsBranch);
    this.disposeBucket(this.nearStumps);
    this.disposeBucket(this.nearStumpsSnag);
    this.disposeBucket(this.nearDeadBranches);
    this.disposeBucket(this.nearBarkDebris);
    this.disposeBucket(this.nearBushes);
    this.disposeBucket(this.nearFerns);
    this.disposeBucket(this.nearFernsShade);
    this.disposeBucket(this.nearGrass);
    this.disposeBucket(this.nearBroadGrass);
    this.disposeBucket(this.nearTallGrass);
    this.disposeBucket(this.nearDryTufts);
    this.disposeBucket(this.nearWildflowers);
    this.disposeBucket(this.nearWildflowersCool);
    this.disposeBucket(this.nearStones);
    this.disposeBucket(this.nearReeds);
    this.disposeBucket(this.nearSedges);
    this.disposeBucket(this.nearSaplingsConifer);
    this.disposeBucket(this.nearSaplingsBroad);
    this.disposeBucket(this.nearSaplingsMtn);
    this.disposeBucket(this.nearMushrooms);
    this.disposeBucket(this.nearMushroomsSingle);
    this.disposeBucket(this.nearMushroomsBrown);
    this.disposeBucket(this.nearMushroomsBrownSingle);
    this.disposeBucket(this.nearMushroomsChanterelle);
    this.disposeBucket(this.nearMushroomsChanterelleSingle);
    this.disposeBucket(this.nearMushroomsShelf);
    this.disposeBucket(this.nearMushroomsPale);
    this.disposeBucket(this.nearMushroomsFlat);
    this.disposeBucket(this.nearMushroomsHoney);
    this.disposeBucket(this.nearJunipers);
    this.disposeBucket(this.nearHeathers);
    this.disposeBucket(this.nearBlueberries);
    this.disposeBucket(this.nearAlpineMosses);
    this.disposeBucket(this.nearWoodlandMosses);
    this.disposeBucket(this.nearLeafLitters);
    this.disposeBucket(this.nearConiferLitters);
    this.disposeBucket(this.nearWoodlandClovers);
    this.disposeBucket(this.nearLichenBoulders);
    this.disposeBucket(this.nearSnowBushes);
    this.disposeBucket(this.nearFrostedGrass);
    this.disposeBucket(this.nearFrozenSeedHeads);
    this.disposeBucket(this.nearHardyWhiteFlowers);
    this.disposeBucket(this.nearSnowStones);
    this.disposeBucket(this.nearSnowJunipers);
    this.disposeBucket(this.farGrass);
    this.disposeBucket(this.farTallGrass);
    this.disposeBucket(this.farWildflowers);

    const nearCap = Math.max(256, this.cfg.MAX_NEAR_TREES);

    this.nearConifers = this.makeBucket(this.cardGeo, this.coniferMat, nearCap, false, true, true, this.coniferDepthMat);
    this.nearBroads = this.makeBucket(this.cardGeo, this.broadMat, nearCap, false, true, true, this.broadDepthMat);
    this.nearBirches = this.makeBucket(this.cardGeo, this.birchMat, Math.ceil(nearCap * 0.65), false, true, true, this.birchDepthMat);
    this.nearDwarves = this.makeBucket(this.cardGeo, this.dwarfMat, Math.ceil(nearCap * 0.55), false, true, true, this.dwarfDepthMat);
    this.nearPines = this.makeBucket(this.cardGeo, this.pineMat, Math.ceil(nearCap * 0.45), false, true, true, this.pineDepthMat);
    this.nearWillows = this.makeBucket(this.cardGeo, this.willowMat, Math.ceil(nearCap * 0.25), false, true, true, this.willowDepthMat);
    this.nearAutumns = this.makeBucket(this.cardGeo, this.autumnMat, Math.ceil(nearCap * 0.45), false, true, true, this.autumnDepthMat);
    this.nearDeadTrees = this.makeBucket(this.cardGeo, this.deadTreeMat, Math.ceil(nearCap * 0.22), false, true, true, this.deadTreeDepthMat);
    this.nearFallenLogs = this.makeBucket(this.logGeo, this.fallenLogMat, Math.ceil(nearCap * 0.12), false, true, true);
    this.nearLogsMossy = this.makeBucket(this.logMossyGeo, this.fallenLogMat, Math.ceil(nearCap * 0.12), false, true, true);
    this.nearLogsBranch = this.makeBucket(this.logBranchGeo, this.fallenLogMat, Math.ceil(nearCap * 0.10), false, true, true);
    this.nearStumps = this.makeBucket(this.cardGeo, this.stumpMat, Math.ceil(nearCap * 0.12), false, true, true, this.stumpDepthMat);
    this.nearStumpsSnag = this.makeBucket(this.cardGeo, this.stumpSnagMat, Math.ceil(nearCap * 0.10), false, true, true, this.stumpSnagDepthMat);
    this.nearDeadBranches = this.makeBucket(this.cardGeo, this.deadBranchMat, Math.ceil(nearCap * 0.34));
    this.nearBarkDebris = this.makeBucket(this.matGeo, this.barkDebrisMat, Math.ceil(nearCap * 0.45), false, false, true);
    this.nearBushes = this.makeBucket(this.cardGeo, this.bushMat, Math.ceil(nearCap * 0.55), true, true, true, this.bushDepthMat);
    this.nearFerns = this.makeBucket(this.cardGeo, this.fernMat, Math.ceil(nearCap * 0.72), true);
    this.nearFernsShade = this.makeBucket(this.cardGeo, this.fernShadeMat, Math.ceil(nearCap * 0.65), true);
    this.nearGrass = this.makeBucket(this.cardGeo, this.grassMat, Math.ceil(nearCap * 3.40), true);
    this.nearBroadGrass = this.makeBucket(this.cardGeo, this.broadGrassMat, Math.ceil(nearCap * 1.80), true);
    this.nearTallGrass = this.makeBucket(this.cardGeo, this.tallGrassMat, Math.ceil(nearCap * 2.10), true);
    this.nearDryTufts = this.makeBucket(this.cardGeo, this.dryTuftMat, Math.ceil(nearCap * 0.90), true);
    this.nearWildflowers = this.makeBucket(this.cardGeo, this.wildflowerMat, Math.ceil(nearCap * 1.20), true);
    this.nearWildflowersCool = this.makeBucket(this.cardGeo, this.wildflowerCoolMat, Math.ceil(nearCap * 0.95), true);
    this.nearStones = this.makeBucket(this.boulderGeo, this.stoneMat, Math.ceil(nearCap * 0.35), false, true, true);
    this.nearReeds = this.makeBucket(this.cardGeo, this.reedMat, Math.ceil(nearCap * 0.30));
    this.nearSedges = this.makeBucket(this.cardGeo, this.sedgeMat, Math.ceil(nearCap * 0.30));
    this.nearSaplingsConifer = this.makeBucket(this.cardGeo, this.saplingConiferMat, Math.ceil(nearCap * 0.22), false, true, true, this.saplingConiferDepthMat);
    this.nearSaplingsBroad = this.makeBucket(this.cardGeo, this.saplingBroadMat, Math.ceil(nearCap * 0.22), false, true, true, this.saplingBroadDepthMat);
    this.nearSaplingsMtn = this.makeBucket(this.cardGeo, this.saplingMtnMat, Math.ceil(nearCap * 0.14), false, true, true, this.saplingMtnDepthMat);
    this.nearMushrooms = this.makeBucket(this.cardGeo, this.mushroomMat, Math.ceil(nearCap * 0.24));
    this.nearMushroomsSingle = this.makeBucket(this.cardGeo, this.mushroomSingleMat, Math.ceil(nearCap * 0.22));
    this.nearMushroomsBrown = this.makeBucket(this.cardGeo, this.mushroomBrownMat, Math.ceil(nearCap * 0.20));
    this.nearMushroomsBrownSingle = this.makeBucket(this.cardGeo, this.mushroomBrownSingleMat, Math.ceil(nearCap * 0.18));
    this.nearMushroomsChanterelle = this.makeBucket(this.cardGeo, this.mushroomChanterelleMat, Math.ceil(nearCap * 0.18));
    this.nearMushroomsChanterelleSingle = this.makeBucket(this.cardGeo, this.mushroomChanterelleSingleMat, Math.ceil(nearCap * 0.16));
    this.nearMushroomsShelf = this.makeBucket(this.cardGeo, this.mushroomShelfMat, Math.ceil(nearCap * 0.22));
    this.nearMushroomsPale = this.makeBucket(this.cardGeo, this.mushroomPaleMat, Math.ceil(nearCap * 0.22));
    this.nearMushroomsFlat = this.makeBucket(this.cardGeo, this.mushroomFlatMat, Math.ceil(nearCap * 0.22));
    this.nearMushroomsHoney = this.makeBucket(this.cardGeo, this.mushroomHoneyMat, Math.ceil(nearCap * 0.22));
    this.nearJunipers = this.makeBucket(this.cardGeo, this.juniperMat, Math.ceil(nearCap * 0.40), false, true, true, this.juniperDepthMat);
    // Mediterranean & warm-belt scrub/prop buckets keep castShadow=false to avoid adding new dynamic shadows
    this.nearMaquisBushes = this.makeBucket(this.cardGeo, this.maquisBushMat, Math.ceil(nearCap * 0.40));
    this.nearRosemaries = this.makeBucket(this.cardGeo, this.rosemaryMat, Math.ceil(nearCap * 0.40));
    this.nearGoldenGrasses = this.makeBucket(this.cardGeo, this.goldenGrassMat, Math.ceil(nearCap * 0.85));
    this.nearThornBushes = this.makeBucket(this.cardGeo, this.thornBushMat, Math.ceil(nearCap * 0.35));
    this.nearTermiteMounds = this.makeBucket(this.cardGeo, this.termiteMoundMat, Math.ceil(nearCap * 0.16));
    this.nearRedOatGrasses = this.makeBucket(this.cardGeo, this.redOatGrassMat, Math.ceil(nearCap * 0.85));
    this.nearElephantGrasses = this.makeBucket(this.cardGeo, this.elephantGrassMat, Math.ceil(nearCap * 0.42));
    this.nearBleachedBranches = this.makeBucket(this.cardGeo, this.bleachedBranchMat, Math.ceil(nearCap * 0.22));
    this.nearGraniteOutcrops = this.makeBucket(this.cardGeo, this.graniteOutcropMat, Math.ceil(nearCap * 0.12));
    this.nearDesertShrubs = this.makeBucket(this.cardGeo, this.desertShrubMat, Math.ceil(nearCap * 0.25));
    this.nearPomegranates = this.makeBucket(this.cardGeo, this.pomegranateMat, Math.ceil(nearCap * 0.22));
    this.nearFigs = this.makeBucket(this.cardGeo, this.figMat, Math.ceil(nearCap * 0.20));
    this.nearOleanders = this.makeBucket(this.cardGeo, this.oleanderMat, Math.ceil(nearCap * 0.24));
    this.nearTamarisks = this.makeBucket(this.cardGeo, this.tamariskMat, Math.ceil(nearCap * 0.22));
    this.nearSaltbushes = this.makeBucket(this.cardGeo, this.saltbushMat, Math.ceil(nearCap * 0.24));
    this.nearCamelThorns = this.makeBucket(this.cardGeo, this.camelThornMat, Math.ceil(nearCap * 0.22));
    this.nearFallenFronds = this.makeBucket(this.cardGeo, this.fallenFrondMat, Math.ceil(nearCap * 0.24));
    this.nearTropicalFerns = this.makeBucket(this.cardGeo, this.tropicalFernMat, Math.ceil(nearCap * 0.72));
    this.nearLianas = this.makeBucket(this.cardGeo, this.lianaMat, Math.ceil(nearCap * 0.42));
    this.nearHeathers = this.makeBucket(this.cardGeo, this.heatherMat, Math.ceil(nearCap * 0.45));
    this.nearBlueberries = this.makeBucket(this.cardGeo, this.blueberryMat, Math.ceil(nearCap * 0.45));
    this.nearAlpineMosses = this.makeBucket(this.cardGeo, this.alpineMossMat, Math.ceil(nearCap * 0.45));
    this.nearWoodlandMosses = this.makeBucket(this.mossGeo, this.woodlandMossMat, Math.ceil(nearCap * 0.72), false, false, true);
    this.nearLeafLitters = this.makeBucket(this.matGeo, this.leafLitterMat, Math.ceil(nearCap * 0.78), false, false, true);
    this.nearConiferLitters = this.makeBucket(this.matGeo, this.coniferLitterMat, Math.ceil(nearCap * 0.78), false, false, true);
    this.nearWoodlandClovers = this.makeBucket(this.cardGeo, this.woodlandCloverMat, Math.ceil(nearCap * 0.50), false, false, true);
    this.nearLichenBoulders = this.makeBucket(this.cardGeo, this.lichenBoulderMat, Math.ceil(nearCap * 0.35), false, true, true);
    this.nearSnowBushes = this.makeBucket(this.cardGeo, this.snowBushMat, Math.ceil(nearCap * 0.45), false, true, true, this.snowBushDepthMat);
    this.nearFrostedGrass = this.makeBucket(this.cardGeo, this.frostedGrassMat, Math.ceil(nearCap * 0.65));
    this.nearFrozenSeedHeads = this.makeBucket(this.cardGeo, this.frozenSeedHeadMat, Math.ceil(nearCap * 0.35));
    this.nearHardyWhiteFlowers = this.makeBucket(this.cardGeo, this.hardyWhiteFlowerMat, Math.ceil(nearCap * 0.30));
    this.nearSnowStones = this.makeBucket(this.cardGeo, this.snowStoneMat, Math.ceil(nearCap * 0.35), false, true, true);
    this.nearSnowJunipers = this.makeBucket(this.cardGeo, this.snowJuniperMat, Math.ceil(nearCap * 0.40), false, true, true, this.snowJuniperDepthMat);
    this.farGrass = this.makeBucket(this.cardGeo, this.farGrassMat, 5500, true, false, false);
    this.farTallGrass = this.makeBucket(this.cardGeo, this.farTallGrassMat, 3200, true, false, false);
    this.farWildflowers = this.makeBucket(this.cardGeo, this.farWildflowerMat, 1500, true, false, false);
  }

  /** Shifts savanna grasses between dry golden straw/copper and wet-season fresh green (zero shader recompile). */
  setSavannaWetSeason(wet01: number): void {
    const w = clamp(wet01, 0, 1);
    // Hot dry savanna palette: golden-amber straw in dry season, warm olive-gold in wet season (never lime green)
    this.redOatGrassMat.color.setRGB(
      1.18 - w * 0.22,
      0.92 - w * 0.04,
      0.48 - w * 0.02,
    );
    this.goldenGrassMat.color.setRGB(
      1.20 - w * 0.26,
      0.90 - w * 0.04,
      0.44 - w * 0.02,
    );
    this.elephantGrassMat.color.setRGB(
      1.04 - w * 0.24,
      0.88 - w * 0.04,
      0.48 - w * 0.04,
    );
  }

  applyConfig(cfg: AppConfig): void {
    const needRealloc = cfg.MAX_NEAR_TREES > this.nearConifers.capacity;
    this.cfg = cfg;
    if (needRealloc) this.allocatePools();
    this.invalidateCells();
  }

  /** When true, emits only procedural bushes/grass/ferns/flowers/logs near the player (baked trees handle all trees). */
  setUndergrowthOnly(on: boolean): void {
    if (this.undergrowthOnly === on) return;
    this.undergrowthOnly = on;
    this.invalidateCells();
  }

  setQualityScale(densityScale: number, radiusScale: number): void {
    const nextD = clamp(densityScale, 0.0, 1.5);
    const nextR = clamp(radiusScale, 0.4, 1.0);
    if (
      Math.abs(nextD - this.qualityDensityScale) < 0.02 &&
      Math.abs(nextR - this.qualityRadiusScale) < 0.02
    ) {
      return;
    }
    this.qualityDensityScale = nextD;
    this.qualityRadiusScale = nextR;
    this.invalidateCells();
  }

  setUndergrowthDensityScale(densityScale: number): void {
    this.setQualityScale(densityScale, this.qualityRadiusScale);
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  setChunkField(key: string, minX: number, minZ: number, sizeM: number, field: ForestField): void {
    const prev = this.fields.get(key);
    const entry = { minX, minZ, sizeM, field };
    this.fields.set(key, entry);
    this.lastFieldHit = entry;
    if (prev && prev.minX === minX && prev.minZ === minZ && prev.sizeM === sizeM && forestDensityOrSpeciesEqual(prev.field, field)) {
      return;
    }
    // Keep old cells visible until replacement cells finish building
    this.invalidateRegion(minX, minZ, sizeM, true);
  }

  private waterSdfFn: ((wx: number, wz: number) => number) | null = null;
  private waterMarginM = 6;

  setWaterExclusion(fn: ((wx: number, wz: number) => number) | null, marginM = 6): void {
    this.waterSdfFn = fn;
    this.waterMarginM = marginM;
    this.invalidateCells();
  }

  /** Provides deterministic map seed & per-sample biome/bank/moisture/slope/season context for ground cover. */
  setGroundContext(
    seed: number,
    provider: ((wx: number, wz: number, out: GroundContext) => void) | null,
  ): void {
    this.mapSeed = seed | 0;
    this.groundContextProvider = provider;
    this.invalidateCells();
  }

  /** Supplies real baked tree trunks so fallen logs and ground plants never poke through trunks. */
  setTreeObstacleProvider(
    fn: ((px: number, pz: number, radiusM: number, out: TrunkCollider[]) => void) | null,
  ): void {
    this.treeObstacleProvider = fn;
  }

  /** Fast check verifying real tall forest trees exist near (wx, wz) before placing forest-floor debris. */
  setHasNearbyTreeProvider(
    fn: ((wx: number, wz: number, radiusM: number) => boolean) | null,
  ): void {
    this.hasNearbyTreeProvider = fn;
  }

  setSnowConfig(enabled: boolean, baseSnowLineM: number): void {
    this.uniforms.uSnowEnabled.value = enabled ? 1 : 0;
    this.uniforms.uSnowLineM.value = baseSnowLineM;
  }

  setCloudShadowState(
    tex: THREE.Texture | null,
    offset: THREE.Vector2,
    scale: number,
    coverage: number,
    on: number,
  ): void {
    this.uniforms.uCloudShadowTex.value = tex ?? this.fallbackCloudTex;
    this.uniforms.uCloudShadowOffset.value.copy(offset);
    this.uniforms.uCloudShadowScale.value = scale;
    this.uniforms.uCloudCoverage.value = coverage;
    this.uniforms.uCloudShadowsOn.value = on;
  }

  setSunnyGlades(sites: ReadonlyArray<SunnyGladeSite>): void {
    this.sunnyGlades = sites.slice(0, MAX_ACTIVE_GLADES);
    this.uniforms.uGladeCount.value = this.sunnyGlades.length;
    const arr = this.uniforms.uGladeCenters.value;
    for (let i = 0; i < MAX_ACTIVE_GLADES; i++) {
      const s = this.sunnyGlades[i];
      if (s) arr[i].set(s.cx, s.cz, s.radiusM * s.aspect * 0.92, 1);
      else arr[i].set(0, 0, 1, 0);
    }
    this.invalidateCells();
  }

  getSunnyGlades(): ReadonlyArray<SunnyGladeSite> {
    return this.sunnyGlades;
  }

  setGladeGoldenFactor(factor01: number): void {
    this.uniforms.uGladeGolden.value = clamp(factor01, 0, 1);
  }

  removeChunk(key: string): void {
    const prev = this.fields.get(key);
    if (!prev) return;
    if (this.lastFieldHit === prev) this.lastFieldHit = null;
    this.fields.delete(key);
    this.invalidateRegion(prev.minX, prev.minZ, prev.sizeM, false);
  }

  invalidateCells(): void {
    this.nearCells.clear();
    this.buildQueue.length = 0;
    this.buildQueuedKeys.clear();
    this.farGrassCells.clear();
    this.farGrassQueue.length = 0;
    this.farGrassQueuedKeys.clear();
    this.lastScanX = Infinity;
    this.lastPackedCellSig = '';
    this.lastPackedFarSig = '';
    this.packDirty = true;
    this.farPackDirty = true;
  }

  private invalidateRegion(minX: number, minZ: number, sizeM: number, markStale: boolean): void {
    const maxX = minX + sizeM;
    const maxZ = minZ + sizeM;
    for (const [k, c] of this.nearCells.entries()) {
      const half = NEAR_CELL_M * 0.5;
      if (c.cx + half >= minX && c.cx - half <= maxX && c.cz + half >= minZ && c.cz - half <= maxZ) {
        if (markStale) c.stale = true;
        else this.nearCells.delete(k);
      }
    }
    for (const [k, c] of this.farGrassCells.entries()) {
      const half = FAR_GRASS_CELL_M * 0.5;
      if (c.cx + half >= minX && c.cx - half <= maxX && c.cz + half >= minZ && c.cz - half <= maxZ) {
        if (markStale) c.stale = true;
        else this.farGrassCells.delete(k);
      }
    }
    this.lastScanX = Infinity;
    if (!markStale) {
      this.packDirty = true;
      this.farPackDirty = true;
    }
  }

  sampleForestAt(wx: number, wz: number): ForestSample | null {
    let base: ForestSample | null = null;
    const cached = this.lastFieldHit;
    if (
      cached &&
      wx >= cached.minX &&
      wx <= cached.minX + cached.sizeM &&
      wz >= cached.minZ &&
      wz <= cached.minZ + cached.sizeM
    ) {
      const u = (wx - cached.minX) / cached.sizeM;
      const v = (wz - cached.minZ) / cached.sizeM;
      base = sampleForestFieldUV(cached.field, u, v);
    } else {
      for (const entry of this.fields.values()) {
        if (
          wx >= entry.minX &&
          wx <= entry.minX + entry.sizeM &&
          wz >= entry.minZ &&
          wz <= entry.minZ + entry.sizeM
        ) {
          this.lastFieldHit = entry;
          const u = (wx - entry.minX) / entry.sizeM;
          const v = (wz - entry.minZ) / entry.sizeM;
          base = sampleForestFieldUV(entry.field, u, v);
          break;
        }
      }
    }

    if (this.sunnyGlades.length > 0) {
      for (let i = 0; i < this.sunnyGlades.length; i++) {
        const g = this.sunnyGlades[i];
        const nd = computeGladeNormDist(wx, wz, g);
        if (nd < 0.88) {
          // Wide open sunny meadow clearing with wildflowers & grass
          const shrubEdge = clamp((nd - 0.35) / 0.55, 0.25, 0.85);
          return {
            density: 0,
            species: SPECIES_BROADLEAF,
            heightM: 18,
            shrubDensity: shrubEdge,
            forestType: FOREST_TYPE_SUNNY_GLADE,
          };
        }
        if (nd < 1.38) {
          // Lush natural framing ring of tall conifers, broadleaf oaks & birches (matches ref images)
          const ringT = 1.0 - Math.abs((nd - 1.12) / 0.26);
          const ringD = clamp(0.62 + ringT * 0.34, 0.58, 0.96);
          const roll = hash2D(Math.floor(wx * 0.08), Math.floor(wz * 0.08), 9613 + g.id);
          const sp =
            roll > 0.62
              ? SPECIES_BROADLEAF
              : roll > 0.42
                ? SPECIES_BIRCH
                : roll > 0.22
                  ? SPECIES_CONIFER
                  : SPECIES_PINE;
          return {
            density: Math.max(base?.density ?? 0, ringD),
            species: sp,
            heightM: Math.max(base?.heightM ?? 20, 22 + roll * 9),
            shrubDensity: Math.max(base?.shrubDensity ?? 0.5, 0.72),
            forestType: base?.forestType ?? FOREST_TYPE_SUNNY_GLADE,
          };
        }
      }
    }

    return base;
  }

  private buildCachedCell(cellX: number, cellZ: number): CachedCell | null {
    const cellSize = NEAR_CELL_M;
    const cx = (cellX + 0.5) * cellSize;
    const cz = (cellZ + 0.5) * cellSize;
    const centerH = this.sampler.heightAt(cx, cz);
    if (centerH === null) return null;

    const effDensity = clamp(this.cfg.FOREST_DENSITY_SCALE * this.qualityDensityScale, 0.0, 2.0);
    if (effDensity <= 0.01) {
      const empty = new Float32Array(0);
      return {
        key: `near:${cellX},${cellZ}`,
        cellX,
        cellZ,
        cx,
        cy: centerH,
        cz,
        radius: cellSize * 0.72,
        conifers: empty,
        broads: empty,
        birches: empty,
        dwarves: empty,
        pines: empty,
        willows: empty,
        autumns: empty,
        deadTrees: empty,
        fallenLogs: empty,
        logsMossy: empty,
        logsBranch: empty,
        stumps: empty,
        stumpsSnag: empty,
        deadBranches: empty,
        barkDebris: empty,
        bushes: empty,
        ferns: empty,
        fernsShade: empty,
        grass: empty,
        broadGrass: empty,
        tallGrass: empty,
        dryTufts: empty,
        wildflowers: empty,
        wildflowersCool: empty,
        stones: empty,
        reeds: empty,
        sedges: empty,
        saplingsConifer: empty,
        saplingsBroad: empty,
        saplingsMtn: empty,
        mushrooms: empty,
        mushroomsSingle: empty,
        mushroomsBrown: empty,
        mushroomsBrownSingle: empty,
        mushroomsChanterelle: empty,
        mushroomsChanterelleSingle: empty,
        mushroomsShelf: empty,
        mushroomsPale: empty,
        mushroomsFlat: empty,
        mushroomsHoney: empty,
        junipers: empty,
        maquisBushes: empty,
        rosemaries: empty,
        goldenGrasses: empty,
        thornBushes: empty,
        termiteMounds: empty,
        redOatGrasses: empty,
        elephantGrasses: empty,
        bleachedBranches: empty,
        graniteOutcrops: empty,
        desertShrubs: empty,
        pomegranates: empty,
        figs: empty,
        oleanders: empty,
        tamarisks: empty,
        saltbushes: empty,
        camelThorns: empty,
        fallenFronds: empty,
        tropicalFerns: empty,
        lianas: empty,
        heathers: empty,
        blueberries: empty,
        alpineMosses: empty,
        woodlandMosses: empty,
        leafLitters: empty,
        coniferLitters: empty,
        woodlandClovers: empty,
        lichenBoulders: empty,
        snowBushes: empty,
        frostedGrass: empty,
        frozenSeedHeads: empty,
        hardyWhiteFlowers: empty,
        snowStones: empty,
        snowJunipers: empty,
        bushesCol: empty,
        fernsCol: empty,
        fernsShadeCol: empty,
        grassCol: empty,
        broadGrassCol: empty,
        tallGrassCol: empty,
        dryTuftsCol: empty,
        wildflowersCol: empty,
        wildflowersCoolCol: empty,
        trunksColl: [],
        logsColl: [],
        casters: [],
        torchPropCasters: [],
        torchStumps: [],
        torchRocks: [],
        treeCount: 0,
        undergrowthCount: 0,
      };
    }
    const maxPerCell = this.undergrowthOnly ? 3400 : 3600;
    const ctx = this._groundCtx;

    // Gather real nearby tree trunks (from BakedTreeRenderer when active) for trunk/log overlap rejection
    const obstacles = this._obstaclesScratch;
    obstacles.length = 0;
    if (this.treeObstacleProvider) {
      this.treeObstacleProvider(cx, cz, cellSize * 0.85, obstacles);
    }

    const instances = generateCellInstances({
      cellX,
      cellZ,
      cellSizeM: cellSize,
      band: 'near',
      densityScale: effDensity,
      maxInstances: maxPerCell,
      seed: this.mapSeed,
      sampleAt: (wx, wz) => {
        const base = this.sampleForestAt(wx, wz);
        if (!base || !this.groundContextProvider) return base;
        ctx.biomeCode = undefined;
        ctx.bankCode = undefined;
        ctx.bankWeight = undefined;
        ctx.moisture = undefined;
        ctx.altRatio = undefined;
        ctx.slopeDeg = undefined;
        ctx.waterDistM = undefined;
        ctx.valley = undefined;
        ctx.snowCoverage = undefined;
        ctx.snowDeep = undefined;
        ctx.season = undefined;
        ctx.absLat = undefined;
        ctx.tempNorm = undefined;
        ctx.isExcluded = undefined;
        ctx.nearRottingWood = undefined;
        this.groundContextProvider(wx, wz, ctx);
        if (ctx.biomeCode !== undefined) base.biomeCode = ctx.biomeCode;
        if (ctx.bankCode !== undefined) base.bankCode = ctx.bankCode;
        if (ctx.bankWeight !== undefined) base.bankWeight = ctx.bankWeight;
        if (ctx.moisture !== undefined) base.moisture = ctx.moisture;
        if (ctx.altRatio !== undefined) base.altRatio = ctx.altRatio;
        if (ctx.slopeDeg !== undefined) base.slopeDeg = ctx.slopeDeg;
        if (ctx.waterDistM !== undefined) base.waterDistM = ctx.waterDistM;
        if (ctx.valley !== undefined) base.valley = ctx.valley;
        if (ctx.snowCoverage !== undefined) base.snowCoverage = ctx.snowCoverage;
        if (ctx.snowDeep !== undefined) base.snowDeep = ctx.snowDeep;
        if (ctx.season !== undefined) base.season = ctx.season;
        if (ctx.absLat !== undefined) base.absLat = ctx.absLat;
        if (ctx.tempNorm !== undefined) base.tempNorm = ctx.tempNorm;
        if (ctx.isExcluded !== undefined) base.isExcluded = ctx.isExcluded;
        if (ctx.nearRottingWood !== undefined) base.nearRottingWood = ctx.nearRottingWood;
        return base;
      },
      hasNearbyTree: this.hasNearbyTreeProvider
        ? (wx, wz) => this.hasNearbyTreeProvider!(wx, wz, 22)
        : undefined,
    });

    const conifers: number[] = [];
    const broads: number[] = [];
    const birches: number[] = [];
    const dwarves: number[] = [];
    const pines: number[] = [];
    const willows: number[] = [];
    const autumns: number[] = [];
    const deadTrees: number[] = [];
    const fallenLogs: number[] = [];
    const logsMossy: number[] = [];
    const logsBranch: number[] = [];
    const stumps: number[] = [];
    const stumpsSnag: number[] = [];
    const deadBranches: number[] = [];
    const barkDebris: number[] = [];
    const bushes: number[] = [];
    const ferns: number[] = [];
    const fernsShade: number[] = [];
    const grass: number[] = [];
    const broadGrass: number[] = [];
    const tallGrass: number[] = [];
    const dryTufts: number[] = [];
    const wildflowers: number[] = [];
    const wildflowersCool: number[] = [];
    const stones: number[] = [];
    const reeds: number[] = [];
    const sedges: number[] = [];
    const saplingsConifer: number[] = [];
    const saplingsBroad: number[] = [];
    const saplingsMtn: number[] = [];
    const mushrooms: number[] = [];
    const mushroomsSingle: number[] = [];
    const mushroomsBrown: number[] = [];
    const mushroomsBrownSingle: number[] = [];
    const mushroomsChanterelle: number[] = [];
    const mushroomsChanterelleSingle: number[] = [];
    const mushroomsShelf: number[] = [];
    const mushroomsPale: number[] = [];
    const mushroomsFlat: number[] = [];
    const mushroomsHoney: number[] = [];
    const woodAnchors: Array<{ x: number; z: number; r: number; surfaceY: number; isLog: boolean; radius: number }> = [];
    const junipers: number[] = [];
    const maquisBushes: number[] = [];
    const rosemaries: number[] = [];
    const goldenGrasses: number[] = [];
    const thornBushes: number[] = [];
    const termiteMounds: number[] = [];
    const redOatGrasses: number[] = [];
    const elephantGrasses: number[] = [];
    const bleachedBranches: number[] = [];
    const graniteOutcrops: number[] = [];
    const desertShrubs: number[] = [];
    const pomegranates: number[] = [];
    const figs: number[] = [];
    const oleanders: number[] = [];
    const tamarisks: number[] = [];
    const saltbushes: number[] = [];
    const camelThorns: number[] = [];
    const fallenFronds: number[] = [];
    const tropicalFerns: number[] = [];
    const lianas: number[] = [];
    const heathers: number[] = [];
    const blueberries: number[] = [];
    const alpineMosses: number[] = [];
    const woodlandMosses: number[] = [];
    const leafLitters: number[] = [];
    const coniferLitters: number[] = [];
    const woodlandClovers: number[] = [];
    const lichenBoulders: number[] = [];
    const snowBushes: number[] = [];
    const frostedGrass: number[] = [];
    const frozenSeedHeads: number[] = [];
    const hardyWhiteFlowers: number[] = [];
    const snowStones: number[] = [];
    const snowJunipers: number[] = [];
    const bushesCol: number[] = [];
    const fernsCol: number[] = [];
    const fernsShadeCol: number[] = [];
    const grassCol: number[] = [];
    const broadGrassCol: number[] = [];
    const tallGrassCol: number[] = [];
    const dryTuftsCol: number[] = [];
    const wildflowersCol: number[] = [];
    const wildflowersCoolCol: number[] = [];
    const trunksColl: TrunkCollider[] = [];
    const logsColl: LogCollider[] = [];
    const casters: BlobCaster[] = [];
    const torchPropCasters: BlobCaster[] = [];
    const torchStumps: TorchStumpCollider[] = [];
    const torchRocks: TorchRockCollider[] = [];

    let minY = centerH;
    let maxY = centerH;
    let treeCount = 0;
    let undergrowthCount = 0;

    // Pre-collect local streamed trunks so logs/flora never poke through them either
    const overlapsAnyTrunk = (px: number, pz: number, padM: number): boolean => {
      for (let oi = 0; oi < obstacles.length; oi++) {
        const ob = obstacles[oi];
        const minD = ob.radius + padM;
        const dx = px - ob.x;
        const dz = pz - ob.z;
        if (dx * dx + dz * dz < minD * minD) return true;
      }
      for (let oi = 0; oi < trunksColl.length; oi++) {
        const ob = trunksColl[oi];
        const minD = ob.radius + padM;
        const dx = px - ob.x;
        const dz = pz - ob.z;
        if (dx * dx + dz * dz < minD * minD) return true;
      }
      return false;
    };

    const overlapsAnyLog = (px: number, pz: number, padM: number): boolean => {
      for (let li = 0; li < logsColl.length; li++) {
        const l = logsColl[li];
        const sx = l.bx - l.ax;
        const sz = l.bz - l.az;
        const lenSq = sx * sx + sz * sz;
        let t = lenSq > 1e-6 ? ((px - l.ax) * sx + (pz - l.az) * sz) / lenSq : 0.5;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = px - (l.ax + sx * t);
        const dz = pz - (l.az + sz * t);
        const minD = l.radius + padM;
        if (dx * dx + dz * dz < minD * minD) return true;
      }
      return false;
    };

    const pushTint = (arr: number[], inst: ForestInstance, warmShift = 0): void => {
      const n = hash2D(Math.round(inst.wx * 3), Math.round(inst.wz * 3), 9923);
      const b = 0.68 + n * 0.16;
      let r = b + warmShift * 0.08 + (n - 0.5) * 0.05;
      let g = b + (0.5 - n) * 0.04;
      let bl = b - warmShift * 0.06;

      // Environment, biome, canopy shade, moisture, altitude & snow frosting per instance
      const shade = inst.shade ?? 0;
      if (shade > 0.12) {
        const s = clamp((shade - 0.12) / 0.70, 0, 1);
        r *= lerp(1.0, 0.58, s);
        g *= lerp(1.0, 0.56, s);
        bl *= lerp(1.0, 0.52, s);
      }
      const moist = inst.moisture ?? 0.52;
      if (moist > 0.62) {
        const w = clamp((moist - 0.62) / 0.34, 0, 1);
        r *= lerp(1.0, 0.84, w);
        g *= lerp(1.0, 0.96, w);
        bl *= lerp(1.0, 1.06, w);
      } else if (moist < 0.42) {
        const d = clamp((0.42 - moist) / 0.30, 0, 1);
        r *= lerp(1.0, 1.10, d);
        g *= lerp(1.0, 0.98, d);
        bl *= lerp(1.0, 0.78, d);
      }
      const altR = inst.altRatio ?? 0.25;
      if (altR > 0.55) {
        const a = clamp((altR - 0.55) / 0.45, 0, 1);
        r *= lerp(1.0, 0.88, a);
        g *= lerp(1.0, 0.92, a);
        bl *= lerp(1.0, 0.98, a);
      }
      const sc = inst.snowCov ?? 0;
      if (sc > 0.05) {
        const f = clamp((sc - 0.05) / 0.55, 0, 0.72);
        r = lerp(r, 0.92, f);
        g = lerp(g, 0.97, f);
        bl = lerp(bl, 1.08, f);
      }
      arr.push(clamp(r, 0.36, 1.14), clamp(g, 0.36, 1.12), clamp(bl, 0.34, 1.12));
    };

    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      if (this.undergrowthOnly && !inst.isUndergrowth) continue;

      // Block normal trees/flora on water & beaches; allow riparian reeds/sedges right outside water
      if (this.waterSdfFn) {
        const sdfDist = this.waterSdfFn(inst.wx, inst.wz);
        const gk = inst.groundKind;
        const clearance = inst.isUndergrowth
          ? gk === 'reed' || gk === 'sedge'
            ? -0.65
            : gk === 'stone'
              ? 1.4
              : Math.max(this.waterMarginM, 3.2)
          : inst.species === SPECIES_WILLOW || inst.species === SPECIES_ALDER || inst.species === SPECIES_RED_ALDER
            ? Math.max(4.0, this.waterMarginM * 0.58)
            : inst.species === SPECIES_BIRCH || inst.species === SPECIES_ASPEN
              ? Math.max(5.0, this.waterMarginM * 0.78)
              : Math.max(this.waterMarginM, inst.widthM * 0.54 + 3.2);
        if (sdfDist < clearance) continue;
      }
      const h = this.sampler.heightAt(inst.wx, inst.wz);
      if (h === null) continue;
      if (!shouldPlaceOnTerrainSlope(this.sampler, inst.wx, inst.wz, h, inst.isUndergrowth, inst.groundKind)) {
        continue;
      }
      if (h < minY) minY = h;
      if (h + inst.heightM > maxY) maxY = h + inst.heightM;

      if (inst.isUndergrowth) {
        const gk = inst.groundKind ?? (inst.species === SPECIES_BROADLEAF || hash2D(Math.round(inst.wx), Math.round(inst.wz), 8819) > 0.52 ? 'fern' : 'bush');
        // Never spawn forest-floor debris, fallen logs, stumps, litter, moss, or woodland ferns far from real tall trees
        if (
          this.hasNearbyTreeProvider &&
          (gk === 'fallenLog' ||
            gk === 'stump' ||
            gk === 'deadBranch' ||
            gk === 'barkDebris' ||
            gk === 'leafLitter' ||
            gk === 'coniferLitter' ||
            gk === 'woodlandMoss' ||
            gk === 'woodlandClover' ||
            gk === 'fern' ||
            gk === 'fernShade' ||
            gk.startsWith('mushroom')) &&
          !this.hasNearbyTreeProvider(inst.wx, inst.wz, 22)
        ) {
          continue;
        }
        // Savanna fallen logs & bleached branches only ever appear right beside a real standing tree (never on empty plain)
        if (
          this.hasNearbyTreeProvider &&
          (gk === 'dryLog' || gk === 'bleachedBranch') &&
          !this.hasNearbyTreeProvider(inst.wx, inst.wz, 14)
        ) {
          continue;
        }
        if (gk === 'fallenLog' || gk === 'dryLog') {
          const logLen = inst.widthM;
          const logRad = Math.max(0.14, inst.heightM * 0.5);
          // Merge real baked trunks & local cell trunks so log never pierces a trunk
          const fit = fitFallenLogToTerrain({
            cx: inst.wx,
            cz: inst.wz,
            yaw: inst.yaw,
            lengthM: logLen,
            radiusM: logRad,
            heightAt: (wx, wz) => this.sampler.heightAt(wx, wz),
            obstacles: trunksColl.length > 0 ? obstacles.concat(trunksColl) : obstacles,
            sampleCount: 7,
            maxGapM: 0.24,
            maxPitchDeg: 24,
            maxCrossSlopeDeg: 26,
            sinkFraction: 0.22,
          });
          if (!fit) continue;
          // Ensure log endpoints also stay clear of water
          if (this.waterSdfFn && (this.waterSdfFn(fit.ax, fit.az) < 2.2 || this.waterSdfFn(fit.bx, fit.bz) < 2.2)) {
            continue;
          }
          if (overlapsAnyLog(fit.cx, fit.cz, logLen * 0.4)) continue;

          _pos.set(fit.cx, fit.cy, fit.cz);
          _euler.set(fit.pitch, fit.yaw, 0, 'YXZ');
          _quat.setFromEuler(_euler);
          _scale.set(fit.radiusM, fit.radiusM, fit.lengthM);
          _m4.compose(_pos, _quat, _scale);
          const logRoll = hash2D(Math.round(fit.cx * 5), Math.round(fit.cz * 5), 4271);
          const logBucket = logRoll < 0.36 ? fallenLogs : logRoll < 0.72 ? logsMossy : logsBranch;
          for (let k = 0; k < 16; k++) logBucket.push(_m4.elements[k]);
          logsColl.push({
            ax: fit.ax,
            ay: fit.ay,
            az: fit.az,
            bx: fit.bx,
            by: fit.by,
            bz: fit.bz,
            radius: fit.radiusM,
          });
          woodAnchors.push({
            x: fit.cx,
            z: fit.cz,
            r: fit.lengthM * 0.5 + 0.55,
            surfaceY: fit.cy + fit.radiusM * 0.42,
            isLog: true,
            radius: fit.radiusM,
          });
          // Grounded soft night blob discs distributed along the fallen log axis
          const logBlobR = clamp(fit.radiusM * 1.48, 0.24, 0.95);
          const segCount = fit.lengthM >= 3.0 ? 3 : 2;
          for (let si = 0; si < segCount; si++) {
            const st = (si + 0.5) / segCount;
            const lx = fit.ax + (fit.bx - fit.ax) * st;
            const lz = fit.az + (fit.bz - fit.az) * st;
            const ly = this.sampler.heightAt(lx, lz) ?? (fit.ay + (fit.by - fit.ay) * st);
            torchPropCasters.push({ x: lx, y: ly, z: lz, radius: logBlobR });
          }
          undergrowthCount++;
          continue;
        }
        if (gk === 'stump') {
          const stRad = Math.max(0.22, inst.widthM * 0.5);
          if (overlapsAnyTrunk(inst.wx, inst.wz, stRad + 0.45) || overlapsAnyLog(inst.wx, inst.wz, stRad + 0.25)) {
            continue;
          }
          const isSnag = hash2D(Math.round(inst.wx * 5), Math.round(inst.wz * 5), 5179) >= 0.62;
          const stH = isSnag ? inst.heightM * 1.58 : inst.heightM;
          // X-plane cardGeo has unit width [-0.5, 0.5], unlike old radius-1 prism
          const stWidth = stRad * (isSnag ? 2.25 : 2.35);
          _pos.set(inst.wx, h - 0.08, inst.wz);
          _euler.set(0, inst.yaw, 0);
          _quat.setFromEuler(_euler);
          _scale.set(stWidth, stH, stWidth);
          _m4.compose(_pos, _quat, _scale);
          const stBucket = isSnag ? stumpsSnag : stumps;
          for (let k = 0; k < 16; k++) stBucket.push(_m4.elements[k]);
          trunksColl.push({ x: inst.wx, z: inst.wz, radius: stRad * 0.92 });
          torchStumps.push({ x: inst.wx, baseY: h - 0.12, z: inst.wz, heightM: stH, radiusM: stRad * 1.02 });
          woodAnchors.push({
            x: inst.wx,
            z: inst.wz,
            r: stRad + 0.55,
            surfaceY: h + stH * 0.42,
            isLog: false,
            radius: stRad,
          });
          undergrowthCount++;
          continue;
        }

        // Prevent plants, mushrooms, and shrubs from poking directly through trunks or fallen logs
        const plantPad = gk === 'bush' || gk === 'sapling' ? 0.42 : 0.16;
        if (overlapsAnyTrunk(inst.wx, inst.wz, plantPad)) continue;
        if (
          gk !== 'mushroomShelf' &&
          gk !== 'woodlandMoss' &&
          gk !== 'leafLitter' &&
          gk !== 'coniferLitter' &&
          gk !== 'barkDebris' &&
          overlapsAnyLog(inst.wx, inst.wz, 0.12)
        ) {
          continue;
        }

        // Shelf fungi only grow on actual accepted rotting wood/stumps, seated visibly along the bark edge
        let placeX = inst.wx;
        let placeY = h;
        let placeZ = inst.wz;
        let isGroundMat = false;
        if (gk === 'mushroomShelf') {
          let bestAnchor: (typeof woodAnchors)[number] | null = null;
          let bestDSq = Infinity;
          for (let wa = 0; wa < woodAnchors.length; wa++) {
            const a = woodAnchors[wa];
            const dx = inst.wx - a.x;
            const dz = inst.wz - a.z;
            const dSq = dx * dx + dz * dz;
            if (dSq <= a.r * a.r && dSq < bestDSq) {
              bestDSq = dSq;
              bestAnchor = a;
            }
          }
          if (!bestAnchor) continue;
          if (!bestAnchor.isLog) {
            const dx = inst.wx - bestAnchor.x;
            const dz = inst.wz - bestAnchor.z;
            const d = Math.hypot(dx, dz) || 1;
            const edgeR = Math.max(0.18, bestAnchor.radius * 0.96);
            placeX = bestAnchor.x + (dx / d) * edgeR;
            placeZ = bestAnchor.z + (dz / d) * edgeR;
          }
          placeY = bestAnchor.surfaceY - 0.04;
        }

        if (
          gk === 'woodlandMoss' ||
          gk === 'leafLitter' ||
          gk === 'coniferLitter' ||
          gk === 'barkDebris'
        ) {
          isGroundMat = true;
          const lift = gk === 'leafLitter' || gk === 'coniferLitter' ? 0.032 : gk === 'barkDebris' ? 0.038 : 0.025;
          placeY = h + lift;
          if (this.sampler.normalAt(placeX, placeZ, _matNormScratch)) {
            _surfNorm.set(_matNormScratch.x, _matNormScratch.y, _matNormScratch.z).normalize();
          } else {
            _surfNorm.copy(_up);
          }
          _yawQuat.setFromAxisAngle(_up, inst.yaw);
          _quat.setFromUnitVectors(_up, _surfNorm).multiply(_yawQuat);
          _pos.set(placeX, placeY, placeZ);
          _scale.set(inst.widthM, gk === 'woodlandMoss' ? inst.heightM : 1.0, inst.widthM);
          _m4.compose(_pos, _quat, _scale);
        } else {
          const sinkY =
            gk === 'mushroomShelf'
              ? 0.0
              : gk === 'stone'
                ? 0.04
                : gk === 'mushroom' ||
                    gk === 'mushroomSingle' ||
                    gk === 'mushroomBrown' ||
                    gk === 'mushroomBrownSingle' ||
                    gk === 'mushroomChanterelle' ||
                    gk === 'mushroomChanterelleSingle' ||
                    gk === 'mushroomPale' ||
                    gk === 'mushroomFlat' ||
                    gk === 'mushroomHoney' ||
                    gk === 'alpineMoss' ||
                    gk === 'woodlandClover' ||
                    gk === 'deadBranch'
                  ? 0.03
                  : gk === 'grass' || gk === 'broadGrass' || gk === 'tallGrass' || gk === 'dryTuft' || gk === 'wildflower' || gk === 'wildflowerCool'
                    ? 0.06
                    : gk === 'lichenBoulder' || gk === 'snowStone'
                      ? 0.14
                      : gk === 'reed' || gk === 'sedge'
                        ? 0.12
                        : gk === 'sapling'
                          ? 0.18
                          : 0.10;
          _pos.set(placeX, placeY - sinkY, placeZ);
          if (gk === 'stone' && this.sampler.normalAt(placeX, placeZ, _matNormScratch)) {
            _surfNorm.set(_matNormScratch.x, _matNormScratch.y, _matNormScratch.z).normalize();
            _surfNorm.lerp(_up, 0.55).normalize();
            _yawQuat.setFromAxisAngle(_up, inst.yaw);
            _quat.setFromUnitVectors(_up, _surfNorm).multiply(_yawQuat);
          } else {
            _euler.set(0, inst.yaw, 0);
            _quat.setFromEuler(_euler);
          }
          _scale.set(inst.widthM, inst.heightM, inst.widthM);
          _m4.compose(_pos, _quat, _scale);
        }
        void isGroundMat;
        let target: number[];
        let colTarget: number[] | null = null;
        let warmShift = 0;
        if (gk === 'fern') {
          target = ferns;
          colTarget = fernsCol;
        } else if (gk === 'fernShade') {
          target = fernsShade;
          colTarget = fernsShadeCol;
        } else if (gk === 'grass') {
          target = grass;
          colTarget = grassCol;
        } else if (gk === 'broadGrass') {
          target = broadGrass;
          colTarget = broadGrassCol;
        } else if (gk === 'tallGrass') {
          target = tallGrass;
          colTarget = tallGrassCol;
        } else if (gk === 'dryTuft') {
          target = dryTufts;
          colTarget = dryTuftsCol;
          warmShift = 0.15;
        } else if (gk === 'wildflower') {
          target = wildflowers;
          colTarget = wildflowersCol;
          warmShift = 0.35;
        } else if (gk === 'wildflowerCool') {
          target = wildflowersCool;
          colTarget = wildflowersCoolCol;
          warmShift = -0.25;
        } else if (gk === 'stone') target = stones;
        else if (gk === 'deadBranch') target = deadBranches;
        else if (gk === 'barkDebris') target = barkDebris;
        else if (gk === 'reed') target = reeds;
        else if (gk === 'sedge') target = sedges;
        else if (gk === 'mushroom') target = mushrooms;
        else if (gk === 'mushroomSingle') target = mushroomsSingle;
        else if (gk === 'mushroomBrown') target = mushroomsBrown;
        else if (gk === 'mushroomBrownSingle') target = mushroomsBrownSingle;
        else if (gk === 'mushroomChanterelle') target = mushroomsChanterelle;
        else if (gk === 'mushroomChanterelleSingle') target = mushroomsChanterelleSingle;
        else if (gk === 'mushroomShelf') target = mushroomsShelf;
        else if (gk === 'mushroomPale') target = mushroomsPale;
        else if (gk === 'mushroomFlat') target = mushroomsFlat;
        else if (gk === 'mushroomHoney') target = mushroomsHoney;
        else if (gk === 'juniper') target = junipers;
        else if (gk === 'maquisBush') target = maquisBushes;
        else if (gk === 'rosemary') target = rosemaries;
        else if (gk === 'goldenGrass') target = goldenGrasses;
        else if (gk === 'thornBush') target = thornBushes;
        else if (gk === 'termiteMound') target = termiteMounds;
        else if (gk === 'redOatGrass') target = redOatGrasses;
        else if (gk === 'elephantGrass') target = elephantGrasses;
        else if (gk === 'bleachedBranch') target = bleachedBranches;
        else if (gk === 'graniteOutcrop') target = graniteOutcrops;
        else if (gk === 'desertShrub') target = desertShrubs;
        else if (gk === 'pomegranate') target = pomegranates;
        else if (gk === 'fig') target = figs;
        else if (gk === 'oleander') target = oleanders;
        else if (gk === 'tamarisk') target = tamarisks;
        else if (gk === 'saltbush') target = saltbushes;
        else if (gk === 'camelThorn') target = camelThorns;
        else if (gk === 'fallenFrond') target = fallenFronds;
        else if (gk === 'tropicalFern') target = tropicalFerns;
        else if (gk === 'liana') target = lianas;
        else if (gk === 'heather') target = heathers;
        else if (gk === 'blueberry') target = blueberries;
        else if (gk === 'alpineMoss') target = alpineMosses;
        else if (gk === 'woodlandMoss') target = woodlandMosses;
        else if (gk === 'leafLitter') target = leafLitters;
        else if (gk === 'coniferLitter') target = coniferLitters;
        else if (gk === 'woodlandClover') target = woodlandClovers;
        else if (gk === 'lichenBoulder') target = lichenBoulders;
        else if (gk === 'snowBush') target = snowBushes;
        else if (gk === 'frostedGrass') target = frostedGrass;
        else if (gk === 'frozenSeedHead') target = frozenSeedHeads;
        else if (gk === 'hardyWhiteFlower') target = hardyWhiteFlowers;
        else if (gk === 'snowStone') target = snowStones;
        else if (gk === 'snowJuniper') target = snowJunipers;
        else if (gk === 'sapling') {
          if (
            (inst.biomeZone && WARM_BELT_ZONES.has(inst.biomeZone)) ||
            isMediterraneanSpecies(inst.species) ||
            isWarmBiomeSpecies(inst.species)
          ) {
            continue;
          }
          if (inst.species === SPECIES_MTN_SAPLING) {
            _pos.set(inst.wx, h - 0.18, inst.wz);
            _euler.set(0, inst.yaw, 0);
            _quat.setFromEuler(_euler);
            _scale.set(inst.widthM, inst.heightM, inst.widthM);
            _m4.compose(_pos, _quat, _scale);
            for (let k = 0; k < 16; k++) saplingsMtn.push(_m4.elements[k]);
            undergrowthCount++;
            continue;
          }
          // Pure classic crossed-plane saplings grounded directly at terrain base (crownBaseFrac = 0.0)
          const crownBaseFrac = 0.0;
          const isConif =
            inst.species === SPECIES_CONIFER ||
            inst.species === SPECIES_PINE ||
            inst.species === SPECIES_DWARF_PINE;
          _pos.set(inst.wx, h - 0.18 + inst.heightM * crownBaseFrac, inst.wz);
          _euler.set(0, inst.yaw, 0);
          _quat.setFromEuler(_euler);
          _scale.set(inst.widthM, inst.heightM, inst.widthM);
          _m4.compose(_pos, _quat, _scale);
          target = isConif ? saplingsConifer : saplingsBroad;
          for (let k = 0; k < 16; k++) target.push(_m4.elements[k]);
          undergrowthCount++;
          continue;
        } else {
          target = bushes;
          colTarget = bushesCol;
        }
        for (let k = 0; k < 16; k++) target.push(_m4.elements[k]);
        if (colTarget) pushTint(colTarget, inst, warmShift);
        if (
          gk === 'stone' ||
          gk === 'lichenBoulder' ||
          gk === 'snowStone'
        ) {
          torchPropCasters.push({
            x: inst.wx,
            y: h,
            z: inst.wz,
            radius: clamp(inst.widthM * 0.58, 0.24, 1.8),
          });
          torchRocks.push({
            x: inst.wx,
            y: h,
            z: inst.wz,
            radiusM: clamp(inst.widthM * 0.48, 0.22, 1.65),
            heightM: clamp(inst.heightM, 0.25, 2.8),
          });
        } else if (
          gk === 'bush' ||
          gk === 'snowBush' ||
          gk === 'juniper' ||
          gk === 'snowJuniper'
        ) {
          torchPropCasters.push({
            x: inst.wx,
            y: h,
            z: inst.wz,
            radius: clamp(inst.widthM * 0.54, 0.28, 1.6),
          });
        }
        undergrowthCount++;
        continue;
      }

      // Near individual tree (streamed real-world tile mode only)
      _euler.set(0, inst.yaw, 0);
      _quat.setFromEuler(_euler);

      // Pure classic crossed-plane tree grounded at terrain base (fixed world yaw, no 3D trunk cylinder)
      const crownBaseFrac = 0.0;
      _pos.set(inst.wx, h - 0.3 + inst.heightM * crownBaseFrac, inst.wz);
      _scale.set(inst.widthM, inst.heightM, inst.widthM);
      _m4.compose(_pos, _quat, _scale);

      const crownTarget =
        inst.species === SPECIES_CONIFER
          ? conifers
          : inst.species === SPECIES_BROADLEAF
            ? broads
            : inst.species === SPECIES_BIRCH
              ? birches
              : inst.species === SPECIES_PINE
                ? pines
                : inst.species === SPECIES_WILLOW
                  ? willows
                  : inst.species === SPECIES_AUTUMN_BROADLEAF
                    ? autumns
                    : inst.species === SPECIES_DEAD_TREE
                      ? deadTrees
                      : dwarves;
      for (let k = 0; k < 16; k++) crownTarget.push(_m4.elements[k]);

      if (inst.species !== SPECIES_DWARF_PINE && inst.trunkRadiusM > 0) {
        trunksColl.push({ x: inst.wx, z: inst.wz, radius: inst.trunkRadiusM });
      }

      if (inst.species !== SPECIES_DEAD_TREE && casters.length < 18) {
        casters.push({ x: inst.wx, y: h, z: inst.wz, radius: clamp(inst.widthM * 0.42, 1.8, 5.4) });
      }
      treeCount++;
    }

    const cy = (minY + maxY) * 0.5;
    const radius = Math.hypot(cellSize * 0.72, (maxY - minY) * 0.5) + 12;

    return {
      key: `near:${cellX},${cellZ}`,
      cellX,
      cellZ,
      cx,
      cy,
      cz,
      radius,
      conifers: new Float32Array(conifers),
      broads: new Float32Array(broads),
      birches: new Float32Array(birches),
      dwarves: new Float32Array(dwarves),
      pines: new Float32Array(pines),
      willows: new Float32Array(willows),
      autumns: new Float32Array(autumns),
      deadTrees: new Float32Array(deadTrees),
      fallenLogs: new Float32Array(fallenLogs),
      logsMossy: new Float32Array(logsMossy),
      logsBranch: new Float32Array(logsBranch),
      stumps: new Float32Array(stumps),
      stumpsSnag: new Float32Array(stumpsSnag),
      deadBranches: new Float32Array(deadBranches),
      barkDebris: new Float32Array(barkDebris),
      bushes: new Float32Array(bushes),
      ferns: new Float32Array(ferns),
      fernsShade: new Float32Array(fernsShade),
      grass: new Float32Array(grass),
      broadGrass: new Float32Array(broadGrass),
      tallGrass: new Float32Array(tallGrass),
      dryTufts: new Float32Array(dryTufts),
      wildflowers: new Float32Array(wildflowers),
      wildflowersCool: new Float32Array(wildflowersCool),
      stones: new Float32Array(stones),
      reeds: new Float32Array(reeds),
      sedges: new Float32Array(sedges),
      saplingsConifer: new Float32Array(saplingsConifer),
      saplingsBroad: new Float32Array(saplingsBroad),
      saplingsMtn: new Float32Array(saplingsMtn),
      mushrooms: new Float32Array(mushrooms),
      mushroomsSingle: new Float32Array(mushroomsSingle),
      mushroomsBrown: new Float32Array(mushroomsBrown),
      mushroomsBrownSingle: new Float32Array(mushroomsBrownSingle),
      mushroomsChanterelle: new Float32Array(mushroomsChanterelle),
      mushroomsChanterelleSingle: new Float32Array(mushroomsChanterelleSingle),
      mushroomsShelf: new Float32Array(mushroomsShelf),
      mushroomsPale: new Float32Array(mushroomsPale),
      mushroomsFlat: new Float32Array(mushroomsFlat),
      mushroomsHoney: new Float32Array(mushroomsHoney),
      junipers: new Float32Array(junipers),
      maquisBushes: new Float32Array(maquisBushes),
      rosemaries: new Float32Array(rosemaries),
      goldenGrasses: new Float32Array(goldenGrasses),
      thornBushes: new Float32Array(thornBushes),
      termiteMounds: new Float32Array(termiteMounds),
      redOatGrasses: new Float32Array(redOatGrasses),
      elephantGrasses: new Float32Array(elephantGrasses),
      bleachedBranches: new Float32Array(bleachedBranches),
      graniteOutcrops: new Float32Array(graniteOutcrops),
      desertShrubs: new Float32Array(desertShrubs),
      pomegranates: new Float32Array(pomegranates),
      figs: new Float32Array(figs),
      oleanders: new Float32Array(oleanders),
      tamarisks: new Float32Array(tamarisks),
      saltbushes: new Float32Array(saltbushes),
      camelThorns: new Float32Array(camelThorns),
      fallenFronds: new Float32Array(fallenFronds),
      tropicalFerns: new Float32Array(tropicalFerns),
      lianas: new Float32Array(lianas),
      heathers: new Float32Array(heathers),
      blueberries: new Float32Array(blueberries),
      alpineMosses: new Float32Array(alpineMosses),
      woodlandMosses: new Float32Array(woodlandMosses),
      leafLitters: new Float32Array(leafLitters),
      coniferLitters: new Float32Array(coniferLitters),
      woodlandClovers: new Float32Array(woodlandClovers),
      lichenBoulders: new Float32Array(lichenBoulders),
      snowBushes: new Float32Array(snowBushes),
      frostedGrass: new Float32Array(frostedGrass),
      frozenSeedHeads: new Float32Array(frozenSeedHeads),
      hardyWhiteFlowers: new Float32Array(hardyWhiteFlowers),
      snowStones: new Float32Array(snowStones),
      snowJunipers: new Float32Array(snowJunipers),
      bushesCol: new Float32Array(bushesCol),
      fernsCol: new Float32Array(fernsCol),
      fernsShadeCol: new Float32Array(fernsShadeCol),
      grassCol: new Float32Array(grassCol),
      broadGrassCol: new Float32Array(broadGrassCol),
      tallGrassCol: new Float32Array(tallGrassCol),
      dryTuftsCol: new Float32Array(dryTuftsCol),
      wildflowersCol: new Float32Array(wildflowersCol),
      wildflowersCoolCol: new Float32Array(wildflowersCoolCol),
      trunksColl,
      logsColl,
      casters,
      torchPropCasters,
      torchStumps,
      torchRocks,
      treeCount,
      undergrowthCount,
    };
  }

  private getEffectiveNearRadius(): number {
    return clamp(this.cfg.FOREST_NEAR_RADIUS_M * this.qualityRadiusScale, 45, 280);
  }

  private getEffectiveGroundRadius(): number {
    return clamp(GROUND_RADIUS_M * this.qualityRadiusScale, 56, 140);
  }

  private getEffectiveFarGrassRadius(): number {
    return clamp(FAR_GRASS_RADIUS_M * this.qualityRadiusScale, 260, 560);
  }

  private buildFarGrassCell(cellX: number, cellZ: number): FarGrassCell | null {
    const cellSize = FAR_GRASS_CELL_M;
    const cx = (cellX + 0.5) * cellSize;
    const cz = (cellZ + 0.5) * cellSize;
    const centerH = this.sampler.heightAt(cx, cz);
    if (centerH === null) return null;

    const effDensity = clamp(this.cfg.FOREST_DENSITY_SCALE * this.qualityDensityScale, 0.0, 2.0);
    if (effDensity <= 0.01) {
      const empty = new Float32Array(0);
      return {
        key: `far:${cellX},${cellZ}`,
        cellX,
        cellZ,
        cx,
        cy: centerH,
        cz,
        radius: cellSize * 0.72,
        grass: empty,
        grassCol: empty,
        tallGrass: empty,
        tallGrassCol: empty,
        wildflowers: empty,
        wildflowersCol: empty,
      };
    }

    const grass: number[] = [];
    const grassCol: number[] = [];
    const tallGrass: number[] = [];
    const tallGrassCol: number[] = [];
    const wildflowers: number[] = [];
    const wildflowersCol: number[] = [];

    const step = 14.0;
    const stepsPerSide = Math.floor(cellSize / step);
    const startX = cellX * cellSize;
    const startZ = cellZ * cellSize;
    const ctx = this._groundCtx;
    let minY = centerH;
    let maxY = centerH;

    for (let gz = 0; gz < stepsPerSide; gz++) {
      for (let gx = 0; gx < stepsPerSide; gx++) {
        const hx = cellX * 97 + gx;
        const hz = cellZ * 97 + gz;
        const jx = hash2D(hx, hz, 7103 + this.mapSeed);
        const jz = hash2D(hx, hz, 7211 + this.mapSeed);
        const rKeep = hash2D(hx, hz, 7309 + this.mapSeed);
        if (rKeep > clamp(0.76 * effDensity, 0.08, 0.94)) continue;

        const wx = startX + (gx + 0.04 + jx * 0.92) * step;
        const wz = startZ + (gz + 0.04 + jz * 0.92) * step;

        const sample = this.sampleForestAt(wx, wz);
        const density = sample?.density ?? 0;
        // Smooth organic fade into denser woods instead of a hard square cutoff
        const dKeep = hash2D(hx, hz, 7367 + this.mapSeed);
        if (density > 0.16 && dKeep > Math.max(0, 1.0 - (density - 0.16) / 0.26)) continue;

        if (this.waterSdfFn && this.waterSdfFn(wx, wz) < 3.4) continue;

        ctx.biomeCode = undefined;
        ctx.moisture = undefined;
        ctx.altRatio = undefined;
        ctx.snowCoverage = undefined;
        ctx.season = undefined;
        ctx.isExcluded = undefined;
        ctx.nearRottingWood = undefined;
        if (this.groundContextProvider) {
          this.groundContextProvider(wx, wz, ctx);
          if (ctx.isExcluded) continue;
          if (
            ctx.biomeCode === BIOME_WATER ||
            ctx.biomeCode === BIOME_SAND ||
            ctx.biomeCode === BIOME_ROCK
          ) {
            continue;
          }
          if ((ctx.snowCoverage ?? 0) > 0.38) continue;
        }

        const h = this.sampler.heightAt(wx, wz);
        if (h === null || !shouldPlaceOnTerrainSlope(this.sampler, wx, wz, h, true, 'grass')) continue;
        if (h < minY) minY = h;
        if (h + 1.2 > maxY) maxY = h + 1.2;

        const rKind = hash2D(hx, hz, 7417 + this.mapSeed);
        const rSize = hash2D(hx, hz, 7523 + this.mapSeed);
        const yaw = hash2D(hx, hz, 7639 + this.mapSeed) * Math.PI * 2;
        const isGlade = sample?.forestType === FOREST_TYPE_SUNNY_GLADE;
        const isFlower =
          ctx.season !== 'winter' &&
          (ctx.snowCoverage ?? 0) <= 0.08 &&
          (isGlade ? rKind > 0.56 : rKind > 0.88);
        const isTall = !isFlower && rKind > 0.44;

        const widthM = isFlower ? 2.1 + rSize * 1.4 : isTall ? 2.6 + rSize * 1.7 : 2.8 + rSize * 1.9;
        const heightM = isFlower ? 0.52 + rSize * 0.28 : isTall ? 0.72 + rSize * 0.42 : 0.54 + rSize * 0.32;

        _pos.set(wx, h - 0.10, wz);
        _euler.set(0, yaw, 0);
        _quat.setFromEuler(_euler);
        _scale.set(widthM, heightM, widthM);
        _m4.compose(_pos, _quat, _scale);

        // Soft tint matching close-up turf/grass palette
        const tn = hash2D(Math.round(wx * 0.5), Math.round(wz * 0.5), 9923);
        const baseB = 0.68 + tn * 0.16;
        const warmShift = isFlower ? 0.3 : 0;
        let r = baseB + warmShift * 0.08;
        let g = baseB;
        let bl = baseB - warmShift * 0.06;
        if (density > 0.10) {
          const s = clamp((density - 0.10) / 0.35, 0, 1);
          r *= lerp(1.0, 0.72, s);
          g *= lerp(1.0, 0.70, s);
          bl *= lerp(1.0, 0.66, s);
        }
        const moist = ctx.moisture ?? 0.52;
        if (moist < 0.42) {
          const d = clamp((0.42 - moist) / 0.30, 0, 1);
          r *= lerp(1.0, 1.12, d);
          g *= lerp(1.0, 0.98, d);
          bl *= lerp(1.0, 0.76, d);
        }
        const sc = ctx.snowCoverage ?? 0;
        if (sc > 0.05) {
          const f = clamp((sc - 0.05) / 0.55, 0, 0.72);
          r = lerp(r, 0.92, f);
          g = lerp(g, 0.97, f);
          bl = lerp(bl, 1.08, f);
        }

        const dst = isFlower ? wildflowers : isTall ? tallGrass : grass;
        const dstCol = isFlower ? wildflowersCol : isTall ? tallGrassCol : grassCol;
        for (let k = 0; k < 16; k++) dst.push(_m4.elements[k]);
        dstCol.push(clamp(r, 0.36, 1.14), clamp(g, 0.36, 1.12), clamp(bl, 0.34, 1.12));
      }
    }

    const halfH = Math.max(8, (maxY - minY) * 0.5);
    return {
      key: `far:${cellX},${cellZ}`,
      cellX,
      cellZ,
      cx,
      cy: (minY + maxY) * 0.5,
      cz,
      radius: Math.hypot(cellSize * 0.72, halfH),
      grass: new Float32Array(grass),
      grassCol: new Float32Array(grassCol),
      tallGrass: new Float32Array(tallGrass),
      tallGrassCol: new Float32Array(tallGrassCol),
      wildflowers: new Float32Array(wildflowers),
      wildflowersCol: new Float32Array(wildflowersCol),
    };
  }

  private scanFarGrassCells(px: number, pz: number): void {
    const farR = this.getEffectiveFarGrassRadius();
    const keepR = farR + FAR_GRASS_CELL_M * 1.1;

    for (const [k, c] of this.farGrassCells.entries()) {
      if (Math.hypot(c.cx - px, c.cz - pz) > keepR) {
        this.farGrassCells.delete(k);
        this.farPackDirty = true;
      }
    }

    // Prune out-of-range queued cells and refresh priorities relative to current position
    const keepSq = keepR * keepR;
    let farWrite = 0;
    for (let i = 0; i < this.farGrassQueue.length; i++) {
      const item = this.farGrassQueue[i];
      const cx = (item.cellX + 0.5) * FAR_GRASS_CELL_M;
      const cz = (item.cellZ + 0.5) * FAR_GRASS_CELL_M;
      const dSq = (cx - px) * (cx - px) + (cz - pz) * (cz - pz);
      if (dSq > keepSq) {
        this.farGrassQueuedKeys.delete(item.key);
        continue;
      }
      item.distSq = dSq;
      this.farGrassQueue[farWrite++] = item;
    }
    this.farGrassQueue.length = farWrite;

    const gx0 = Math.floor((px - farR) / FAR_GRASS_CELL_M);
    const gx1 = Math.floor((px + farR) / FAR_GRASS_CELL_M);
    const gz0 = Math.floor((pz - farR) / FAR_GRASS_CELL_M);
    const gz1 = Math.floor((pz + farR) / FAR_GRASS_CELL_M);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = (gx + 0.5) * FAR_GRASS_CELL_M;
        const cz = (gz + 0.5) * FAR_GRASS_CELL_M;
        const d = Math.hypot(cx - px, cz - pz);
        if (d > farR + FAR_GRASS_CELL_M * 0.65) continue;
        const k = `far:${gx},${gz}`;
        const existingCell = this.farGrassCells.get(k);
        if ((existingCell && !existingCell.stale) || this.farGrassQueuedKeys.has(k)) continue;
        if (this.sampler.heightAt(cx, cz) === null) continue;
        this.farGrassQueuedKeys.add(k);
        this.farGrassQueue.push({ key: k, cellX: gx, cellZ: gz, distSq: d * d });
      }
    }

    this.farGrassQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private pumpFarGrassBuilds(budgetMs = 2.0): void {
    if (this.farGrassQueue.length === 0) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let builtAny = false;

    while (this.farGrassQueue.length > 0) {
      const next = this.farGrassQueue.shift()!;
      this.farGrassQueuedKeys.delete(next.key);
      const cell = this.buildFarGrassCell(next.cellX, next.cellZ);
      if (cell) {
        this.farGrassCells.set(next.key, cell);
        this.farPackDirty = true;
      }
      builtAny = true;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (builtAny && now - t0 >= budgetMs) break;
    }
  }

  private packVisibleFarGrass(px: number, pz: number, forcePack = false): void {
    const farR = this.getEffectiveFarGrassRadius();
    const minDist = Math.max(0, this.getEffectiveGroundRadius() * 0.42 - FAR_GRASS_CELL_M * 0.75);
    const maxSq = (farR + FAR_GRASS_CELL_M * 0.85) ** 2;

    const visible = this.visibleFarScratch;
    visible.length = 0;
    for (const c of this.farGrassCells.values()) {
      const dx = c.cx - px;
      const dz = c.cz - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq > maxSq) continue;
      if (dSq < minDist * minDist) continue;
      if (dSq > FAR_GRASS_CELL_M * FAR_GRASS_CELL_M) {
        _sphere.set(_pos.set(c.cx, c.cy, c.cz), c.radius);
        if (!_frustum.intersectsSphere(_sphere)) continue;
      }
      visible.push({ cell: c, distSq: dSq });
    }
    visible.sort((a, b) => a.distSq - b.distSq);

    let sig = `${visible.length}`;
    for (let i = 0; i < visible.length; i++) {
      sig += `|${visible[i].cell.key}`;
    }
    if (!forcePack && sig === this.lastPackedFarSig) return;
    this.lastPackedFarSig = sig;

    this.resetBucket(this.farGrass);
    this.resetBucket(this.farTallGrass);
    this.resetBucket(this.farWildflowers);
    for (let i = 0; i < visible.length; i++) {
      const c = visible[i].cell;
      this.appendBucket(this.farGrass, c.grass, undefined, c.grassCol);
      this.appendBucket(this.farTallGrass, c.tallGrass, undefined, c.tallGrassCol);
      this.appendBucket(this.farWildflowers, c.wildflowers, undefined, c.wildflowersCol);
    }
    this.finalizeBucket(this.farGrass);
    this.finalizeBucket(this.farTallGrass);
    this.finalizeBucket(this.farWildflowers);
  }

  private scanNeededCells(px: number, pz: number): void {
    const streamR = this.undergrowthOnly ? this.getEffectiveGroundRadius() + 8 : this.getEffectiveNearRadius();
    const keepR = streamR + NEAR_CELL_M * 1.1;

    for (const [k, c] of this.nearCells.entries()) {
      if (Math.hypot(c.cx - px, c.cz - pz) > keepR) {
        this.nearCells.delete(k);
        this.packDirty = true;
      }
    }

    // Prune out-of-range queued cells and refresh priorities relative to current position
    const keepSq = keepR * keepR;
    let nearWrite = 0;
    for (let i = 0; i < this.buildQueue.length; i++) {
      const item = this.buildQueue[i];
      const cx = (item.cellX + 0.5) * NEAR_CELL_M;
      const cz = (item.cellZ + 0.5) * NEAR_CELL_M;
      const dSq = (cx - px) * (cx - px) + (cz - pz) * (cz - pz);
      if (dSq > keepSq) {
        this.buildQueuedKeys.delete(item.key);
        continue;
      }
      item.distSq = dSq;
      this.buildQueue[nearWrite++] = item;
    }
    this.buildQueue.length = nearWrite;

    const gx0 = Math.floor((px - streamR) / NEAR_CELL_M);
    const gx1 = Math.floor((px + streamR) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - streamR) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + streamR) / NEAR_CELL_M);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = (gx + 0.5) * NEAR_CELL_M;
        const cz = (gz + 0.5) * NEAR_CELL_M;
        const d = Math.hypot(cx - px, cz - pz);
        if (d > streamR + NEAR_CELL_M * 0.6) continue;
        const k = `near:${gx},${gz}`;
        const existingCell = this.nearCells.get(k);
        if ((existingCell && !existingCell.stale) || this.buildQueuedKeys.has(k)) continue;
        if (this.sampler.heightAt(cx, cz) === null) continue;
        this.buildQueuedKeys.add(k);
        this.buildQueue.push({ key: k, cellX: gx, cellZ: gz, distSq: d * d });
      }
    }

    this.buildQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private pumpCellBuilds(budgetMs = 2.2): void {
    if (this.buildQueue.length === 0) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let builtAny = false;

    while (this.buildQueue.length > 0) {
      const next = this.buildQueue.shift()!;
      this.buildQueuedKeys.delete(next.key);
      const cell = this.buildCachedCell(next.cellX, next.cellZ);
      if (cell) {
        this.nearCells.set(next.key, cell);
        this.packDirty = true;
      }
      builtAny = true;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (builtAny && now - t0 >= budgetMs) break;
    }
  }

  private appendBucket(
    bucket: PooledBucket,
    src: Float32Array,
    maxToKeep?: number,
    srcColors?: Float32Array,
  ): number {
    const srcCount = (src.length / 16) | 0;
    if (srcCount === 0) return 0;
    const capRemain = bucket.capacity - bucket.used;
    const allowed = maxToKeep !== undefined ? Math.min(capRemain, maxToKeep, srcCount) : Math.min(capRemain, srcCount);
    if (allowed <= 0) return 0;
    const dst = bucket.mesh.instanceMatrix.array as Float32Array;
    const floats = allowed * 16;
    dst.set(floats === src.length ? src : src.subarray(0, floats), bucket.used * 16);
    if (bucket.hasColor && bucket.mesh.instanceColor && srcColors && srcColors.length >= allowed * 3) {
      const colDst = bucket.mesh.instanceColor.array as Float32Array;
      const cFloats = allowed * 3;
      colDst.set(cFloats === srcColors.length ? srcColors : srcColors.subarray(0, cFloats), bucket.used * 3);
    }
    bucket.used += allowed;
    return allowed;
  }

  private resetBucket(b: PooledBucket): void {
    b.used = 0;
  }

  private finalizeBucket(b: PooledBucket): void {
    b.mesh.count = b.used;
    b.mesh.visible = b.used > 0;
    if (b.used > 0) {
      b.mesh.instanceMatrix.clearUpdateRanges();
      b.mesh.instanceMatrix.addUpdateRange(0, b.used * 16);
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.hasColor && b.mesh.instanceColor) {
        b.mesh.instanceColor.clearUpdateRanges();
        b.mesh.instanceColor.addUpdateRange(0, b.used * 3);
        b.mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private packVisibleInstances(camera: THREE.Camera, px: number, pz: number, forcePack = false): void {
    camera.updateMatrixWorld();
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreen);

    const streamR = this.undergrowthOnly ? this.getEffectiveGroundRadius() + 8 : this.getEffectiveNearRadius();
    const maxNearTrees = this.cfg.MAX_NEAR_TREES;

    // Order near cells nearest-first so instance cap keeps the closest canopy & ground cover crisp
    const visibleNear = this.visibleNearScratch;
    visibleNear.length = 0;
    for (const c of this.nearCells.values()) {
      const dx = c.cx - px;
      const dz = c.cz - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq > (streamR + NEAR_CELL_M * 0.85) ** 2) continue;
      if (dSq > 64 * 64) {
        _sphere.set(_pos.set(c.cx, c.cy, c.cz), c.radius);
        if (!_frustum.intersectsSphere(_sphere)) continue;
      }
      visibleNear.push({ cell: c, distSq: dSq });
    }
    visibleNear.sort((a, b) => a.distSq - b.distSq);

    // Skip copying/re-uploading tens of thousands of instance matrices when the visible cell set is unchanged
    let cellSig = `${visibleNear.length}`;
    for (let i = 0; i < visibleNear.length; i++) {
      cellSig += `|${visibleNear[i].cell.key}`;
    }
    if (!forcePack && cellSig === this.lastPackedCellSig) return;
    this.lastPackedCellSig = cellSig;

    this.resetBucket(this.nearConifers);
    this.resetBucket(this.nearBroads);
    this.resetBucket(this.nearBirches);
    this.resetBucket(this.nearDwarves);
    this.resetBucket(this.nearPines);
    this.resetBucket(this.nearWillows);
    this.resetBucket(this.nearAutumns);
    this.resetBucket(this.nearDeadTrees);
    this.resetBucket(this.nearFallenLogs);
    this.resetBucket(this.nearLogsMossy);
    this.resetBucket(this.nearLogsBranch);
    this.resetBucket(this.nearStumps);
    this.resetBucket(this.nearStumpsSnag);
    this.resetBucket(this.nearDeadBranches);
    this.resetBucket(this.nearBarkDebris);
    this.resetBucket(this.nearBushes);
    this.resetBucket(this.nearFerns);
    this.resetBucket(this.nearFernsShade);
    this.resetBucket(this.nearGrass);
    this.resetBucket(this.nearBroadGrass);
    this.resetBucket(this.nearTallGrass);
    this.resetBucket(this.nearDryTufts);
    this.resetBucket(this.nearWildflowers);
    this.resetBucket(this.nearWildflowersCool);
    this.resetBucket(this.nearStones);
    this.resetBucket(this.nearReeds);
    this.resetBucket(this.nearSedges);
    this.resetBucket(this.nearSaplingsConifer);
    this.resetBucket(this.nearSaplingsBroad);
    this.resetBucket(this.nearSaplingsMtn);
    this.resetBucket(this.nearMushrooms);
    this.resetBucket(this.nearMushroomsSingle);
    this.resetBucket(this.nearMushroomsBrown);
    this.resetBucket(this.nearMushroomsBrownSingle);
    this.resetBucket(this.nearMushroomsChanterelle);
    this.resetBucket(this.nearMushroomsChanterelleSingle);
    this.resetBucket(this.nearMushroomsShelf);
    this.resetBucket(this.nearMushroomsPale);
    this.resetBucket(this.nearMushroomsFlat);
    this.resetBucket(this.nearMushroomsHoney);
    this.resetBucket(this.nearJunipers);
    this.resetBucket(this.nearHeathers);
    this.resetBucket(this.nearBlueberries);
    this.resetBucket(this.nearAlpineMosses);
    this.resetBucket(this.nearWoodlandMosses);
    this.resetBucket(this.nearLeafLitters);
    this.resetBucket(this.nearConiferLitters);
    this.resetBucket(this.nearWoodlandClovers);
    this.resetBucket(this.nearLichenBoulders);
    this.resetBucket(this.nearSnowBushes);
    this.resetBucket(this.nearFrostedGrass);
    this.resetBucket(this.nearFrozenSeedHeads);
    this.resetBucket(this.nearHardyWhiteFlowers);
    this.resetBucket(this.nearSnowStones);
    this.resetBucket(this.nearSnowJunipers);

    let nearUsed = 0;
    let undergrowthUsed = 0;
    for (let i = 0; i < visibleNear.length; i++) {
      const c = visibleNear[i].cell;
      if (!this.undergrowthOnly && nearUsed < maxNearTrees) {
        let budget = maxNearTrees - nearUsed;
        const a1 = this.appendBucket(this.nearConifers, c.conifers, budget);
        budget -= a1;
        const a2 = this.appendBucket(this.nearBroads, c.broads, budget);
        budget -= a2;
        const a3 = this.appendBucket(this.nearBirches, c.birches, budget);
        budget -= a3;
        const a4 = this.appendBucket(this.nearDwarves, c.dwarves, budget);
        budget -= a4;
        const a5 = this.appendBucket(this.nearPines, c.pines, budget);
        budget -= a5;
        const a6 = this.appendBucket(this.nearWillows, c.willows, budget);
        budget -= a6;
        const a7 = this.appendBucket(this.nearAutumns, c.autumns, budget);
        budget -= a7;
        const a8 = this.appendBucket(this.nearDeadTrees, c.deadTrees, budget);
        nearUsed += a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8;
      }
      undergrowthUsed += this.appendBucket(this.nearFallenLogs, c.fallenLogs);
      undergrowthUsed += this.appendBucket(this.nearLogsMossy, c.logsMossy);
      undergrowthUsed += this.appendBucket(this.nearLogsBranch, c.logsBranch);
      undergrowthUsed += this.appendBucket(this.nearStumps, c.stumps);
      undergrowthUsed += this.appendBucket(this.nearStumpsSnag, c.stumpsSnag);
      undergrowthUsed += this.appendBucket(this.nearDeadBranches, c.deadBranches);
      undergrowthUsed += this.appendBucket(this.nearBarkDebris, c.barkDebris);
      undergrowthUsed += this.appendBucket(this.nearBushes, c.bushes, undefined, c.bushesCol);
      undergrowthUsed += this.appendBucket(this.nearFerns, c.ferns, undefined, c.fernsCol);
      undergrowthUsed += this.appendBucket(this.nearFernsShade, c.fernsShade, undefined, c.fernsShadeCol);
      undergrowthUsed += this.appendBucket(this.nearGrass, c.grass, undefined, c.grassCol);
      undergrowthUsed += this.appendBucket(this.nearBroadGrass, c.broadGrass, undefined, c.broadGrassCol);
      undergrowthUsed += this.appendBucket(this.nearTallGrass, c.tallGrass, undefined, c.tallGrassCol);
      undergrowthUsed += this.appendBucket(this.nearDryTufts, c.dryTufts, undefined, c.dryTuftsCol);
      undergrowthUsed += this.appendBucket(this.nearWildflowers, c.wildflowers, undefined, c.wildflowersCol);
      undergrowthUsed += this.appendBucket(this.nearWildflowersCool, c.wildflowersCool, undefined, c.wildflowersCoolCol);
      undergrowthUsed += this.appendBucket(this.nearStones, c.stones);
      undergrowthUsed += this.appendBucket(this.nearReeds, c.reeds);
      undergrowthUsed += this.appendBucket(this.nearSedges, c.sedges);
      undergrowthUsed += this.appendBucket(this.nearSaplingsConifer, c.saplingsConifer);
      undergrowthUsed += this.appendBucket(this.nearSaplingsBroad, c.saplingsBroad);
      undergrowthUsed += this.appendBucket(this.nearSaplingsMtn, c.saplingsMtn);
      undergrowthUsed += this.appendBucket(this.nearMushrooms, c.mushrooms);
      undergrowthUsed += this.appendBucket(this.nearMushroomsSingle, c.mushroomsSingle);
      undergrowthUsed += this.appendBucket(this.nearMushroomsBrown, c.mushroomsBrown);
      undergrowthUsed += this.appendBucket(this.nearMushroomsBrownSingle, c.mushroomsBrownSingle);
      undergrowthUsed += this.appendBucket(this.nearMushroomsChanterelle, c.mushroomsChanterelle);
      undergrowthUsed += this.appendBucket(this.nearMushroomsChanterelleSingle, c.mushroomsChanterelleSingle);
      undergrowthUsed += this.appendBucket(this.nearMushroomsShelf, c.mushroomsShelf);
      undergrowthUsed += this.appendBucket(this.nearMushroomsPale, c.mushroomsPale);
      undergrowthUsed += this.appendBucket(this.nearMushroomsFlat, c.mushroomsFlat);
      undergrowthUsed += this.appendBucket(this.nearMushroomsHoney, c.mushroomsHoney);
      undergrowthUsed += this.appendBucket(this.nearJunipers, c.junipers);
      undergrowthUsed += this.appendBucket(this.nearMaquisBushes, c.maquisBushes);
      undergrowthUsed += this.appendBucket(this.nearRosemaries, c.rosemaries);
      undergrowthUsed += this.appendBucket(this.nearGoldenGrasses, c.goldenGrasses);
      undergrowthUsed += this.appendBucket(this.nearThornBushes, c.thornBushes);
      undergrowthUsed += this.appendBucket(this.nearTermiteMounds, c.termiteMounds);
      undergrowthUsed += this.appendBucket(this.nearRedOatGrasses, c.redOatGrasses);
      undergrowthUsed += this.appendBucket(this.nearElephantGrasses, c.elephantGrasses);
      undergrowthUsed += this.appendBucket(this.nearBleachedBranches, c.bleachedBranches);
      undergrowthUsed += this.appendBucket(this.nearGraniteOutcrops, c.graniteOutcrops);
      undergrowthUsed += this.appendBucket(this.nearDesertShrubs, c.desertShrubs);
      undergrowthUsed += this.appendBucket(this.nearPomegranates, c.pomegranates);
      undergrowthUsed += this.appendBucket(this.nearFigs, c.figs);
      undergrowthUsed += this.appendBucket(this.nearOleanders, c.oleanders);
      undergrowthUsed += this.appendBucket(this.nearTamarisks, c.tamarisks);
      undergrowthUsed += this.appendBucket(this.nearSaltbushes, c.saltbushes);
      undergrowthUsed += this.appendBucket(this.nearCamelThorns, c.camelThorns);
      undergrowthUsed += this.appendBucket(this.nearFallenFronds, c.fallenFronds);
      undergrowthUsed += this.appendBucket(this.nearTropicalFerns, c.tropicalFerns);
      undergrowthUsed += this.appendBucket(this.nearLianas, c.lianas);
      undergrowthUsed += this.appendBucket(this.nearHeathers, c.heathers);
      undergrowthUsed += this.appendBucket(this.nearBlueberries, c.blueberries);
      undergrowthUsed += this.appendBucket(this.nearAlpineMosses, c.alpineMosses);
      undergrowthUsed += this.appendBucket(this.nearWoodlandMosses, c.woodlandMosses);
      undergrowthUsed += this.appendBucket(this.nearLeafLitters, c.leafLitters);
      undergrowthUsed += this.appendBucket(this.nearConiferLitters, c.coniferLitters);
      undergrowthUsed += this.appendBucket(this.nearWoodlandClovers, c.woodlandClovers);
      undergrowthUsed += this.appendBucket(this.nearLichenBoulders, c.lichenBoulders);
      undergrowthUsed += this.appendBucket(this.nearSnowBushes, c.snowBushes);
      undergrowthUsed += this.appendBucket(this.nearFrostedGrass, c.frostedGrass);
      undergrowthUsed += this.appendBucket(this.nearFrozenSeedHeads, c.frozenSeedHeads);
      undergrowthUsed += this.appendBucket(this.nearHardyWhiteFlowers, c.hardyWhiteFlowers);
      undergrowthUsed += this.appendBucket(this.nearSnowStones, c.snowStones);
      undergrowthUsed += this.appendBucket(this.nearSnowJunipers, c.snowJunipers);
    }

    this.finalizeBucket(this.nearConifers);
    this.finalizeBucket(this.nearBroads);
    this.finalizeBucket(this.nearBirches);
    this.finalizeBucket(this.nearDwarves);
    this.finalizeBucket(this.nearPines);
    this.finalizeBucket(this.nearWillows);
    this.finalizeBucket(this.nearAutumns);
    this.finalizeBucket(this.nearDeadTrees);
    this.finalizeBucket(this.nearFallenLogs);
    this.finalizeBucket(this.nearLogsMossy);
    this.finalizeBucket(this.nearLogsBranch);
    this.finalizeBucket(this.nearStumps);
    this.finalizeBucket(this.nearStumpsSnag);
    this.finalizeBucket(this.nearDeadBranches);
    this.finalizeBucket(this.nearBarkDebris);
    this.finalizeBucket(this.nearBushes);
    this.finalizeBucket(this.nearFerns);
    this.finalizeBucket(this.nearFernsShade);
    this.finalizeBucket(this.nearGrass);
    this.finalizeBucket(this.nearBroadGrass);
    this.finalizeBucket(this.nearTallGrass);
    this.finalizeBucket(this.nearDryTufts);
    this.finalizeBucket(this.nearWildflowers);
    this.finalizeBucket(this.nearWildflowersCool);
    this.finalizeBucket(this.nearStones);
    this.finalizeBucket(this.nearReeds);
    this.finalizeBucket(this.nearSedges);
    this.finalizeBucket(this.nearSaplingsConifer);
    this.finalizeBucket(this.nearSaplingsBroad);
    this.finalizeBucket(this.nearSaplingsMtn);
    this.finalizeBucket(this.nearMushrooms);
    this.finalizeBucket(this.nearMushroomsSingle);
    this.finalizeBucket(this.nearMushroomsBrown);
    this.finalizeBucket(this.nearMushroomsBrownSingle);
    this.finalizeBucket(this.nearMushroomsChanterelle);
    this.finalizeBucket(this.nearMushroomsChanterelleSingle);
    this.finalizeBucket(this.nearMushroomsShelf);
    this.finalizeBucket(this.nearMushroomsPale);
    this.finalizeBucket(this.nearMushroomsFlat);
    this.finalizeBucket(this.nearMushroomsHoney);
    this.finalizeBucket(this.nearJunipers);
    this.finalizeBucket(this.nearHeathers);
    this.finalizeBucket(this.nearBlueberries);
    this.finalizeBucket(this.nearAlpineMosses);
    this.finalizeBucket(this.nearWoodlandMosses);
    this.finalizeBucket(this.nearLeafLitters);
    this.finalizeBucket(this.nearConiferLitters);
    this.finalizeBucket(this.nearWoodlandClovers);
    this.finalizeBucket(this.nearLichenBoulders);
    this.finalizeBucket(this.nearSnowBushes);
    this.finalizeBucket(this.nearFrostedGrass);
    this.finalizeBucket(this.nearFrozenSeedHeads);
    this.finalizeBucket(this.nearHardyWhiteFlowers);
    this.finalizeBucket(this.nearSnowStones);
    this.finalizeBucket(this.nearSnowJunipers);

    this.activeCounts = {
      nearTrees: nearUsed,
      midClumps: 0,
      undergrowth: undergrowthUsed,
    };
  }

  update(
    elapsed: number,
    weather: WeatherState,
    camera: THREE.Camera,
    playerPos: THREE.Vector3,
    isTerrain: boolean,
  ): void {
    this.uniforms.uWindTime.value = elapsed;
    this.uniforms.uWindDir.value.set(weather.windDirX, weather.windDirZ);
    this.uniforms.uWindStrength.value = weather.windSpeed;
    this.uniforms.uWetness.value = weather.wetness;
    this.uniforms.uCameraPos.value.copy(camera.position);
    this.uniforms.uNearRadius.value = this.getEffectiveNearRadius();
    this.uniforms.uGroundRadius.value = this.getEffectiveGroundRadius();
    this.uniforms.uMicroRadius.value = clamp(MICRO_RADIUS_M * this.qualityRadiusScale, 48, 104);
    this.uniforms.uFarGrassRadius.value = this.getEffectiveFarGrassRadius();

    if (!isTerrain || !this.cfg.ENABLE_DENSE_FOREST) {
      this.group.visible = false;
      this.activeCounts = { nearTrees: 0, midClumps: 0, undergrowth: 0 };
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

    const needScan =
      !Number.isFinite(this.lastScanX) ||
      Math.hypot(px - this.lastScanX, pz - this.lastScanZ) > 28 ||
      (this.buildQueue.length === 0 && elapsed - this.lastScanTime > 1.2);
    if (needScan) {
      this.scanNeededCells(px, pz);
      this.scanFarGrassCells(px, pz);
      this.lastScanX = px;
      this.lastScanZ = pz;
      this.lastScanTime = elapsed;
    }

    const isFast = this.playerSpeedMps > 20;
    this.pumpCellBuilds(isFast ? 1.8 : 2.2);
    this.pumpFarGrassBuilds(isFast ? 0.8 : 1.0);

    const yaw = camera.rotation.y;
    const pitch = camera.rotation.x;
    const camMoved = !Number.isFinite(this.lastPackX) ? Infinity : Math.hypot(px - this.lastPackX, pz - this.lastPackZ);
    const camTurned = Math.abs(yaw - this.lastPackYaw) + Math.abs(pitch - this.lastPackPitch);
    if (this.packDirty || this.farPackDirty || camMoved > 6.0 || camTurned > 0.08) {
      this.packVisibleInstances(camera, px, pz, this.packDirty);
      this.packVisibleFarGrass(px, pz, this.farPackDirty);
      this.packDirty = false;
      this.farPackDirty = false;
      this.lastPackX = px;
      this.lastPackZ = pz;
      this.lastPackYaw = yaw;
      this.lastPackPitch = pitch;
    }
  }

  getCounts(): VegetationCounts {
    return this.activeCounts;
  }

  collectNearbyTrunks(px: number, pz: number, radiusM: number, out: TrunkCollider[]): void {
    out.length = 0;
    if (!this.cfg.ENABLE_DENSE_FOREST) return;
    const gx0 = Math.floor((px - radiusM) / NEAR_CELL_M);
    const gx1 = Math.floor((px + radiusM) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - radiusM) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + radiusM) / NEAR_CELL_M);
    const maxSq = radiusM * radiusM;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.nearCells.get(`near:${gx},${gz}`);
        if (!cell) continue;
        const list = cell.trunksColl;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          const dx = t.x - px;
          const dz = t.z - pz;
          if (dx * dx + dz * dz <= maxSq) {
            out.push(t);
          }
        }
      }
    }
  }

  collectNearbyLogs(px: number, pz: number, radiusM: number, out: LogCollider[]): void {
    out.length = 0;
    if (!this.cfg.ENABLE_DENSE_FOREST) return;
    const gx0 = Math.floor((px - radiusM) / NEAR_CELL_M);
    const gx1 = Math.floor((px + radiusM) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - radiusM) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + radiusM) / NEAR_CELL_M);
    const maxSq = (radiusM + 4.0) * (radiusM + 4.0);

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.nearCells.get(`near:${gx},${gz}`);
        if (!cell) continue;
        const list = cell.logsColl;
        for (let i = 0; i < list.length; i++) {
          const l = list[i];
          const mx = (l.ax + l.bx) * 0.5 - px;
          const mz = (l.az + l.bz) * 0.5 - pz;
          if (mx * mx + mz * mz <= maxSq) {
            out.push(l);
          }
        }
      }
    }
  }

  collectNearbyCasters(px: number, pz: number, maxDist: number, limit: number, out: BlobCaster[]): void {
    if (!this.cfg.ENABLE_DENSE_FOREST) return;
    const gx0 = Math.floor((px - maxDist) / NEAR_CELL_M);
    const gx1 = Math.floor((px + maxDist) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - maxDist) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + maxDist) / NEAR_CELL_M);
    const maxSq = maxDist * maxDist;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.nearCells.get(`near:${gx},${gz}`);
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

  /** Collects the closest rocks, bushes, and fallen logs within torch radius (zero per-frame heap churn). */
  private readonly _torchDistSqScratch: number[] = [];

  collectNearbyTorchPropCasters(px: number, pz: number, maxDist: number, limit: number, out: BlobCaster[]): void {
    out.length = 0;
    if (!this.cfg.ENABLE_DENSE_FOREST || limit <= 0) return;
    const dists = this._torchDistSqScratch;
    dists.length = 0;
    const gx0 = Math.floor((px - maxDist) / NEAR_CELL_M);
    const gx1 = Math.floor((px + maxDist) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - maxDist) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + maxDist) / NEAR_CELL_M);
    const maxSq = maxDist * maxDist;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.nearCells.get(`near:${gx},${gz}`);
        if (!cell) continue;
        const list = cell.torchPropCasters;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          const dx = c.x - px;
          const dz = c.z - pz;
          const dSq = dx * dx + dz * dz;
          if (dSq > maxSq) continue;
          if (out.length < limit) {
            out.push(c);
            dists.push(dSq);
          } else {
            // Replace farthest slot only if this prop is closer
            let worstIdx = 0;
            let worstD = dists[0];
            for (let k = 1; k < limit; k++) {
              if (dists[k] > worstD) {
                worstD = dists[k];
                worstIdx = k;
              }
            }
            if (dSq < worstD) {
              out[worstIdx] = c;
              dists[worstIdx] = dSq;
            }
          }
        }
      }
    }
  }

  collectNearbyTorchStumps(px: number, pz: number, radiusM: number, out: TorchStumpCollider[]): void {
    if (!this.cfg.ENABLE_DENSE_FOREST) return;
    const gx0 = Math.floor((px - radiusM) / NEAR_CELL_M);
    const gx1 = Math.floor((px + radiusM) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - radiusM) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + radiusM) / NEAR_CELL_M);
    const maxSq = radiusM * radiusM;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.nearCells.get(`near:${gx},${gz}`);
        if (!cell) continue;
        const list = cell.torchStumps;
        for (let i = 0; i < list.length; i++) {
          const st = list[i];
          const dx = st.x - px;
          const dz = st.z - pz;
          if (dx * dx + dz * dz <= maxSq) out.push(st);
        }
      }
    }
  }

  collectNearbyTorchRocks(px: number, pz: number, radiusM: number, out: TorchRockCollider[]): void {
    if (!this.cfg.ENABLE_DENSE_FOREST) return;
    const gx0 = Math.floor((px - radiusM) / NEAR_CELL_M);
    const gx1 = Math.floor((px + radiusM) / NEAR_CELL_M);
    const gz0 = Math.floor((pz - radiusM) / NEAR_CELL_M);
    const gz1 = Math.floor((pz + radiusM) / NEAR_CELL_M);
    const maxSq = radiusM * radiusM;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.nearCells.get(`near:${gx},${gz}`);
        if (!cell) continue;
        const list = cell.torchRocks;
        for (let i = 0; i < list.length; i++) {
          const rk = list[i];
          const dx = rk.x - px;
          const dz = rk.z - pz;
          if (dx * dx + dz * dz <= maxSq) out.push(rk);
        }
      }
    }
  }

  clear(): void {
    this.fields.clear();
    this.lastFieldHit = null;
    this.groundContextProvider = null;
    this.mapSeed = 0;
    this.invalidateCells();
    this.activeCounts = { nearTrees: 0, midClumps: 0, undergrowth: 0 };
  }

  dispose(): void {
    this.clear();
    this.disposeBucket(this.nearConifers);
    this.disposeBucket(this.nearBroads);
    this.disposeBucket(this.nearBirches);
    this.disposeBucket(this.nearDwarves);
    this.disposeBucket(this.nearPines);
    this.disposeBucket(this.nearWillows);
    this.disposeBucket(this.nearAutumns);
    this.disposeBucket(this.nearDeadTrees);
    this.disposeBucket(this.nearFallenLogs);
    this.disposeBucket(this.nearLogsMossy);
    this.disposeBucket(this.nearLogsBranch);
    this.disposeBucket(this.nearStumps);
    this.disposeBucket(this.nearStumpsSnag);
    this.disposeBucket(this.nearDeadBranches);
    this.disposeBucket(this.nearBarkDebris);
    this.disposeBucket(this.nearBushes);
    this.disposeBucket(this.nearFerns);
    this.disposeBucket(this.nearFernsShade);
    this.disposeBucket(this.nearGrass);
    this.disposeBucket(this.nearBroadGrass);
    this.disposeBucket(this.nearTallGrass);
    this.disposeBucket(this.nearDryTufts);
    this.disposeBucket(this.nearWildflowers);
    this.disposeBucket(this.nearWildflowersCool);
    this.disposeBucket(this.nearStones);
    this.disposeBucket(this.nearReeds);
    this.disposeBucket(this.nearSedges);
    this.disposeBucket(this.nearSaplingsConifer);
    this.disposeBucket(this.nearSaplingsBroad);
    this.disposeBucket(this.nearSaplingsMtn);
    this.disposeBucket(this.nearMushrooms);
    this.disposeBucket(this.nearMushroomsSingle);
    this.disposeBucket(this.nearMushroomsBrown);
    this.disposeBucket(this.nearMushroomsBrownSingle);
    this.disposeBucket(this.nearMushroomsChanterelle);
    this.disposeBucket(this.nearMushroomsChanterelleSingle);
    this.disposeBucket(this.nearMushroomsShelf);
    this.disposeBucket(this.nearMushroomsPale);
    this.disposeBucket(this.nearMushroomsFlat);
    this.disposeBucket(this.nearMushroomsHoney);
    this.disposeBucket(this.nearJunipers);
    this.disposeBucket(this.nearHeathers);
    this.disposeBucket(this.nearBlueberries);
    this.disposeBucket(this.nearAlpineMosses);
    this.disposeBucket(this.nearWoodlandMosses);
    this.disposeBucket(this.nearLeafLitters);
    this.disposeBucket(this.nearConiferLitters);
    this.disposeBucket(this.nearWoodlandClovers);
    this.disposeBucket(this.nearLichenBoulders);
    this.disposeBucket(this.nearSnowBushes);
    this.disposeBucket(this.nearFrostedGrass);
    this.disposeBucket(this.nearFrozenSeedHeads);
    this.disposeBucket(this.nearHardyWhiteFlowers);
    this.disposeBucket(this.nearSnowStones);
    this.disposeBucket(this.nearSnowJunipers);
    this.disposeBucket(this.farGrass);
    this.disposeBucket(this.farTallGrass);
    this.disposeBucket(this.farWildflowers);
    this.cardGeo.dispose();
    this.matGeo.dispose();
    this.boulderGeo.dispose();
    this.mossGeo.dispose();
    this.logGeo.dispose();
    this.logMossyGeo.dispose();
    this.logBranchGeo.dispose();
    this.fallbackCloudTex.dispose();
    this.fallbackSnowFrostTex.dispose();
    this.coniferMat.dispose();
    this.broadMat.dispose();
    this.birchMat.dispose();
    this.dwarfMat.dispose();
    this.pineMat.dispose();
    this.willowMat.dispose();
    this.autumnMat.dispose();
    this.deadTreeMat.dispose();
    this.fallenLogMat.dispose();
    this.stumpMat.dispose();
    this.stumpSnagMat.dispose();
    this.deadBranchMat.dispose();
    this.barkDebrisMat.dispose();
    this.bushMat.dispose();
    this.fernMat.dispose();
    this.fernShadeMat.dispose();
    this.grassMat.dispose();
    this.broadGrassMat.dispose();
    this.tallGrassMat.dispose();
    this.dryTuftMat.dispose();
    this.wildflowerMat.dispose();
    this.wildflowerCoolMat.dispose();
    this.stoneMat.dispose();
    this.reedMat.dispose();
    this.sedgeMat.dispose();
    this.saplingConiferMat.dispose();
    this.saplingBroadMat.dispose();
    this.saplingMtnMat.dispose();
    this.mushroomMat.dispose();
    this.mushroomSingleMat.dispose();
    this.mushroomBrownMat.dispose();
    this.mushroomBrownSingleMat.dispose();
    this.mushroomChanterelleMat.dispose();
    this.mushroomChanterelleSingleMat.dispose();
    this.mushroomShelfMat.dispose();
    this.mushroomPaleMat.dispose();
    this.mushroomFlatMat.dispose();
    this.mushroomHoneyMat.dispose();
    this.juniperMat.dispose();
    this.maquisBushMat.dispose();
    this.rosemaryMat.dispose();
    this.goldenGrassMat.dispose();
    this.thornBushMat.dispose();
    this.termiteMoundMat.dispose();
    this.redOatGrassMat.dispose();
    this.elephantGrassMat.dispose();
    this.bleachedBranchMat.dispose();
    this.graniteOutcropMat.dispose();
    this.desertShrubMat.dispose();
    this.pomegranateMat.dispose();
    this.figMat.dispose();
    this.oleanderMat.dispose();
    this.tamariskMat.dispose();
    this.saltbushMat.dispose();
    this.camelThornMat.dispose();
    this.fallenFrondMat.dispose();
    this.tropicalFernMat.dispose();
    this.lianaMat.dispose();
    this.heatherMat.dispose();
    this.blueberryMat.dispose();
    this.alpineMossMat.dispose();
    this.woodlandMossMat.dispose();
    this.leafLitterMat.dispose();
    this.coniferLitterMat.dispose();
    this.woodlandCloverMat.dispose();
    this.lichenBoulderMat.dispose();
    this.snowBushMat.dispose();
    this.frostedGrassMat.dispose();
    this.frozenSeedHeadMat.dispose();
    this.hardyWhiteFlowerMat.dispose();
    this.snowStoneMat.dispose();
    this.snowJuniperMat.dispose();
    this.farGrassMat.dispose();
    this.farTallGrassMat.dispose();
    this.farWildflowerMat.dispose();
    for (const dm of this.depthMats) dm.dispose();
    this.group.parent?.remove(this.group);
  }
}
