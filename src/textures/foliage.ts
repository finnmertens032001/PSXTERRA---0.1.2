/**
 * Procedural foliage textures painted at 4x resolution, nearest-downscaled, and
 * alpha-cut at 50% (alpha is strictly 0 or 255). Dark desaturated early-2000s palette.
 * Target mean ~RGB(43, 57, 28), sat ~0.5, only ~5% sparse highlight pixels.
 */

import * as THREE from 'three';
import { hash1D, hash2D, tileableNoise2D } from '../core/noise';
import { MEADOW_GRASS_PALETTE, TREE_FOLIAGE_PALETTE, WOOD_PALETTE, type RGB } from '../style/palettes';
import { ditherBufferToPalette } from '../style/dither';
import {
  CLUMP_TEX_H,
  CLUMP_TEX_W,
  makeCanvas,
  makeMipmappedTextureFromCanvas,
  makeMipmappedTextureFromRgba,
  makeNearestTexture,
  resampleCanvasNearest,
  STANDARD_TEX_H,
  STANDARD_TEX_W,
  TREE_TEX_H,
  TREE_TEX_W,
} from './texUtils';
import { speciesCrownBaseFrac } from '../terrain/bakedTrees';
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
} from '../world/forestField';
import { createMediterraneanFoliageRaw } from './mediterraneanFoliage';
import { createWarmBiomeFoliageRaw } from './warmBiomeFoliage';
import { createOasisFloraTextures } from './oasisFoliage';
import { createSavannaFoliageRaw } from './savannaFoliage';
import { createRegionalFoliageRaw } from './regionalFoliage';

export const BILLBOARD_ATLAS_COLS = 3;
export const BILLBOARD_SNOW_ROW_OFFSET = 39;
export const BILLBOARD_ATLAS_ROWS = 78;
export const BILLBOARD_CELL_W = 64;
export const BILLBOARD_CELL_H = 96;

export const IMPOSTOR_ATLAS_COLS = 4;
export const IMPOSTOR_SNOW_ROW_OFFSET = 4;
export const IMPOSTOR_ATLAS_ROWS = 8;
export const IMPOSTOR_CELL_W = 64;
export const IMPOSTOR_CELL_H = 96;

export interface FoliageTextureSet {
  conifer: THREE.Texture;
  broadleaf: THREE.Texture;
  birch: THREE.Texture;
  dwarfPine: THREE.Texture;
  pine: THREE.Texture;
  willow: THREE.Texture;
  autumnBroadleaf: THREE.Texture;
  deadTree: THREE.Texture;
  mtnSpruceNarrow: THREE.Texture;
  mtnSpruceFull: THREE.Texture;
  mtnFir: THREE.Texture;
  mtnPine: THREE.Texture;
  mtnSapling: THREE.Texture;
  mtnDeadConifer: THREE.Texture;
  beech: THREE.Texture;
  aspen: THREE.Texture;
  maple: THREE.Texture;
  larch: THREE.Texture;
  alder: THREE.Texture;
  oldOak: THREE.Texture;
  holmOak: THREE.Texture;
  corkOak: THREE.Texture;
  aleppoPine: THREE.Texture;
  umbrellaPine: THREE.Texture;
  cypress: THREE.Texture;
  oliveTree: THREE.Texture;
  orangeTree: THREE.Texture;
  datePalm: THREE.Texture;
  datePalmAutumn: THREE.Texture;
  fanPalm: THREE.Texture;
  acacia: THREE.Texture;
  baobab: THREE.Texture;
  canopyTree: THREE.Texture;
  junglePalm: THREE.Texture;
  westernHemlock: THREE.Texture;
  douglasFir: THREE.Texture;
  sitkaSpruce: THREE.Texture;
  westernRedcedar: THREE.Texture;
  redAlder: THREE.Texture;
  siberianSpruce: THREE.Texture;
  // Snowy / frosted near variants (1:1 matched to billboardAtlas rows 39..77)
  coniferSnow: THREE.Texture;
  broadleafBare: THREE.Texture;
  birchBare: THREE.Texture;
  dwarfPineSnow: THREE.Texture;
  pineSnow: THREE.Texture;
  willowBare: THREE.Texture;
  autumnBare: THREE.Texture;
  deadTreeSnow: THREE.Texture;
  mtnSpruceNarrowSnow: THREE.Texture;
  mtnSpruceFullSnow: THREE.Texture;
  mtnFirSnow: THREE.Texture;
  mtnPineSnow: THREE.Texture;
  mtnSaplingSnow: THREE.Texture;
  mtnDeadConiferSnow: THREE.Texture;
  beechBare: THREE.Texture;
  aspenBare: THREE.Texture;
  mapleBare: THREE.Texture;
  larchSnow: THREE.Texture;
  alderBare: THREE.Texture;
  oldOakBare: THREE.Texture;
  holmOakSnow: THREE.Texture;
  corkOakSnow: THREE.Texture;
  aleppoPineSnow: THREE.Texture;
  umbrellaPineSnow: THREE.Texture;
  cypressSnow: THREE.Texture;
  oliveTreeSnow: THREE.Texture;
  orangeTreeSnow: THREE.Texture;
  datePalmSnow: THREE.Texture;
  fanPalmSnow: THREE.Texture;
  acaciaSnow: THREE.Texture;
  baobabSnow: THREE.Texture;
  canopyTreeSnow: THREE.Texture;
  junglePalmSnow: THREE.Texture;
  westernHemlockSnow: THREE.Texture;
  douglasFirSnow: THREE.Texture;
  sitkaSpruceSnow: THREE.Texture;
  westernRedcedarSnow: THREE.Texture;
  redAlderBare: THREE.Texture;
  siberianSpruceSnow: THREE.Texture;
  bush: THREE.CanvasTexture;
  maquisBush: THREE.CanvasTexture;
  rosemary: THREE.CanvasTexture;
  goldenGrass: THREE.CanvasTexture;
  thornBush: THREE.CanvasTexture;
  termiteMound: THREE.CanvasTexture;
  desertShrub: THREE.CanvasTexture;
  whistlingThorn: THREE.Texture;
  candelabraEuphorbia: THREE.Texture;
  sausageTree: THREE.Texture;
  feverTree: THREE.Texture;
  whistlingThornSnow: THREE.Texture;
  candelabraEuphorbiaSnow: THREE.Texture;
  sausageTreeSnow: THREE.Texture;
  feverTreeSnow: THREE.Texture;
  redOatGrass: THREE.CanvasTexture;
  elephantGrass: THREE.CanvasTexture;
  bleachedBranch: THREE.CanvasTexture;
  graniteOutcrop: THREE.CanvasTexture;
  savannaGroundVariants: THREE.CanvasTexture;
  pomegranate: THREE.CanvasTexture;
  fig: THREE.CanvasTexture;
  oleander: THREE.CanvasTexture;
  tamarisk: THREE.CanvasTexture;
  saltbush: THREE.CanvasTexture;
  camelThorn: THREE.CanvasTexture;
  fallenFrond: THREE.CanvasTexture;
  tropicalFern: THREE.CanvasTexture;
  liana: THREE.CanvasTexture;
  fern: THREE.CanvasTexture;
  grassTuft: THREE.CanvasTexture;
  tallGrass: THREE.CanvasTexture;
  wildflower: THREE.CanvasTexture;
  wildflowerCool: THREE.CanvasTexture;
  dryTuft: THREE.CanvasTexture;
  stone: THREE.CanvasTexture;
  mushroom: THREE.CanvasTexture;
  mushroomSingle: THREE.CanvasTexture;
  mushroomBrown: THREE.CanvasTexture;
  mushroomBrownSingle: THREE.CanvasTexture;
  mushroomChanterelle: THREE.CanvasTexture;
  mushroomChanterelleSingle: THREE.CanvasTexture;
  mushroomShelf: THREE.CanvasTexture;
  mushroomPale: THREE.CanvasTexture;
  mushroomFlat: THREE.CanvasTexture;
  mushroomHoney: THREE.CanvasTexture;
  deadBranch: THREE.CanvasTexture;
  woodlandMoss: THREE.CanvasTexture;
  leafLitter: THREE.CanvasTexture;
  coniferLitter: THREE.CanvasTexture;
  woodlandClover: THREE.CanvasTexture;
  barkDebris: THREE.CanvasTexture;
  fernShade: THREE.CanvasTexture;
  broadGrass: THREE.CanvasTexture;
  shoreReed: THREE.CanvasTexture;
  sedge: THREE.CanvasTexture;
  juniper: THREE.CanvasTexture;
  heather: THREE.CanvasTexture;
  blueberry: THREE.CanvasTexture;
  alpineMoss: THREE.CanvasTexture;
  lichenBoulder: THREE.CanvasTexture;
  // Snowy ground flora & stones
  snowBush: THREE.CanvasTexture;
  frostedGrass: THREE.CanvasTexture;
  frozenSeedHead: THREE.CanvasTexture;
  hardyWhiteFlower: THREE.CanvasTexture;
  snowStone: THREE.CanvasTexture;
  snowJuniper: THREE.CanvasTexture;
  // Crossed-plane tree stumps (bare + snowy) & shared tileable PS1/PS2 snow-frost overlay
  stump?: THREE.CanvasTexture;
  stumpSnow?: THREE.CanvasTexture;
  stumpSnag?: THREE.CanvasTexture;
  stumpSnagSnow?: THREE.CanvasTexture;
  snowFrostOverlay?: THREE.CanvasTexture;
  coniferClump: THREE.Texture;
  broadleafClump: THREE.Texture;
  mixedClump: THREE.Texture;
  billboardAtlas: THREE.Texture;
  impostorAtlas: THREE.Texture;
  dispose: () => void;
}

function pickFoliageColor(roll: number): string {
  if (roll > 0.95) return 'rgb(82,96,42)';
  if (roll > 0.84) return 'rgb(60,84,36)';
  if (roll > 0.50) return 'rgb(48,56,26)';
  if (roll > 0.24) return 'rgb(36,60,36)';
  return 'rgb(36,36,12)';
}

/**
 * Removes disconnected opaque pixel islands (alpha >= 128) via 8-neighbor BFS.
 * Always keeps the largest connected silhouette; when keepBottomAnchored is true
 * (grass tufts, flowers, reeds, mushrooms), also preserves separate stems touching
 * the bottom 22% of the texture so multi-blade ground flora stays intact.
 */
export function removeDetachedAlphaIslands(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  keepBottomAnchored = false,
): number {
  const total = width * height;
  if (total === 0) return 0;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const compSizes: number[] = [0];
  const compAnchored: boolean[] = [false];
  const bottomY = Math.floor(height * 0.78);
  let nextLabel = 1;
  let largestLabel = 0;
  let largestSize = 0;

  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || data[start * 4 + 3] < 128) continue;
    const label = nextLabel++;
    let head = 0;
    let tail = 0;
    let anchored = false;
    labels[start] = label;
    queue[tail++] = start;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx / width) | 0;
      if (keepBottomAnchored && y >= bottomY) anchored = true;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const row = ny * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const ni = row + nx;
          if (labels[ni] === 0 && data[ni * 4 + 3] >= 128) {
            labels[ni] = label;
            queue[tail++] = ni;
          }
        }
      }
    }

    compSizes.push(tail);
    compAnchored.push(anchored);
    if (tail > largestSize) {
      largestSize = tail;
      largestLabel = label;
    }
  }

  if (nextLabel <= 2) return 0;
  let removed = 0;
  for (let i = 0; i < total; i++) {
    const lbl = labels[i];
    if (lbl === 0 || lbl === largestLabel) continue;
    if (keepBottomAnchored && compAnchored[lbl]) continue;
    const o = i * 4;
    data[o] = 0;
    data[o + 1] = 0;
    data[o + 2] = 0;
    data[o + 3] = 0;
    removed++;
  }
  return removed;
}

export interface OrganicBarkOptions {
  /** Base wood tone RGB before ridge/furrow/fiber shading */
  baseRgb: RGB;
  /** Subtle warm/cool offset added on raised ridges */
  ridgeTint?: RGB;
  /** Number of main vertical furrows across the trunk face */
  ridgeFreq: number;
  /** Vertical scale of domain-warping noise (higher = shorter, tighter plates) */
  verticalScale: number;
  /** Contrast multiplier for furrows & crevices */
  contrast?: number;
  /** Slight organic curve offset (e.g. leaning willow or crooked dead snag) */
  centerOffsetAt?: (t: number) => number;
  /** Optional subtle moss flecking strength near trunk base (0..1) */
  baseMoss?: number;
  /** Optional palette quantization for crisp PS1 wood tones (used on non-downscaleAlphaCut trees) */
  palette?: ReadonlyArray<RGB>;
}

/**
 * Paints rich, organic, sinuous PS1 furrowed bark across a tapered trunk region
 * at 1-texel precision (4px blocks matching the 4x supersampled canvas),
 * matching the procedural noise+furrow style of createBarkTexture() with distinct
 * species bark tones and zero blocky rectangles.
 */
export function paintOrganicBarkTrunk(
  ctx: CanvasRenderingContext2D,
  cxBase: number,
  yTop: number,
  yBot: number,
  halfWTop: number,
  halfWBot: number,
  seed: number,
  opts: OrganicBarkOptions,
): void {
  const step = 4; // 1 final texture pixel on the 4x supersampled canvas
  const yStart = Math.max(0, Math.floor(yTop / step) * step);
  const yEnd = Math.ceil(yBot / step) * step;
  const hSpan = Math.max(step, yBot - yTop);
  const contrast = opts.contrast ?? 1.0;
  const rTint = opts.ridgeTint ?? [12, 6, -6];
  const baseMoss = opts.baseMoss ?? 0;

  for (let py = yStart; py < yEnd; py += step) {
    const t = Math.max(0, Math.min(1, (py + step * 0.5 - yTop) / hSpan));
    const hw = halfWTop + (halfWBot - halfWTop) * t;
    const cx = cxBase + (opts.centerOffsetAt ? opts.centerOffsetAt(t) : 0);
    const xStart = Math.floor((cx - hw) / step) * step;
    const xEnd = Math.ceil((cx + hw) / step) * step;
    // Tile vertically over a natural ~64-texel trunk period so tall trunks show rich continuous bark
    const vn = ((py / step) % 64) / 64;

    for (let px = xStart; px < xEnd; px += step) {
      const uFrac = (px + step * 0.5 - (cx - hw)) / Math.max(1, hw * 2);
      if (uFrac < 0 || uFrac > 1) continue;

      const uTile = uFrac;
      const vTile = vn * opts.verticalScale;
      const warp = tileableNoise2D(uTile * 4, vTile * 2, 4, Math.max(1, Math.round(opts.verticalScale * 2)), seed);
      const ridgeA = tileableNoise2D(uTile * 7 + warp * 0.45, vTile * 3, 7, Math.max(1, Math.round(opts.verticalScale * 3)), seed + 29);
      const ridgeB = tileableNoise2D(uTile * 14, vTile * 5, 14, Math.max(1, Math.round(opts.verticalScale * 5)), seed + 61);
      const fiber = tileableNoise2D(uTile * 20, vTile * 4, 20, Math.max(1, Math.round(opts.verticalScale * 4)), seed + 97);
      const grime = (hash2D(Math.floor(px / step), Math.floor(py / step), seed + 131) - 0.5) * 14;

      const groove = Math.abs(Math.sin(uTile * Math.PI * opts.ridgeFreq + warp * 3.0 + ridgeA * 1.1));
      const deepCrevice = groove < 0.22 ? -24 : 0;
      const fineBreak = ridgeB < 0.16 ? -10 : 0;
      // Subtle rounded cylinder lighting across trunk width (brighter slightly left-of-center)
      const cyl = 0.78 + 0.30 * Math.sin(uFrac * Math.PI * 0.92 + 0.12);
      const shade =
        ((groove - 0.46) * 52 +
          (ridgeA - 0.5) * 30 +
          (ridgeB - 0.5) * 18 +
          (fiber - 0.5) * 13 +
          deepCrevice +
          fineBreak) *
          contrast +
        grime * 0.55;

      const ridgeHighlight = Math.max(0, groove - 0.55) * 1.6;
      let r = (opts.baseRgb[0] + shade + rTint[0] * ridgeHighlight) * cyl;
      let g = (opts.baseRgb[1] + shade * 0.94 + rTint[1] * ridgeHighlight) * cyl;
      let b = (opts.baseRgb[2] + shade * 0.84 + rTint[2] * ridgeHighlight) * cyl;

      if (baseMoss > 0 && t > 0.80) {
        const mossN = tileableNoise2D(uTile * 6, vTile * 4, 6, Math.max(1, Math.round(opts.verticalScale * 4)), seed + 173);
        const mossAmt = ((t - 0.80) / 0.20) * Math.min(0.28, baseMoss);
        if (mossN > 0.62 - mossAmt * 0.22) {
          r = r * 0.78 + 46 * 0.22;
          g = g * 0.74 + 66 * 0.26;
          b = b * 0.80 + 30 * 0.20;
        }
      }

      if (opts.palette && opts.palette.length > 0) {
        // Light Bayer-like ordered dither offset keeps PS1 palette feel without checkerboard stripes
        const tx = Math.floor(px / step) & 3;
        const ty = Math.floor(py / step) & 3;
        const bayer = (((tx * 5 + ty * 9) & 15) / 16 - 0.5) * 14;
        const cr = Math.max(0, Math.min(255, r + bayer));
        const cg = Math.max(0, Math.min(255, g + bayer));
        const cb = Math.max(0, Math.min(255, b + bayer));
        let best = opts.palette[0];
        let bestD = Infinity;
        for (let pi = 0; pi < opts.palette.length; pi++) {
          const p = opts.palette[pi];
          const dr = cr - p[0];
          const dg = cg - p[1];
          const db = cb - p[2];
          const d = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
          if (d < bestD) {
            bestD = d;
            best = p;
          }
        }
        r = best[0];
        g = best[1];
        b = best[2];
      }

      ctx.fillStyle = `rgb(${Math.max(0, Math.min(255, Math.round(r)))},${Math.max(0, Math.min(255, Math.round(g)))},${Math.max(0, Math.min(255, Math.round(b)))})`;
      ctx.fillRect(px, py, step, step);
    }
  }
}

const DEAD_WOOD_PALETTE: ReadonlyArray<RGB> = [
  [38, 34, 30],
  [54, 49, 42],
  [70, 64, 54],
  [88, 80, 68],
  [104, 94, 80],
  [120, 108, 92],
  [64, 56, 48],
];

export const PINE_BARK_PALETTE: ReadonlyArray<RGB> = [
  [34, 22, 14],
  [54, 34, 22],
  [74, 46, 28],
  [96, 62, 38],
  [118, 76, 46],
  [134, 88, 54],
  [64, 42, 28],
];

const WILLOW_BARK_PALETTE: ReadonlyArray<RGB> = [
  [32, 28, 22],
  [48, 42, 34],
  [66, 56, 44],
  [84, 72, 56],
  [102, 88, 68],
  [56, 50, 38],
];

const BIRCH_BARK_PALETTE: ReadonlyArray<RGB> = [
  [42, 38, 34],   // dark lenticel
  [68, 62, 56],   // weathered fissure / base
  [112, 106, 96], // mid grey bark
  [146, 140, 128], // shaded cream
  [172, 166, 152], // classic birch cream
  [192, 186, 172], // sunlit silver birch
];

const BEECH_BARK_PALETTE: ReadonlyArray<RGB> = [
  [52, 50, 46],
  [74, 72, 68],
  [96, 94, 88],
  [118, 114, 108],
  [136, 132, 124],
  [84, 80, 74],
];

const ASPEN_BARK_PALETTE: ReadonlyArray<RGB> = [
  [40, 38, 32],   // dark diamond knot
  [68, 66, 56],   // furrowed lower bark
  [108, 108, 94], // pale olive-grey
  [138, 138, 122],
  [162, 160, 142],
  [180, 176, 158],
];

const LARCH_BARK_PALETTE: ReadonlyArray<RGB> = [
  [42, 32, 24],
  [62, 48, 36],
  [82, 64, 48],
  [104, 82, 60],
  [124, 98, 72],
  [72, 56, 42],
];

/** Snapshots the high-res bark canvas right after drawing the trunk and before painting foliage. */
export function snapshotBarkLayer(hi: HTMLCanvasElement): Uint8ClampedArray {
  return hi.getContext('2d')!.getImageData(0, 0, hi.width, hi.height).data.slice();
}

export function downscaleAlphaCut(
  hi: HTMLCanvasElement,
  outW: number,
  outH: number,
  keepBottomAnchored = true,
  preserveWood = false,
  woodPalette: ReadonlyArray<RGB> = WOOD_PALETTE,
  barkSnap: Uint8ClampedArray | null = null,
  foliagePalette: ReadonlyArray<RGB> = TREE_FOLIAGE_PALETTE,
): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(outW, outH);
  const src = hi.getContext('2d')!.getImageData(0, 0, hi.width, hi.height).data;
  const out = ctx.createImageData(outW, outH);
  const dst = out.data;
  const sx = hi.width / outW;
  const sy = hi.height / outH;

  // Snapshot pre-quantized bark pixels so TREE_FOLIAGE_PALETTE never crushes tree trunks to olive-green
  const woodMask = preserveWood ? new Uint8Array(outW * outH) : null;
  const woodSnap = preserveWood ? new Uint8ClampedArray(dst.length) : null;

  for (let y = 0; y < outH; y++) {
    const srcY = Math.min(hi.height - 1, Math.floor(y * sy));
    for (let x = 0; x < outW; x++) {
      const srcX = Math.min(hi.width - 1, Math.floor(x * sx));
      const si = (srcY * hi.width + srcX) * 4;
      const p = y * outW + x;
      const di = p * 4;
      const r = src[si];
      const g = src[si + 1];
      const b = src[si + 2];
      const a = src[si + 3] >= 128 ? 255 : 0;
      dst[di] = r;
      dst[di + 1] = g;
      dst[di + 2] = b;
      dst[di + 3] = a;
      if (woodMask && woodSnap && a > 0) {
        const matchedSnap =
          barkSnap !== null &&
          barkSnap[si + 3] >= 128 &&
          Math.abs(r - barkSnap[si]) <= 2 &&
          Math.abs(g - barkSnap[si + 1]) <= 2 &&
          Math.abs(b - barkSnap[si + 2]) <= 2;
        if (matchedSnap || (!barkSnap && r >= g + 4 && r > b + 8)) {
          woodMask[p] = 1;
          woodSnap[di] = r;
          woodSnap[di + 1] = g;
          woodSnap[di + 2] = b;
          woodSnap[di + 3] = 255;
        }
      }
    }
  }
  ditherBufferToPalette(dst, outW, outH, foliagePalette, 0.28, 22);
  if (woodMask && woodSnap) {
    // Only re-quantize when barkSnap wasn't already quantized to its exact species palette
    if (!barkSnap) {
      ditherBufferToPalette(woodSnap, outW, outH, woodPalette, 0.18, 20);
    }
    for (let p = 0; p < outW * outH; p++) {
      if (!woodMask[p]) continue;
      const di = p * 4;
      dst[di] = woodSnap[di];
      dst[di + 1] = woodSnap[di + 1];
      dst[di + 2] = woodSnap[di + 2];
    }
  }
  removeDetachedAlphaIslands(dst, outW, outH, keepBottomAnchored);
  ctx.putImageData(out, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

function buildConiferTexture(): THREE.CanvasTexture {
  const outW = 128;
  const outH = 256;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const tiers = 14;

  // Dark inner bark stem tying every needle tier down to a grounded trunk base
  ctx.fillStyle = 'rgb(64,44,28)';
  ctx.beginPath();
  ctx.moveTo(cx - 22, h);
  ctx.lineTo(cx - 5, h * 0.12);
  ctx.lineTo(cx + 5, h * 0.12);
  ctx.lineTo(cx + 22, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.52, h, 11, 22, 1381, {
    baseRgb: [66, 44, 28],
    ridgeTint: [16, 8, -4],
    ridgeFreq: 4.8,
    verticalScale: 2.0,
    contrast: 1.25,
    baseMoss: 0.12,
    palette: WOOD_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.08 + frac * 0.8);
    const halfSpan = w * (0.07 + Math.pow(frac, 0.82) * 0.41);

    ctx.fillStyle = t < 3 ? 'rgb(36,60,36)' : 'rgb(36,36,12)';
    ctx.beginPath();
    ctx.moveTo(cx, yBase - 46 - frac * 18);
    ctx.lineTo(cx - halfSpan * 0.46, yBase + 22);
    ctx.lineTo(cx + halfSpan * 0.46, yBase + 22);
    ctx.closePath();
    ctx.fill();

    const branches = 18 + Math.floor(frac * 24);
    for (let b = 0; b < branches; b++) {
      const bf = b / Math.max(1, branches - 1);
      const side = bf * 2 - 1;
      const r1 = hash1D(t * 97 + b * 13, 1401);
      const r2 = hash1D(t * 53 + b * 31, 1409);
      const bx = cx + side * halfSpan * (0.14 + r1 * 0.88);
      const by = yBase + Math.abs(side) * (10 + r2 * 24);
      const col = pickFoliageColor(hash1D(t * 17 + b * 41, 1423));
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(cx + side * halfSpan * 0.04, yBase - 28 - r2 * 14);
      ctx.lineTo(bx + (r1 - 0.5) * 26, by + 26);
      ctx.lineTo(bx - side * 24, by + 4 + r1 * 12);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = 4;
      for (let k = 0; k < 4; k++) {
        const kr = hash1D(t * 311 + b * 19 + k, 1433);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + (kr - 0.5) * 34, by + 10 + kr * 18);
        ctx.stroke();
      }
    }
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, WOOD_PALETTE, barkSnap);
}

function buildLeafCrown(size: number, seed: number, slender: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(size * 4, size * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.45;
  const clusters = slender ? 28 : 34;

  // Inner woody stem & branching limbs anchor all leaf clusters into one connected tree crown
  const barkCol = slender ? 'rgb(168,164,152)' : 'rgb(64,46,30)';
  const limbCol = slender ? 'rgb(112,106,92)' : 'rgb(54,38,24)';
  const botHalf = slender ? 19 : 23;
  ctx.fillStyle = barkCol;
  ctx.beginPath();
  ctx.moveTo(cx - botHalf, h);
  ctx.lineTo(cx - 8, h * 0.36);
  ctx.lineTo(cx + 8, h * 0.36);
  ctx.lineTo(cx + botHalf, h);
  ctx.closePath();
  ctx.fill();
  if (slender) {
    // Classic pale silver birch bark with crisp horizontal dark lenticels and weathered base flare
    paintOrganicBarkTrunk(ctx, cx, h * 0.38, h, 8, botHalf, seed + 17, {
      baseRgb: [164, 158, 144],
      ridgeTint: [18, 16, 12],
      ridgeFreq: 3.2,
      verticalScale: 1.9,
      contrast: 0.92,
      baseMoss: 0.06,
      palette: BIRCH_BARK_PALETTE,
    });
    for (let m = 0; m < 16; m++) {
      const my = h * (0.42 + hash1D(m * 31, seed + 211) * 0.52);
      const t = (my - h * 0.36) / (h * 0.64);
      const hw = 8 + (botHalf - 8) * Math.max(0, Math.min(1, t));
      const mx = cx + (hash1D(m * 17, seed + 223) - 0.5) * hw * 1.1;
      const mw = Math.max(8, hw * (0.45 + hash1D(m * 43, seed + 229) * 0.45));
      ctx.fillStyle = m % 3 === 0 ? 'rgb(42,38,34)' : 'rgb(68,62,56)';
      ctx.fillRect(Math.round(mx - mw * 0.5), Math.round(my), Math.round(mw), 4 + (m % 2) * 4);
    }
    ctx.fillStyle = 'rgb(68,62,56)';
    ctx.fillRect(Math.round(cx - botHalf), Math.round(h * 0.93), Math.round(botHalf * 2), Math.round(h * 0.07));
  } else {
    // Sturdy furrowed broadleaf oak/beech bark with root flare
    paintOrganicBarkTrunk(ctx, cx, h * 0.36, h, 8, botHalf, seed + 17, {
      baseRgb: [72, 50, 32],
      ridgeTint: [16, 9, -4],
      ridgeFreq: 4.8,
      verticalScale: 2.0,
      contrast: 1.28,
      baseMoss: 0.12,
      palette: WOOD_PALETTE,
    });
  }
  const barkSnap = snapshotBarkLayer(hi);

  const limbAngles = [-1.05, -0.58, -0.18, 0.22, 0.62, 1.08];
  ctx.strokeStyle = limbCol;
  ctx.lineCap = 'round';
  for (let i = 0; i < limbAngles.length; i++) {
    const la = limbAngles[i];
    const startY = h * (0.76 - (i % 3) * 0.14);
    const len = w * (slender ? 0.22 : 0.29) * (0.82 + hash1D(i * 19, seed + 91) * 0.28);
    const endX = cx + Math.sin(la) * len;
    const endY = startY - Math.cos(la * 0.65) * len * 0.85;
    ctx.lineWidth = slender ? 9 : 13;
    ctx.beginPath();
    ctx.moveTo(cx, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();
  }

  for (let i = 0; i < clusters; i++) {
    const a = hash1D(i * 23, seed) * Math.PI * 2;
    const rad = Math.pow(hash1D(i * 41, seed + 7), 0.62) * w * (slender ? 0.26 : 0.32);
    const lx = cx + Math.cos(a) * rad;
    const ly = cy + Math.sin(a) * rad * (slender ? 1.15 : 0.90);
    const baseR = w * (0.085 + hash1D(i * 59, seed + 19) * 0.06);

    // Connect each outer cluster back toward the central crown stem
    ctx.strokeStyle = limbCol;
    ctx.lineWidth = slender ? 5 : 7;
    ctx.beginPath();
    ctx.moveTo(cx, Math.min(h * 0.80, ly + baseR * 0.75));
    ctx.lineTo(lx, ly);
    ctx.stroke();

    for (let k = 0; k < 14; k++) {
      const ka = hash1D(i * 101 + k * 7, seed + 31) * Math.PI * 2;
      const kd = hash1D(i * 73 + k * 13, seed + 43) * baseR;
      const x = lx + Math.cos(ka) * kd;
      const y = ly + Math.sin(ka) * kd;
      const shade = hash1D(i * 137 + k * 29, seed + 61);
      // Darken underside slightly for baked crown volume
      const bias = y > cy ? -0.18 : 0.04;
      ctx.fillStyle = pickFoliageColor(Math.max(0, Math.min(1, shade + bias)));
      ctx.beginPath();
      ctx.ellipse(x, y, 16 + shade * 12, 10 + shade * 8, ka, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(
    hi,
    size,
    size,
    false,
    true,
    slender ? BIRCH_BARK_PALETTE : WOOD_PALETTE,
    barkSnap,
  );
}

function buildBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 65; i++) {
    const r1 = hash1D(i * 17, 1601);
    const r2 = hash1D(i * 31, 1609);
    const x = w * (0.14 + r1 * 0.72);
    const y = h * (0.36 + r2 * 0.58);
    ctx.fillStyle = pickFoliageColor(hash1D(i * 47, 1621) - (y > h * 0.74 ? 0.10 : 0));
    ctx.beginPath();
    ctx.ellipse(x, y, 18 + r1 * 12, 12 + r2 * 10, r1 * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

function buildGrassTuftTexture(): THREE.CanvasTexture {
  // Crisp low-res 32x32 PS1 grass tuft with dense overlapping emerald/lime blades
  const out = 32;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Dense dark mossy base cushion so tufts blend cleanly into ground turf
  ctx.fillStyle = 'rgb(24,42,18)';
  ctx.fillRect(Math.round(w * 0.08), Math.round(h * 0.80), Math.round(w * 0.84), Math.round(h * 0.20));
  for (let i = 0; i < 38; i++) {
    const r1 = hash1D(i * 19, 1511);
    const r2 = hash1D(i * 37, 1523);
    const x0 = w * (0.06 + (i / 37) * 0.88 + (r1 - 0.5) * 0.08);
    const lean = (r2 - 0.5) * w * 0.36;
    const tipY = h * (0.14 + (1 - r2) * 0.36);
    const bw = 5 + r1 * 3;
    ctx.fillStyle =
      r1 > 0.72
        ? 'rgb(66,90,42)'
        : r1 > 0.34
          ? 'rgb(44,68,30)'
          : 'rgb(26,46,20)';
    ctx.beginPath();
    ctx.moveTo(x0 - bw, h);
    ctx.quadraticCurveTo(x0 + lean * 0.35, h * 0.58, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.35 + bw * 0.8, h * 0.62, x0 + bw, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false, WOOD_PALETTE, null, MEADOW_GRASS_PALETTE);
}

function buildDwarfPineTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const minX = w * 0.08;
  const maxX = w * 0.92;

  // Low gnarled twisting krummholz woody stems near ground base
  ctx.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const x0 = w * (0.40 + (t - 0.5) * 0.24);
    const x1 = w * (0.18 + t * 0.64);
    const y1 = h * (0.58 + hash1D(i * 37, 1903) * 0.22);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(62,48,32)' : 'rgb(48,38,26)';
    ctx.lineWidth = 7 + (i % 3) * 2;
    ctx.beginPath();
    ctx.moveTo(x0, h * 0.98);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, h * 0.80, x1, y1);
    ctx.stroke();
  }

  // Organic layered feathery pine-needle cushions (no giant flat triangles, padded away from edges)
  const pads = 18;
  for (let p = 0; p < pads; p++) {
    const r1 = hash1D(p * 23, 1901);
    const r2 = hash1D(p * 41, 1907);
    const arch = Math.sin(r1 * Math.PI);
    const cx = Math.max(minX + w * 0.09, Math.min(maxX - w * 0.09, w * (0.16 + r1 * 0.68)));
    const cy = h * (0.90 - r2 * (0.14 + arch * 0.38));
    const rx = w * (0.08 + hash1D(p * 59, 1913) * 0.065);
    const ry = h * (0.045 + hash1D(p * 71, 1919) * 0.04);

    // Dark shaded underside cushion
    ctx.fillStyle = 'rgb(28,38,16)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + ry * 0.28, rx * 0.95, ry * 0.85, (r1 - 0.5) * 0.25, 0, Math.PI * 2);
    ctx.fill();

    // Feathery needle sprigs radiating from each bough cushion
    const needles = 22;
    for (let k = 0; k < needles; k++) {
      const nr1 = hash1D(p * 113 + k * 19, 1923);
      const nr2 = hash1D(p * 131 + k * 31, 1929);
      const ang = -Math.PI * (0.08 + nr1 * 0.84);
      const dist = 0.2 + nr2 * 0.8;
      const sx = cx + Math.cos(ang) * rx * dist * 0.72;
      const sy = cy + Math.sin(ang) * ry * dist * 0.55;
      const eRx = 8 + nr2 * 7;
      const eRy = 5 + nr1 * 4;
      const ex = Math.max(minX + eRx, Math.min(maxX - eRx, sx + Math.cos(ang) * (18 + nr2 * 22)));
      const ey = Math.max(h * 0.14, Math.min(h * 0.98, sy + Math.sin(ang) * (14 + nr1 * 18)));
      const shade = hash1D(p * 151 + k * 43, 1933) + (cy < h * 0.62 ? 0.10 : -0.14);
      const col = pickFoliageColor(Math.max(0, Math.min(1, shade)));
      ctx.strokeStyle = col;
      ctx.lineWidth = 4.5 + nr1 * 3.0;
      ctx.beginPath();
      ctx.moveTo(sx, sy + 6);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(
        (sx + ex) * 0.5,
        (sy + ey) * 0.5,
        eRx,
        eRy,
        ang * 0.4,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out);
}

function buildFernTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 16; i++) {
    const r1 = hash1D(i * 29, 1931);
    const r2 = hash1D(i * 43, 1949);
    const baseX = w * (0.42 + (r1 - 0.5) * 0.22);
    const tipX = w * (0.08 + (i / 15) * 0.84);
    const tipY = h * (0.16 + r2 * 0.34);
    ctx.fillStyle = r2 > 0.78 ? 'rgb(60,84,36)' : r2 > 0.35 ? 'rgb(48,56,26)' : 'rgb(36,60,36)';
    ctx.beginPath();
    ctx.moveTo(baseX - 10, h);
    ctx.quadraticCurveTo((baseX + tipX) * 0.5, h * 0.45, tipX, tipY);
    ctx.quadraticCurveTo((baseX + tipX) * 0.5 + 14, h * 0.52, baseX + 10, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

function drawSpruceSilhouette(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  botY: number,
  halfW: number,
  seed: number,
  darkBias: number,
  minX: number,
  maxX: number,
  snowy = false,
): void {
  const hSpan = botY - topY;
  // Omit thin trunk pixels in distant impostors so silhouettes never break into vertical noise lines.

  const tiers = 11;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const y = topY + hSpan * frac;
    const span = halfW * (0.18 + Math.pow(frac, 0.80) * 0.82);
    const vertBoost = (1 - frac) * 0.14 - frac * 0.18;
    const darkCol = snowy
      ? 'rgb(48,64,58)'
      : pickFoliageColor(Math.max(0, Math.min(1, 0.18 + darkBias + vertBoost)));
    const leftX = Math.max(minX, cx - span * 0.82);
    const rightX = Math.min(maxX, cx + span * 0.82);

    // Full cohesive bough core (softens high-contrast holes at distance)
    ctx.fillStyle = darkCol;
    ctx.beginPath();
    ctx.moveTo(cx, y - hSpan * 0.11);
    ctx.lineTo(leftX, y + hSpan * 0.06);
    ctx.lineTo(rightX, y + hSpan * 0.06);
    ctx.closePath();
    ctx.fill();

    // Irregular feathery drooping boughs on left and right (no stark flat triangles)
    const boughs = 5 + Math.floor(frac * 5);
    for (let b = 0; b < boughs; b++) {
      const bf = boughs === 1 ? 0 : (b / (boughs - 1)) * 2 - 1;
      const r1 = hash1D(seed + t * 47 + b * 17, 2111);
      const r2 = hash1D(seed + t * 61 + b * 29, 2129);
      const bRx = Math.max(3.0, span * (0.20 + r2 * 0.12));
      const bRy = Math.max(2.4, hSpan * (0.040 + r1 * 0.022));
      const bx = Math.max(minX + bRx, Math.min(maxX - bRx, cx + bf * span * (0.34 + r1 * 0.66)));
      const by = y + Math.abs(bf) * hSpan * 0.04 + (r2 - 0.5) * hSpan * 0.02;
      const shade = r1 * 0.60 + 0.22 + darkBias + vertBoost;
      ctx.fillStyle = snowy
        ? (r2 > 0.35 ? 'rgb(60,78,70)' : 'rgb(46,62,56)')
        : pickFoliageColor(Math.max(0, Math.min(1, shade)));
      ctx.beginPath();
      ctx.ellipse(bx, by, bRx, bRy, bf * 0.34, 0, Math.PI * 2);
      ctx.fill();

      // Muted blue-grey snow cap resting on upper spruce boughs (no extreme black/white noise)
      if (snowy && (r1 > 0.18 || frac < 0.38)) {
        const capCol = shade > 0.52
          ? 'rgb(166,178,190)'
          : shade > 0.28
            ? 'rgb(148,162,176)'
            : 'rgb(130,146,162)';
        ctx.fillStyle = capCol;
        ctx.beginPath();
        ctx.ellipse(bx, by - bRy * 0.36, bRx * 0.88, Math.max(2.0, bRy * 0.72), bf * 0.30, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

function drawLeafSilhouette(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  seed: number,
  darkBias: number,
  snowy = false,
): void {
  if (snowy) {
    // Cohesive frosted winter crown mounds (zero thin stick twigs or trunk pixels at far distance)
    for (let i = 0; i < 16; i++) {
      const r1 = hash1D(seed + i * 23, 2231);
      const r2 = hash1D(seed + i * 41, 2243);
      const ang = r1 * Math.PI * 2;
      const dist = Math.sqrt(r2);
      const x = cx + Math.cos(ang) * rx * dist * 0.68;
      const y = cy + Math.sin(ang) * ry * dist * 0.70;
      const mRx = Math.max(3.2, rx * 0.42);
      const mRy = Math.max(2.8, ry * 0.38);
      const upper = y < cy;
      ctx.fillStyle = upper
        ? (r2 > 0.45 ? 'rgb(154,166,180)' : 'rgb(134,148,164)')
        : (darkBias < 0 ? 'rgb(78,86,94)' : 'rgb(96,104,112)');
      ctx.beginPath();
      ctx.ellipse(x, y, mRx, mRy, ang * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  for (let i = 0; i < 20; i++) {
    const r1 = hash1D(seed + i * 23, 2203);
    const r2 = hash1D(seed + i * 41, 2213);
    const ang = r1 * Math.PI * 2;
    const dist = Math.sqrt(r2);
    const x = cx + Math.cos(ang) * rx * dist * 0.72;
    const y = cy + Math.sin(ang) * ry * dist * 0.72;
    const shade = hash1D(seed + i * 53, 2221) * 0.68 + 0.16 + darkBias + (y < cy ? 0.14 : -0.22);
    ctx.fillStyle = pickFoliageColor(Math.max(0, Math.min(1, shade)));
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.38, ry * 0.36, ang, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawUnevenClumpCell(
  ctx: CanvasRenderingContext2D,
  offsetX: number,
  offsetY: number,
  cellW: number,
  cellH: number,
  kind: 'conifer' | 'broadleaf' | 'mixed' | 'mtnConifer',
  variant: number,
  snowy = false,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(offsetX, offsetY, cellW, cellH);
  ctx.clip();

  // Enforce transparent side margins so silhouettes never clip to straight vertical walls
  const padX = cellW * 0.055;
  const minX = offsetX + padX;
  const maxX = offsetX + cellW - padX;
  const innerW = maxX - minX;

  const kindSalt = kind === 'conifer' ? 101 : kind === 'broadleaf' ? 307 : kind === 'mtnConifer' ? 853 : 613;
  const vSalt = variant * 997 + kindSalt;

  // Back row crowns (darker, creating deep recessed gaps) + front row peaks (brighter crowns)
  for (let pass = 0; pass < 2; pass++) {
    const darkBias = pass === 0 ? -0.24 : 0.08;
    const nTrees = kind === 'mtnConifer' ? (pass === 0 ? 7 : 5) : (pass === 0 ? 5 : 4);
    for (let i = 0; i < nTrees; i++) {
      const idx = pass * 7 + i;
      const r1 = hash1D(idx * 37 + vSalt, 2309);
      const r2 = hash1D(idx * 61 + vSalt, 2333);
      const r3 = hash1D(idx * 89 + vSalt, 2357);

      const isConifer =
        kind === 'conifer' || kind === 'mtnConifer' || (kind === 'mixed' && ((idx + variant) % 3 !== 1));
      const halfW = cellW * (
        kind === 'mtnConifer'
          ? 0.058 + r1 * 0.036
          : isConifer
            ? 0.08 + r1 * 0.045
            : 0.095 + r1 * 0.045
      );
      const rawCx = minX + ((i + 0.22 + r1 * 0.56) / nTrees) * innerW;
      const cx = Math.max(minX + halfW * 0.65, Math.min(maxX - halfW * 0.65, rawCx));

      // Strong height modulation across crowns so treetops form a natural jagged spire skyline
      const peakDip = i % 2 === variant % 2 ? 0.02 : (kind === 'mtnConifer' ? 0.16 : 0.18);
      const treeTop =
        offsetY +
        cellH * (
          pass === 0
            ? (kind === 'mtnConifer' ? 0.03 : 0.05) + r2 * 0.28 + peakDip * 0.6
            : (kind === 'mtnConifer' ? 0.10 : 0.13) + r2 * 0.30 + peakDip
        );
      const botY = offsetY + cellH * (0.90 + r3 * 0.08);

      if (isConifer) {
        drawSpruceSilhouette(
          ctx,
          cx,
          treeTop,
          botY,
          halfW,
          idx * 97 + vSalt,
          darkBias,
          minX,
          maxX,
          snowy,
        );
      } else {
        const spanH = botY - treeTop;
        const crownY = treeTop + spanH * 0.44;
        const maxRx = Math.min(halfW, (cx - minX) / 1.12, (maxX - cx) / 1.12);
        drawLeafSilhouette(
          ctx,
          cx,
          crownY,
          Math.max(4, maxRx),
          spanH * 0.44,
          idx * 113 + vSalt,
          darkBias,
          snowy,
        );
      }
    }
  }
  ctx.restore();
}

function buildClumpTexture(kind: 'conifer' | 'broadleaf' | 'mixed' | 'mtnConifer'): THREE.CanvasTexture {
  const outW = 192;
  const outH = 128;
  const { canvas: hi, ctx } = makeCanvas(outW * 2, outH * 2);
  drawUnevenClumpCell(ctx, 0, 0, hi.width, hi.height, kind, 0, false);
  return downscaleAlphaCut(hi, outW, outH);
}

/**
 * Builds the Tier 3 far-impostor atlas (4 uneven variants x 8 rows:
 * rows 0..3 normal conifer/broadleaf/mixed/mtnConifer; rows 4..7 matching snowy/bare-frosted rows).
 */
function buildImpostorAtlasTexture(): THREE.Texture {
  const atlasW = IMPOSTOR_ATLAS_COLS * IMPOSTOR_CELL_W;
  const atlasH = IMPOSTOR_ATLAS_ROWS * IMPOSTOR_CELL_H;
  const { canvas: hi, ctx } = makeCanvas(atlasW * 2, atlasH * 2);
  const kinds: Array<'conifer' | 'broadleaf' | 'mixed' | 'mtnConifer'> = [
    'conifer',
    'broadleaf',
    'mixed',
    'mtnConifer',
  ];

  for (let row = 0; row < IMPOSTOR_ATLAS_ROWS; row++) {
    const snowy = row >= IMPOSTOR_SNOW_ROW_OFFSET;
    const kind = kinds[row % 4];
    for (let col = 0; col < IMPOSTOR_ATLAS_COLS; col++) {
      drawUnevenClumpCell(
        ctx,
        col * IMPOSTOR_CELL_W * 2,
        row * IMPOSTOR_CELL_H * 2,
        IMPOSTOR_CELL_W * 2,
        IMPOSTOR_CELL_H * 2,
        kind,
        col,
        snowy,
      );
    }
  }
  const src = hi.getContext('2d')!.getImageData(0, 0, hi.width, hi.height).data;
  const dst = new Uint8ClampedArray(atlasW * atlasH * 4);
  for (let row = 0; row < IMPOSTOR_ATLAS_ROWS; row++) {
    const cellY0 = row * IMPOSTOR_CELL_H;
    for (let col = 0; col < IMPOSTOR_ATLAS_COLS; col++) {
      const cellX0 = col * IMPOSTOR_CELL_W;
      // Enforce 2 px transparent margin inside each cell so atlas filtering never bleeds
      for (let py = 2; py < IMPOSTOR_CELL_H - 2; py++) {
        const y = cellY0 + py;
        const sy = Math.min(hi.height - 1, y * 2);
        for (let px = 2; px < IMPOSTOR_CELL_W - 2; px++) {
          const x = cellX0 + px;
          const sx = Math.min(hi.width - 1, x * 2);
          const si = (sy * hi.width + sx) * 4;
          const di = (y * atlasW + x) * 4;
          // 2x2 box average to reduce 1px edge sparkle before mip generation
          let r = 0;
          let g = 0;
          let b = 0;
          let hits = 0;
          for (let oy = 0; oy < 2; oy++) {
            const yy = Math.min(hi.height - 1, sy + oy);
            for (let ox = 0; ox < 2; ox++) {
              const xx = Math.min(hi.width - 1, sx + ox);
              const oi = (yy * hi.width + xx) * 4;
              if (src[oi + 3] >= 128) {
                r += src[oi];
                g += src[oi + 1];
                b += src[oi + 2];
                hits++;
              }
            }
          }
          if (hits >= 2) {
            dst[di] = Math.round(r / hits);
            dst[di + 1] = Math.round(g / hits);
            dst[di + 2] = Math.round(b / hits);
            dst[di + 3] = 255;
          }
        }
      }
    }
  }
  return makeMipmappedTextureFromRgba(dst, atlasW, atlasH, {
    alphaTest: 0.45,
    cellWidth: IMPOSTOR_CELL_W,
    cellHeight: IMPOSTOR_CELL_H,
    maxLevels: 5,
    dilatePasses: 3,
    mipContrastSoften: 0.28,
    repeat: false,
    isColor: true,
  });
}

function buildPineTexture(): THREE.CanvasTexture {
  const outW = 112;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  // Tall bare reddish-brown Scots pine trunk with organic vertical furrowed plates
  ctx.fillStyle = 'rgb(88,58,36)';
  ctx.beginPath();
  ctx.moveTo(cx - 20, h);
  ctx.lineTo(cx - 9, h * 0.24);
  ctx.lineTo(cx + 9, h * 0.24);
  ctx.lineTo(cx + 20, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.24, h, 9, 20, 2477, {
    baseRgb: [94, 58, 34],
    ridgeTint: [22, 10, -4],
    ridgeFreq: 4.0,
    verticalScale: 1.7,
    contrast: 1.28,
    baseMoss: 0.08,
    palette: PINE_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Horizontal spreading bough pads in upper 48%
  const pads = [
    { x: 0.5, y: 0.14, rx: 0.24, ry: 0.065 },
    { x: 0.34, y: 0.26, rx: 0.22, ry: 0.06 },
    { x: 0.66, y: 0.28, rx: 0.23, ry: 0.06 },
    { x: 0.48, y: 0.36, rx: 0.34, ry: 0.075 },
    { x: 0.28, y: 0.46, rx: 0.2, ry: 0.055 },
    { x: 0.72, y: 0.44, rx: 0.2, ry: 0.055 },
  ];
  for (let p = 0; p < pads.length; p++) {
    const pad = pads[p];
    const px = pad.x * w;
    const py = pad.y * h;
    // Branch limb connecting to trunk
    ctx.strokeStyle = 'rgb(64,44,26)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(cx, py + 24);
    ctx.lineTo(px, py + 4);
    ctx.stroke();

    for (let i = 0; i < 36; i++) {
      const a = hash1D(p * 89 + i * 17, 2503) * Math.PI * 2;
      const r = Math.sqrt(hash1D(p * 53 + i * 29, 2521));
      const lx = px + Math.cos(a) * r * w * pad.rx;
      const ly = py + Math.sin(a) * r * h * pad.ry;
      const shade = hash1D(p * 37 + i * 43, 2539) - (ly > py ? 0.18 : -0.06);
      ctx.fillStyle = shade > 0.7 ? 'rgb(64,86,38)' : shade > 0.3 ? 'rgb(44,64,30)' : 'rgb(28,44,22)';
      ctx.beginPath();
      ctx.ellipse(lx, ly, 24, 12, a * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, PINE_BARK_PALETTE, barkSnap);
}

function buildWillowTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Sturdy gnarled leaning trunk with flared root base clearly visible beneath the dome
  const trunkTopY = h * 0.44;
  const willowOffset = (t: number) => Math.sin(t * Math.PI) * 9 - 3;
  ctx.fillStyle = 'rgb(70,56,42)';
  ctx.beginPath();
  ctx.moveTo(cx - 34, h);
  ctx.quadraticCurveTo(cx - 24, h * 0.86, cx - 20, h * 0.72);
  ctx.quadraticCurveTo(cx - 16, h * 0.56, cx - 13, trunkTopY);
  ctx.lineTo(cx + 15, trunkTopY);
  ctx.quadraticCurveTo(cx + 18, h * 0.56, cx + 22, h * 0.72);
  ctx.quadraticCurveTo(cx + 26, h * 0.86, cx + 36, h);
  ctx.closePath();
  ctx.fill();

  paintOrganicBarkTrunk(ctx, cx, trunkTopY, h, 14, 28, 2601, {
    baseRgb: [72, 58, 44],
    ridgeTint: [16, 12, 0],
    ridgeFreq: 5.4,
    verticalScale: 2.1,
    contrast: 1.32,
    centerOffsetAt: willowOffset,
    baseMoss: 0.18,
    palette: WILLOW_BARK_PALETTE,
  });

  // Heavy spreading arching primary boughs emerging from the trunk fork
  const boughs = [
    { x0: cx - 8, y0: h * 0.49, cx: cx - 72, cy: h * 0.34, x1: cx - 152, y1: h * 0.35, lw: 16 },
    { x0: cx - 4, y0: h * 0.45, cx: cx - 56, cy: h * 0.24, x1: cx - 118, y1: h * 0.21, lw: 13 },
    { x0: cx + 2, y0: h * 0.44, cx: cx - 8, cy: h * 0.20, x1: cx - 18, y1: h * 0.14, lw: 11 },
    { x0: cx + 6, y0: h * 0.46, cx: cx + 64, cy: h * 0.24, x1: cx + 124, y1: h * 0.22, lw: 13 },
    { x0: cx + 10, y0: h * 0.50, cx: cx + 80, cy: h * 0.35, x1: cx + 158, y1: h * 0.37, lw: 16 },
  ];
  for (let i = 0; i < boughs.length; i++) {
    const b = boughs[i];
    ctx.strokeStyle = 'rgb(64,52,38)';
    ctx.lineWidth = b.lw;
    ctx.beginPath();
    ctx.moveTo(b.x0, b.y0);
    ctx.quadraticCurveTo(b.cx, b.cy, b.x1, b.y1);
    ctx.stroke();

    ctx.strokeStyle = 'rgb(88,72,54)';
    ctx.lineWidth = Math.max(4, b.lw * 0.38);
    ctx.beginPath();
    ctx.moveTo(b.x0 - 2, b.y0 - 2);
    ctx.quadraticCurveTo(b.cx - 2, b.cy - 3, b.x1, b.y1 - 2);
    ctx.stroke();
  }
  const barkSnap = snapshotBarkLayer(hi);

  // Back-layer deep shadowed dome canopy (gives volumetric rounded umbrella silhouette)
  const backLobes = [
    { x: 0.50, y: 0.23, rx: 0.28, ry: 0.15 },
    { x: 0.31, y: 0.31, rx: 0.19, ry: 0.14 },
    { x: 0.69, y: 0.32, rx: 0.19, ry: 0.14 },
    { x: 0.19, y: 0.41, rx: 0.11, ry: 0.12 },
    { x: 0.81, y: 0.42, rx: 0.11, ry: 0.12 },
  ];
  for (let i = 0; i < backLobes.length; i++) {
    const l = backLobes[i];
    ctx.fillStyle = 'rgb(38,56,28)';
    ctx.beginPath();
    ctx.ellipse(w * l.x, h * l.y, w * l.rx, h * l.ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Organic scalloped leafy clusters forming the rounded dome crown
  const leafPalette = [
    'rgb(42,62,30)',
    'rgb(54,78,36)',
    'rgb(68,94,42)',
    'rgb(86,112,48)',
    'rgb(104,128,56)',
  ];
  for (let i = 0; i < 165; i++) {
    const r1 = hash1D(i * 23, 2609);
    const r2 = hash1D(i * 41, 2621);
    const r3 = hash1D(i * 59, 2633);
    const angle = r1 * Math.PI * 1.18 - Math.PI * 0.09; // Upper hemisphere dome
    const rad = Math.sqrt(r2);
    const lx = cx + Math.cos(angle) * (w * 0.39) * rad;
    const ly = h * 0.40 - Math.sin(angle) * (h * 0.30) * rad + (r3 - 0.5) * 18;
    // Slight sunlit gradient toward the crown top
    const heightLight = Math.max(0, Math.min(1, (h * 0.46 - ly) / (h * 0.36)));
    const shade = Math.max(0, Math.min(0.99, heightLight * 0.65 + r3 * 0.45 - 0.12));
    ctx.fillStyle = leafPalette[Math.floor(shade * leafPalette.length)];
    const rx = 14 + r3 * 16;
    const ry = 10 + r2 * 12;
    ctx.beginPath();
    ctx.ellipse(lx, ly, rx, ry, (r1 - 0.5) * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Delicate, gently curved drooping weeping tendrils hanging from the dome rim
  // Arch stays higher in the middle so the sturdy willow trunk remains clearly visible
  for (let i = 0; i < 42; i++) {
    const t = i / 41;
    const r1 = hash1D(i * 19, 2657);
    const r2 = hash1D(i * 37, 2663);
    const r3 = hash1D(i * 53, 2671);
    const side = (t - 0.5) * 2; // -1..1
    const absSide = Math.abs(side);

    // Keep the center trunk window open with shorter high fringe; longer curtains on outer flanks
    const anchorX = cx + side * w * (0.06 + 0.35 * absSide) + (r1 - 0.5) * 18;
    const anchorY = h * (0.28 + absSide * 0.11 + (r2 - 0.5) * 0.06);
    const isOuter = absSide > 0.38;
    const maxDrop = isOuter
      ? h * (0.26 + r2 * 0.16 + (1 - Math.abs(absSide - 0.72)) * 0.08)
      : h * (0.11 + r2 * 0.09);
    const endY = Math.min(h * 0.80, anchorY + maxDrop);
    const sway = side * (10 + r3 * 16) + (r1 - 0.5) * 14;
    const colIdx = Math.max(0, Math.min(leafPalette.length - 1, Math.floor(r3 * 3 + (isOuter ? 1 : 0))));

    // Thin tapered weeping stem
    ctx.strokeStyle = leafPalette[colIdx];
    ctx.lineWidth = isOuter ? 3.2 + r2 * 2.0 : 2.8 + r2 * 1.4;
    ctx.beginPath();
    ctx.moveTo(anchorX, anchorY);
    ctx.quadraticCurveTo(anchorX + sway * 0.55, (anchorY + endY) * 0.52, anchorX + sway * 0.85, endY);
    ctx.stroke();

    // Small beaded drooping leaf tufts along the strand so it reads airy and leafy after downscale
    const beads = isOuter ? 4 : 2;
    for (let b = 0; b < beads; b++) {
      const u = (b + 0.35) / (beads + 0.25);
      const bx =
        (1 - u) * (1 - u) * anchorX +
        2 * (1 - u) * u * (anchorX + sway * 0.55) +
        u * u * (anchorX + sway * 0.85);
      const by =
        (1 - u) * (1 - u) * anchorY +
        2 * (1 - u) * u * ((anchorY + endY) * 0.52) +
        u * u * endY;
      ctx.fillStyle = leafPalette[Math.max(0, Math.min(leafPalette.length - 1, colIdx + (b === 0 ? 0 : b % 2)))];
      const taper = 1 - u * 0.42;
      ctx.beginPath();
      ctx.ellipse(bx, by, 5.2 * taper + r1 * 2.2, 8.8 * taper + r2 * 3.0, sway * 0.008, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Sunlit crown-top leaf highlights to reinforce rounded umbrella volume
  for (let i = 0; i < 48; i++) {
    const r1 = hash1D(i * 31, 2687);
    const r2 = hash1D(i * 47, 2693);
    const angle = Math.PI * (0.14 + r1 * 0.72);
    const rad = 0.58 + r2 * 0.36;
    const lx = cx + Math.cos(angle) * w * 0.34 * rad;
    const ly = h * 0.35 - Math.sin(angle) * h * 0.26 * rad;
    ctx.fillStyle = r2 > 0.5 ? 'rgb(112,136,60)' : 'rgb(90,116,50)';
    ctx.beginPath();
    ctx.ellipse(lx, ly, 12 + r1 * 10, 8 + r2 * 7, (r1 - 0.5) * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }

  return downscaleAlphaCut(hi, out, out, true, true, WILLOW_BARK_PALETTE, barkSnap);
}

function buildAutumnBroadleafTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.45;
  const palette = [
    'rgb(122,74,28)',
    'rgb(138,94,32)',
    'rgb(96,62,24)',
    'rgb(104,84,32)',
    'rgb(72,62,24)',
  ];
  // Inner woody stem & branching limbs anchor autumn clusters so no leaves float loose
  ctx.fillStyle = 'rgb(74,52,34)';
  ctx.beginPath();
  ctx.moveTo(cx - 23, h);
  ctx.lineTo(cx - 8, h * 0.36);
  ctx.lineTo(cx + 8, h * 0.36);
  ctx.lineTo(cx + 23, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.36, h, 8, 23, 2701, {
    baseRgb: [72, 50, 32],
    ridgeTint: [12, 6, -4],
    ridgeFreq: 4.2,
    verticalScale: 2.0,
    contrast: 1.05,
    baseMoss: 0.34,
    palette: WOOD_PALETTE,
  });

  const limbAngles = [-1.05, -0.58, -0.18, 0.22, 0.62, 1.08];
  ctx.strokeStyle = 'rgb(54,38,24)';
  ctx.lineCap = 'round';
  for (let i = 0; i < limbAngles.length; i++) {
    const la = limbAngles[i];
    const startY = h * (0.76 - (i % 3) * 0.14);
    const len = w * 0.29 * (0.82 + hash1D(i * 19, 2791) * 0.28);
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.moveTo(cx, startY);
    ctx.lineTo(cx + Math.sin(la) * len, startY - Math.cos(la * 0.65) * len * 0.85);
    ctx.stroke();
  }

  for (let i = 0; i < 34; i++) {
    const a = hash1D(i * 23, 2711) * Math.PI * 2;
    const rad = Math.pow(hash1D(i * 41, 2719), 0.62) * w * 0.32;
    const lx = cx + Math.cos(a) * rad;
    const ly = cy + Math.sin(a) * rad * 0.90;
    const baseR = w * (0.085 + hash1D(i * 59, 2729) * 0.06);

    ctx.strokeStyle = 'rgb(54,38,24)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(cx, Math.min(h * 0.80, ly + baseR * 0.75));
    ctx.lineTo(lx, ly);
    ctx.stroke();

    for (let k = 0; k < 14; k++) {
      const ka = hash1D(i * 101 + k * 7, 2741) * Math.PI * 2;
      const kd = hash1D(i * 73 + k * 13, 2753) * baseR;
      const x = lx + Math.cos(ka) * kd;
      const y = ly + Math.sin(ka) * kd;
      const roll = hash1D(i * 137 + k * 29, 2767);
      ctx.fillStyle = palette[Math.floor(roll * palette.length) % palette.length];
      ctx.beginPath();
      ctx.ellipse(x, y, 16 + roll * 12, 10 + roll * 8, ka, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const { canvas, ctx: outCtx } = makeCanvas(out, out);
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(out, out);
  const dst = img.data;
  for (let y = 0; y < out; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < out; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * out + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  removeDetachedAlphaIslands(dst, out, out, false);
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

function buildDeadTreeTexture(): THREE.CanvasTexture {
  const outW = 96;
  const outH = 192;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.strokeStyle = 'rgb(88,80,68)';
  ctx.lineCap = 'round';
  // Weathered crooked main snag trunk with organic twisted deadwood grain
  ctx.lineWidth = 26;
  ctx.beginPath();
  ctx.moveTo(cx - 4, h);
  ctx.lineTo(cx + 8, h * 0.62);
  ctx.lineTo(cx - 10, h * 0.34);
  ctx.lineTo(cx + 4, h * 0.08);
  ctx.stroke();
  paintOrganicBarkTrunk(ctx, cx, h * 0.14, h, 8, 13, 2909, {
    baseRgb: [86, 78, 66],
    ridgeTint: [14, 12, 8],
    ridgeFreq: 4.0,
    verticalScale: 1.8,
    contrast: 1.08,
    centerOffsetAt: (t) => (t < 0.34 ? -10 + (t / 0.34) * 14 : t < 0.62 ? 8 - ((t - 0.34) / 0.28) * 18 : -4 + ((t - 0.62) / 0.38) * 12) * 0.55,
    palette: DEAD_WOOD_PALETTE,
  });

  // Bare snapped branches
  const limbs = [
    [cx + 4, h * 0.72, cx + 92, h * 0.58, 12],
    [cx + 2, h * 0.56, cx - 88, h * 0.42, 11],
    [cx - 6, h * 0.44, cx + 82, h * 0.28, 10],
    [cx - 8, h * 0.30, cx - 72, h * 0.16, 8],
    [cx + 2, h * 0.22, cx + 54, h * 0.10, 7],
    [cx + 46, h * 0.64, cx + 104, h * 0.48, 6],
    [cx - 46, h * 0.49, cx - 96, h * 0.32, 6],
  ];
  for (let i = 0; i < limbs.length; i++) {
    const [x0, y0, x1, y1, lw] = limbs[i];
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(96,86,72)' : 'rgb(68,62,54)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo((x0 + x1) * 0.5 + (i % 2 === 0 ? -12 : 12), (y0 + y1) * 0.5 + 8);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  const { canvas, ctx: outCtx } = makeCanvas(outW, outH);
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(outW, outH);
  const dst = img.data;
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * outW + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

function buildTallGrassTexture(): THREE.CanvasTexture {
  // Crisp low-res 32x32 PS1 tall meadow grass curtain with lush sweeping emerald/lime tips
  const out = 32;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.fillStyle = 'rgb(22,40,18)';
  ctx.fillRect(Math.round(w * 0.06), Math.round(h * 0.74), Math.round(w * 0.88), Math.round(h * 0.26));
  for (let i = 0; i < 42; i++) {
    const r1 = hash1D(i * 23, 2819);
    const r2 = hash1D(i * 41, 2833);
    const x0 = w * (0.04 + (i / 41) * 0.92 + (r1 - 0.5) * 0.06);
    const lean = (r2 - 0.5) * w * 0.42;
    const tipY = h * (0.04 + (1 - r2) * 0.28);
    const bw = 4.5 + r1 * 2.8;
    ctx.fillStyle =
      r1 > 0.68
        ? 'rgb(68,92,42)'
        : r1 > 0.30
          ? 'rgb(46,70,30)'
          : 'rgb(26,46,20)';
    ctx.beginPath();
    ctx.moveTo(x0 - bw, h);
    ctx.quadraticCurveTo(x0 + lean * 0.35, h * 0.46, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.35 + bw * 0.8, h * 0.52, x0 + bw, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false, WOOD_PALETTE, null, MEADOW_GRASS_PALETTE);
}

function buildWildflowerTexture(): THREE.CanvasTexture {
  // Low-res 32x32 retro PS1 wildflower clump matching meadow reference colors
  const out = 32;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Muted natural meadow grass stems backing the blossoms
  ctx.fillStyle = 'rgb(24,42,18)';
  ctx.fillRect(Math.round(w * 0.08), Math.round(h * 0.78), Math.round(w * 0.84), Math.round(h * 0.22));
  for (let i = 0; i < 30; i++) {
    const r1 = hash1D(i * 19, 3109);
    const r2 = hash1D(i * 37, 3121);
    const x0 = w * (0.06 + (i / 29) * 0.88);
    const lean = (r2 - 0.5) * w * 0.32;
    const tipY = h * (0.26 + (1 - r2) * 0.34);
    ctx.fillStyle = r1 > 0.68 ? 'rgb(62,86,40)' : r1 > 0.30 ? 'rgb(42,66,28)' : 'rgb(26,46,20)';
    ctx.beginPath();
    ctx.moveTo(x0 - 4.5, h);
    ctx.quadraticCurveTo(x0 + lean * 0.4, h * 0.62, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.4 + 4.5, h * 0.64, x0 + 4.5, h);
    ctx.closePath();
    ctx.fill();
  }
  // Crisp chunky white daisies, golden buttercups, and coral-red/rose-pink retro blossoms
  const flowers = 10;
  for (let i = 0; i < flowers; i++) {
    const r1 = hash1D(i * 29, 3163);
    const r2 = hash1D(i * 43, 3181);
    const r3 = hash1D(i * 61, 3191);
    const x0 = w * (0.14 + r1 * 0.72);
    const fx = x0 + (r2 - 0.5) * 16;
    const fy = h * (0.16 + r3 * 0.44);
    ctx.strokeStyle = 'rgb(40,64,26)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.quadraticCurveTo((x0 + fx) * 0.5, (h + fy) * 0.5, fx, fy);
    ctx.stroke();
    const isRedPink = r1 > 0.72;
    const isYellow = !isRedPink && r1 > 0.54;
    const petalCol = isRedPink
      ? (r2 > 0.48 ? 'rgb(218,68,78)' : 'rgb(232,128,144)')
      : isYellow
        ? 'rgb(242,208,74)'
        : r2 > 0.8
          ? 'rgb(246,236,204)'
          : 'rgb(244,246,234)';
    const petalR = 4.2 + r3 * 2.2;
    const petals = isYellow || isRedPink ? 5 : 6;
    ctx.fillStyle = petalCol;
    for (let p = 0; p < petals; p++) {
      const a = (p / petals) * Math.PI * 2 + r2;
      ctx.beginPath();
      ctx.ellipse(fx + Math.cos(a) * petalR, fy + Math.sin(a) * petalR * 0.82, petalR * 0.74, petalR * 0.50, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = isRedPink ? 'rgb(168,42,48)' : isYellow ? 'rgb(198,136,28)' : 'rgb(228,184,52)';
    ctx.beginPath();
    ctx.arc(fx, fy, petalR * 0.52, 0, Math.PI * 2);
    ctx.fill();
  }
  const { canvas, ctx: outCtx } = makeCanvas(out, out);
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(out, out);
  const dst = img.data;
  for (let y = 0; y < out; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < out; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * out + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

/** Cool-toned wildflower cluster (muted lavender & soft dusty cornflower on olive-green stems). */
function buildWildflowerCoolTexture(): THREE.CanvasTexture {
  const out = 32;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.fillStyle = 'rgb(30,54,24)';
  ctx.fillRect(Math.round(w * 0.08), Math.round(h * 0.78), Math.round(w * 0.84), Math.round(h * 0.22));
  for (let i = 0; i < 28; i++) {
    const r1 = hash1D(i * 23, 3301);
    const r2 = hash1D(i * 41, 3313);
    const x0 = w * (0.06 + (i / 27) * 0.88);
    const lean = (r2 - 0.5) * w * 0.30;
    const tipY = h * (0.28 + (1 - r2) * 0.34);
    ctx.fillStyle = r1 > 0.68 ? 'rgb(76,112,46)' : r1 > 0.30 ? 'rgb(52,86,36)' : 'rgb(32,58,28)';
    ctx.beginPath();
    ctx.moveTo(x0 - 4.2, h);
    ctx.quadraticCurveTo(x0 + lean * 0.4, h * 0.64, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.4 + 4.2, h * 0.66, x0 + 4.2, h);
    ctx.closePath();
    ctx.fill();
  }
  for (let i = 0; i < 9; i++) {
    const r1 = hash1D(i * 31, 3347);
    const r2 = hash1D(i * 47, 3361);
    const r3 = hash1D(i * 67, 3371);
    const x0 = w * (0.14 + r1 * 0.72);
    const fx = x0 + (r2 - 0.5) * 15;
    const fy = h * (0.18 + r3 * 0.44);
    ctx.strokeStyle = 'rgb(50,82,34)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.quadraticCurveTo((x0 + fx) * 0.5, (h + fy) * 0.5, fx, fy);
    ctx.stroke();
    // Muted dusty lavender & soft cornflower-blue blossoms
    const isBlue = r1 > 0.52;
    const petalCol = isBlue ? 'rgb(142,162,204)' : 'rgb(184,162,200)';
    const petalR = 3.8 + r3 * 2.2;
    const petals = 5;
    ctx.fillStyle = petalCol;
    for (let p = 0; p < petals; p++) {
      const a = (p / petals) * Math.PI * 2 + r2;
      ctx.beginPath();
      ctx.ellipse(fx + Math.cos(a) * petalR, fy + Math.sin(a) * petalR * 0.85, petalR * 0.74, petalR * 0.50, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = isBlue ? 'rgb(190,180,132)' : 'rgb(198,176,120)';
    ctx.beginPath();
    ctx.arc(fx, fy, petalR * 0.48, 0, Math.PI * 2);
    ctx.fill();
  }
  const { canvas, ctx: outCtx } = makeCanvas(out, out);
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(out, out);
  const dst = img.data;
  for (let y = 0; y < out; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < out; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * out + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

/** Crisp 32x32 warm olive-sage meadow grass tuft (no harsh burnt-brown blobs). */
function buildDryTuftTexture(): THREE.CanvasTexture {
  const out = 32;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.fillStyle = 'rgb(44,64,30)';
  ctx.fillRect(Math.round(w * 0.12), Math.round(h * 0.82), Math.round(w * 0.76), Math.round(h * 0.18));
  for (let i = 0; i < 30; i++) {
    const r1 = hash1D(i * 17, 3511);
    const r2 = hash1D(i * 37, 3529);
    const x0 = w * (0.10 + (i / 29) * 0.80 + (r1 - 0.5) * 0.08);
    const lean = (r2 - 0.5) * w * 0.40;
    const tipY = h * (0.20 + Math.abs(r2 - 0.5) * 0.52);
    const bw = 4.5 + r1 * 2.5;
    ctx.fillStyle =
      r1 > 0.70
        ? 'rgb(96,120,52)'
        : r1 > 0.36
          ? 'rgb(72,94,40)'
          : 'rgb(48,68,32)';
    ctx.beginPath();
    ctx.moveTo(x0 - bw, h);
    ctx.quadraticCurveTo(x0 + lean * 0.35, h * 0.58, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.35 + bw * 0.8, h * 0.62, x0 + bw, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false, WOOD_PALETTE, null, MEADOW_GRASS_PALETTE);
}

/** Small muted mossy fieldstone card for meadows, forest edges, and rocky slopes. */
function buildStoneTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Base darker grey-brown rounded rock cluster
  const stones = [
    { cx: w * 0.50, cy: h * 0.72, rx: w * 0.34, ry: h * 0.25 },
    { cx: w * 0.28, cy: h * 0.82, rx: w * 0.16, ry: h * 0.13 },
  ];
  for (const s of stones) {
    ctx.fillStyle = 'rgb(76,74,68)';
    ctx.beginPath();
    ctx.ellipse(s.cx, s.cy, s.rx, s.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(108,104,96)';
    ctx.beginPath();
    ctx.ellipse(s.cx - s.rx * 0.12, s.cy - s.ry * 0.22, s.rx * 0.78, s.ry * 0.66, -0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(134,130,120)';
    ctx.beginPath();
    ctx.ellipse(s.cx - s.rx * 0.24, s.cy - s.ry * 0.42, s.rx * 0.46, s.ry * 0.34, -0.15, 0, Math.PI * 2);
    ctx.fill();
    // Subtle desaturated moss speckling on top
    ctx.fillStyle = 'rgb(78,94,54)';
    for (let m = 0; m < 8; m++) {
      const r1 = hash1D(m * 19, 3701);
      const r2 = hash1D(m * 29, 3719);
      ctx.beginPath();
      ctx.ellipse(s.cx + (r1 - 0.5) * s.rx * 0.9, s.cy - s.ry * (0.28 + r2 * 0.42), 10, 6, r1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const { canvas, ctx: outCtx } = makeCanvas(out, out);
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(out, out);
  const dst = img.data;
  for (let y = 0; y < out; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < out; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * out + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

function buildMushroomTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const caps = [
    { x: 0.28, y: 0.58, rx: 0.15, ry: 0.13, red: true },
    { x: 0.56, y: 0.42, rx: 0.20, ry: 0.17, red: true },
    { x: 0.76, y: 0.66, rx: 0.12, ry: 0.10, red: true },
    { x: 0.44, y: 0.74, rx: 0.12, ry: 0.10, red: false },
  ];
  for (const c of caps) {
    const cx = c.x * w;
    const cy = c.y * h;
    // Pale slightly tapered stem
    ctx.fillStyle = 'rgb(206,194,168)';
    ctx.fillRect(cx - w * 0.042, cy, w * 0.084, h - cy);
    // Shaded gill underside
    ctx.fillStyle = 'rgb(142,126,102)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 2, c.rx * w * 0.90, c.ry * h * 0.24, 0, 0, Math.PI);
    ctx.fill();
    // Rounded mushroom cap (balanced aspect so it doesn't look flattened)
    ctx.fillStyle = c.red ? 'rgb(156,48,34)' : 'rgb(122,88,52)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, c.rx * w, c.ry * h, 0, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    if (c.red) {
      ctx.fillStyle = 'rgb(226,216,196)';
      ctx.beginPath();
      ctx.arc(cx - c.rx * w * 0.35, cy - c.ry * h * 0.38, 6, 0, Math.PI * 2);
      ctx.arc(cx + c.rx * w * 0.28, cy - c.ry * h * 0.56, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const { canvas, ctx: outCtx } = makeCanvas(out, out);
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(out, out);
  const dst = img.data;
  for (let y = 0; y < out; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < out; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * out + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

function buildShoreReedTexture(): THREE.CanvasTexture {
  const outW = 64;
  const outH = 112;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 16; i++) {
    const r1 = hash1D(i * 17, 2909);
    const r2 = hash1D(i * 31, 2917);
    const x0 = w * (0.14 + r1 * 0.72);
    const tipX = x0 + (r2 - 0.5) * w * 0.28;
    const tipY = h * (0.04 + r2 * 0.28);
    ctx.strokeStyle = r2 > 0.55 ? 'rgb(96,108,48)' : 'rgb(66,82,36)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.quadraticCurveTo((x0 + tipX) * 0.5, h * 0.45, tipX, tipY);
    ctx.stroke();

    // Brown cattail heads on half of the taller stalks
    if (i % 2 === 0 && tipY < h * 0.22) {
      ctx.strokeStyle = 'rgb(88,52,28)';
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tipX, tipY + 18);
      ctx.lineTo(tipX - (tipX - x0) * 0.08, tipY + 64);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
  }
  return downscaleAlphaCut(hi, outW, outH);
}

function buildSedgeTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 28; i++) {
    const r1 = hash1D(i * 29, 3001);
    const r2 = hash1D(i * 47, 3011);
    const x0 = w * (0.28 + r1 * 0.44);
    const side = (i % 2 === 0 ? -1 : 1) * (0.2 + r2 * 0.34) * w;
    const tipY = h * (0.2 + r2 * 0.34);
    ctx.fillStyle = r2 > 0.7 ? 'rgb(112,118,54)' : r2 > 0.3 ? 'rgb(78,94,44)' : 'rgb(52,70,34)';
    ctx.beginPath();
    ctx.moveTo(x0 - 6, h);
    ctx.quadraticCurveTo(x0 + side * 0.45, h * 0.38, x0 + side, tipY + 24);
    ctx.quadraticCurveTo(x0 + side * 0.4 + 6, h * 0.48, x0 + 6, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

const BILLBOARD_SPECIES_ORDER: readonly ForestSpeciesCode[] = [
  SPECIES_CONIFER,
  SPECIES_BROADLEAF,
  SPECIES_BIRCH,
  SPECIES_DWARF_PINE,
  SPECIES_PINE,
  SPECIES_WILLOW,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_DEAD_TREE,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_BEECH,
  SPECIES_ASPEN,
  SPECIES_MAPLE,
  SPECIES_LARCH,
  SPECIES_ALDER,
  SPECIES_OLD_OAK,
  SPECIES_HOLM_OAK,
  SPECIES_CORK_OAK,
  SPECIES_ALEPPO_PINE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_CYPRESS,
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
];

/**
 * Renders small PS1-style billboard sprites directly from the 14 near tree textures
 * (+ snowy/bare-frosted near textures in rows 14..27), producing 3 distinct asymmetrical
 * variants per species so silhouettes & colors match near trees 1:1 in both summer and snow.
 */
function buildBillboardAtlasFromNearTextures(
  nearTextures: Record<number, THREE.CanvasTexture>,
  snowTextures: Record<number, THREE.CanvasTexture>,
): THREE.Texture {
  const atlasW = BILLBOARD_ATLAS_COLS * BILLBOARD_CELL_W;
  const atlasH = BILLBOARD_ATLAS_ROWS * BILLBOARD_CELL_H;
  const dst = new Uint8ClampedArray(atlasW * atlasH * 4);

  for (let pass = 0; pass < 2; pass++) {
    const texMap = pass === 0 ? nearTextures : snowTextures;
    const rowBase = pass === 0 ? 0 : BILLBOARD_SNOW_ROW_OFFSET;
    const isSnowPass = pass === 1;
    for (let sIdx = 0; sIdx < BILLBOARD_SPECIES_ORDER.length; sIdx++) {
      const row = rowBase + sIdx;
      const sp = BILLBOARD_SPECIES_ORDER[sIdx];
      const tex = texMap[sp];
      const srcCanvas = tex.image as HTMLCanvasElement;
      const sw = srcCanvas.width;
      const sh = srcCanvas.height;
      const srcData = srcCanvas.getContext('2d')!.getImageData(0, 0, sw, sh).data;
      const crownBaseFrac = speciesCrownBaseFrac(sp);
      // Extend crown gently downward in mid-range billboards so we never need thin 1-2 px trunk lines
      const crownBottomNorm = crownBaseFrac > 0.01 ? (sp === SPECIES_CONIFER ? 0.94 : 0.88) : 1.0;

      for (let col = 0; col < BILLBOARD_ATLAS_COLS; col++) {
        const cellX0 = col * BILLBOARD_CELL_W;
        const cellY0 = row * BILLBOARD_CELL_H;
        const mirror = col === 1;
        const xScale = col === 2 ? 0.92 : 1.0;
        const yShift = col === 1 ? 0.02 : col === 2 ? -0.018 : 0.0;

        // Enforce 2 px transparent margin inside each cell to guarantee zero atlas edge bleed
        for (let py = 2; py < BILLBOARD_CELL_H - 2; py++) {
          const ny = py / (BILLBOARD_CELL_H - 1);
          const dstRow = cellY0 + py;
          const crownV = (ny - yShift) / Math.max(0.1, crownBottomNorm);
          if (crownV < 0 || crownV > 1) continue;

          for (let px = 2; px < BILLBOARD_CELL_W - 2; px++) {
            const nx = (px / (BILLBOARD_CELL_W - 1) - 0.5) / xScale + 0.5;
            if (nx < 0 || nx > 1) continue;

            const useMirror = col === 2 ? ny > 0.48 : mirror;
            const uSample = useMirror ? 1 - nx : nx;
            const edgeJit = col === 0 ? 0 : Math.sin(ny * 19.0 + col * 2.1) * 0.022;
            const uClamped = Math.max(0, Math.min(1, uSample + edgeJit));

            const sxCenter = uClamped * (sw - 1);
            const syCenter = Math.max(0, Math.min(1, crownV)) * (sh - 1);
            const sx0 = Math.max(0, Math.floor(sxCenter));
            const sx1 = Math.min(sw - 1, sx0 + 1);
            const sy0 = Math.max(0, Math.floor(syCenter));
            const sy1 = Math.min(sh - 1, sy0 + 1);

            // Sample 3x3 neighborhood around center to keep silhouettes cohesive without 1 px twigs/dots
            let rSum = 0;
            let gSum = 0;
            let bSum = 0;
            let hits = 0;
            for (let oy = 0; oy < 2; oy++) {
              const yy = oy === 0 ? sy0 : sy1;
              for (let ox = 0; ox < 2; ox++) {
                const xx = ox === 0 ? sx0 : sx1;
                const idx = (yy * sw + xx) * 4;
                if (srcData[idx + 3] >= 128) {
                  rSum += srcData[idx];
                  gSum += srcData[idx + 1];
                  bSum += srcData[idx + 2];
                  hits++;
                }
              }
            }

            // Always require >= 2 hits (avoid single-pixel stray tips/twigs aliasing into noise)
            if (hits >= 2) {
              const di = (dstRow * atlasW + (cellX0 + px)) * 4;
              const skirtDark = crownV > 0.80 ? 0.88 : 1.0;
              let r = (rSum / hits) * skirtDark;
              let g = (gSum / hits) * skirtDark;
              let b = (bSum / hits) * skirtDark;
              if (isSnowPass) {
                // Soften extreme dark-vs-white contrast on snowy mid-range impostors
                r = 0.78 * r + 0.22 * 108;
                g = 0.78 * g + 0.22 * 120;
                b = 0.78 * b + 0.22 * 132;
              }
              dst[di] = Math.round(Math.max(0, Math.min(255, r)));
              dst[di + 1] = Math.round(Math.max(0, Math.min(255, g)));
              dst[di + 2] = Math.round(Math.max(0, Math.min(255, b)));
              dst[di + 3] = 255;
            }
          }
        }

        // Remove isolated 1-pixel specks inside each cell so distant impostors never flicker as dots
        for (let py = 2; py < BILLBOARD_CELL_H - 2; py++) {
          for (let px = 2; px < BILLBOARD_CELL_W - 2; px++) {
            const x = cellX0 + px;
            const y = cellY0 + py;
            const di = (y * atlasW + x) * 4;
            if (dst[di + 3] === 0) continue;
            let nb = 0;
            if (dst[((y - 1) * atlasW + x) * 4 + 3] > 0) nb++;
            if (dst[((y + 1) * atlasW + x) * 4 + 3] > 0) nb++;
            if (dst[(y * atlasW + (x - 1)) * 4 + 3] > 0) nb++;
            if (dst[(y * atlasW + (x + 1)) * 4 + 3] > 0) nb++;
            if (nb === 0) {
              dst[di] = 0;
              dst[di + 1] = 0;
              dst[di + 2] = 0;
              dst[di + 3] = 0;
            }
          }
        }
      }
    }
  }

  return makeMipmappedTextureFromRgba(dst, atlasW, atlasH, {
    alphaTest: 0.45,
    cellWidth: BILLBOARD_CELL_W,
    cellHeight: BILLBOARD_CELL_H,
    maxLevels: 5,
    dilatePasses: 3,
    mipContrastSoften: 0.24,
    repeat: false,
    isColor: true,
  });
}

function downsampleAlphaCutout(hi: HTMLCanvasElement, outW: number, outH: number): THREE.CanvasTexture {
  const { canvas, ctx: outCtx } = makeCanvas(outW, outH);
  const w = hi.width;
  const h = hi.height;
  const src = hi.getContext('2d')!.getImageData(0, 0, w, h).data;
  const img = outCtx.createImageData(outW, outH);
  const dst = img.data;
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(h - 1, y * 4);
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(w - 1, x * 4);
      const si = (sy * w + sx) * 4;
      const di = (y * outW + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  removeDetachedAlphaIslands(dst, outW, outH, true);
  outCtx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

/** Low spreading Carpathian juniper cushion shrub with dark olive/blue-green sprays. */
function buildJuniperTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Gnarled woody base stems hugging ground
  ctx.strokeStyle = 'rgb(62,52,40)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const r = hash1D(i * 19, 3511);
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.96);
    ctx.lineTo(w * (0.14 + r * 0.72), h * (0.58 + hash1D(i * 31, 3517) * 0.24));
    ctx.stroke();
  }
  const palette = ['rgb(32,48,34)', 'rgb(40,60,42)', 'rgb(52,68,48)', 'rgb(46,66,54)', 'rgb(62,76,56)'];
  for (let i = 0; i < 72; i++) {
    const rx = hash1D(i * 23, 3527);
    const ry = hash1D(i * 37, 3529);
    const spread = 1 - Math.abs(rx - 0.5) * 1.45;
    const x = w * (0.08 + rx * 0.84);
    const y = h * (0.94 - ry * (0.34 + Math.max(0, spread) * 0.26));
    const col = palette[Math.floor(hash1D(i * 53, 3533) * palette.length) % palette.length];
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(x, y, 16 + rx * 10, 7 + ry * 5, (rx - 0.5) * 0.65, 0, Math.PI * 2);
    ctx.fill();
  }
  // Sparse tiny muted slate-blue juniper berries
  ctx.fillStyle = 'rgb(56,66,82)';
  for (let i = 0; i < 10; i++) {
    const x = w * (0.20 + hash1D(i * 61, 3541) * 0.60);
    const y = h * (0.60 + hash1D(i * 71, 3547) * 0.26);
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Low woody alpine heather shrub with muted dusty-mauve blossom spikes. */
function buildHeatherTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 42; i++) {
    const rx = hash1D(i * 17, 3607);
    const rh = hash1D(i * 29, 3613);
    const x0 = w * (0.14 + rx * 0.72);
    const x1 = x0 + (rx - 0.5) * 54 + (rh - 0.5) * 28;
    const y1 = h * (0.34 + rh * 0.34);
    ctx.strokeStyle = i % 3 === 0 ? 'rgb(54,58,34)' : 'rgb(64,52,38)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(x0, h * 0.98);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, h * 0.72, x1, y1);
    ctx.stroke();

    // Small muted foliage clusters along stem
    ctx.fillStyle = i % 2 === 0 ? 'rgb(44,58,32)' : 'rgb(58,64,34)';
    for (let k = 0; k < 3; k++) {
      const t = 0.35 + k * 0.22;
      const lx = x0 + (x1 - x0) * t;
      const ly = h * 0.96 + (y1 - h * 0.96) * t;
      ctx.beginPath();
      ctx.ellipse(lx, ly, 10, 6, (rx - 0.5) * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // Muted dusty heather-mauve blossoms near tips (no neon magenta)
    if (hash1D(i * 43, 3623) > 0.28) {
      const br = hash1D(i * 59, 3631);
      ctx.fillStyle = br > 0.65 ? 'rgb(118,86,102)' : br > 0.3 ? 'rgb(98,74,88)' : 'rgb(84,66,76)';
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(x1 + (k - 1) * 5, y1 + (k % 2) * 7, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Compact Carpathian bilberry/blueberry shrub with muted green & russet leaves. */
function buildBlueberryTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 36; i++) {
    const rx = hash1D(i * 19, 3701);
    const ry = hash1D(i * 31, 3709);
    const x0 = w * (0.18 + rx * 0.64);
    const x1 = x0 + (rx - 0.5) * 62;
    const y1 = h * (0.42 + ry * 0.32);
    ctx.strokeStyle = 'rgb(52,58,34)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x0, h * 0.98);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  const leaves = ['rgb(44,68,34)', 'rgb(56,78,36)', 'rgb(70,84,38)', 'rgb(96,68,38)', 'rgb(82,58,36)'];
  for (let i = 0; i < 64; i++) {
    const rx = hash1D(i * 23, 3719);
    const ry = hash1D(i * 41, 3727);
    const x = w * (0.12 + rx * 0.76);
    const y = h * (0.42 + ry * 0.50);
    const roll = hash1D(i * 53, 3733);
    // ~20% russet-bronze alpine bilberry accent leaves
    const idx = roll > 0.80 ? 3 + (i % 2) : i % 3;
    ctx.fillStyle = leaves[idx];
    ctx.beginPath();
    ctx.ellipse(x, y, 12 + rx * 6, 8 + ry * 4, (rx - 0.5) * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
  // Tiny dark indigo berries tucked inside foliage
  ctx.fillStyle = 'rgb(44,48,74)';
  for (let i = 0; i < 9; i++) {
    const x = w * (0.24 + hash1D(i * 67, 3739) * 0.52);
    const y = h * (0.56 + hash1D(i * 73, 3761) * 0.28);
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Low olive-green alpine cushion moss tuft hugging ground and ridges. */
function buildAlpineMossTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const palette = ['rgb(52,66,34)', 'rgb(66,78,36)', 'rgb(78,86,40)', 'rgb(42,56,28)', 'rgb(92,90,46)'];
  for (let i = 0; i < 56; i++) {
    const rx = hash1D(i * 17, 3803);
    const ry = hash1D(i * 29, 3821);
    const arch = 1 - Math.abs(rx - 0.5) * 1.65;
    const x = w * (0.08 + rx * 0.84);
    const y = h * (0.98 - ry * (0.16 + Math.max(0, arch) * 0.26));
    ctx.fillStyle = palette[Math.floor(hash1D(i * 47, 3823) * palette.length) % palette.length];
    ctx.beginPath();
    ctx.ellipse(x, y, 18 + rx * 10, 10 + ry * 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Angular weathered alpine boulder flecked with pale yellow-green & grey crustose lichen. */
function buildLichenBoulderTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Base angular boulder silhouette
  ctx.fillStyle = 'rgb(88,88,82)';
  ctx.beginPath();
  ctx.moveTo(w * 0.08, h * 0.98);
  ctx.lineTo(w * 0.14, h * 0.58);
  ctx.lineTo(w * 0.36, h * 0.34);
  ctx.lineTo(w * 0.68, h * 0.38);
  ctx.lineTo(w * 0.88, h * 0.62);
  ctx.lineTo(w * 0.92, h * 0.98);
  ctx.closePath();
  ctx.fill();
  // Shaded lower/side facets for chunky PS1 form
  ctx.fillStyle = 'rgb(64,66,64)';
  ctx.beginPath();
  ctx.moveTo(w * 0.58, h * 0.37);
  ctx.lineTo(w * 0.88, h * 0.62);
  ctx.lineTo(w * 0.92, h * 0.98);
  ctx.lineTo(w * 0.48, h * 0.98);
  ctx.lineTo(w * 0.44, h * 0.64);
  ctx.closePath();
  ctx.fill();
  // Lit upper-left facet
  ctx.fillStyle = 'rgb(112,110,98)';
  ctx.beginPath();
  ctx.moveTo(w * 0.18, h * 0.60);
  ctx.lineTo(w * 0.36, h * 0.34);
  ctx.lineTo(w * 0.62, h * 0.38);
  ctx.lineTo(w * 0.46, h * 0.58);
  ctx.closePath();
  ctx.fill();
  // Muted yellow-green & grey-green lichen patches
  const lichen = ['rgb(108,116,74)', 'rgb(122,126,84)', 'rgb(92,102,72)'];
  for (let i = 0; i < 22; i++) {
    const x = w * (0.20 + hash1D(i * 31, 3907) * 0.58);
    const y = h * (0.40 + hash1D(i * 43, 3911) * 0.46);
    ctx.fillStyle = lichen[i % lichen.length];
    ctx.beginPath();
    ctx.ellipse(x, y, 10 + (i % 4) * 4, 6 + (i % 3) * 3, hash1D(i * 59, 3917) * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Pick crisp cool off-white snow cap color strictly below pure white (<= 212). */
function pickSnowColor(roll: number): string {
  if (roll > 0.72) return 'rgb(200,206,212)';
  if (roll > 0.36) return 'rgb(174,186,200)';
  return 'rgb(148,164,184)';
}

/** Snow-laden Carpathian spruce (dark evergreen undersides with crisp off-white snow caps). */
function buildConiferSnowTexture(): THREE.CanvasTexture {
  const outW = 128;
  const outH = 256;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const tiers = 14;

  // Grounded dark bark stem anchoring snowy spruce tiers directly to base (no 3D trunk cylinder)
  ctx.fillStyle = 'rgb(54,44,36)';
  ctx.beginPath();
  ctx.moveTo(cx - 22, h);
  ctx.lineTo(cx - 5, h * 0.12);
  ctx.lineTo(cx + 5, h * 0.12);
  ctx.lineTo(cx + 22, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.52, h, 11, 22, 4381, {
    baseRgb: [58, 42, 30],
    ridgeTint: [14, 8, -2],
    ridgeFreq: 4.6,
    verticalScale: 2.0,
    contrast: 1.24,
    baseMoss: 0.0,
    palette: WOOD_PALETTE,
  });

  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.08 + frac * 0.8);
    const halfSpan = w * (0.07 + Math.pow(frac, 0.82) * 0.41);

    // Dark evergreen underside shadow (kept tight inside branch tips so zero flat corners peek out)
    ctx.fillStyle = t < 3 ? 'rgb(30,48,38)' : 'rgb(22,34,26)';
    ctx.beginPath();
    ctx.moveTo(cx, yBase - 46 - frac * 18);
    ctx.lineTo(cx - halfSpan * 0.46, yBase + 22);
    ctx.lineTo(cx + halfSpan * 0.46, yBase + 22);
    ctx.closePath();
    ctx.fill();

    const branches = 18 + Math.floor(frac * 24);
    for (let b = 0; b < branches; b++) {
      const bf = b / Math.max(1, branches - 1);
      const side = bf * 2 - 1;
      const r1 = hash1D(t * 97 + b * 13, 4401);
      const r2 = hash1D(t * 53 + b * 31, 4409);
      const bx = cx + side * halfSpan * (0.14 + r1 * 0.88);
      const by = yBase + Math.abs(side) * (10 + r2 * 24);
      const darkGreen = r2 > 0.45 ? 'rgb(36,56,42)' : 'rgb(24,38,30)';
      ctx.fillStyle = darkGreen;
      ctx.beginPath();
      ctx.moveTo(cx + side * halfSpan * 0.04, yBase - 28 - r2 * 14);
      ctx.lineTo(bx + (r1 - 0.5) * 26, by + 26);
      ctx.lineTo(bx - side * 24, by + 4 + r1 * 12);
      ctx.closePath();
      ctx.fill();

      // Thick cool off-white snow cushion resting atop each drooping bough
      if (r1 > 0.14 || frac < 0.45) {
        ctx.fillStyle = pickSnowColor(hash1D(t * 29 + b * 17, 4423) + (1 - frac) * 0.15);
        ctx.beginPath();
        ctx.ellipse(
          (cx + side * halfSpan * 0.08 + bx) * 0.5,
          yBase - 12 + Math.abs(side) * (8 + r2 * 12),
          Math.max(18, Math.abs(bx - cx) * 0.34 + 14),
          14 + r2 * 12,
          side * 0.28,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }
  }
  return downsampleAlphaCutout(hi, outW, outH);
}

/** Bare frosted deciduous branching crown (zero summer leaves!). */
function buildBareFrostedCrown(seed: number, birchStyle: boolean, autumnRemnants = false): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';

  const barkMain = birchStyle ? 'rgb(168,166,162)' : 'rgb(74,66,58)';
  const barkTwig = birchStyle ? 'rgb(122,120,118)' : 'rgb(62,56,50)';

  // Central grounded bark trunk extending cleanly to base + root flare
  const botHalf = birchStyle ? 19 : 23;
  ctx.fillStyle = barkMain;
  ctx.beginPath();
  ctx.moveTo(cx - botHalf, h);
  ctx.lineTo(cx - 8, h * 0.28);
  ctx.lineTo(cx + 8, h * 0.28);
  ctx.lineTo(cx + botHalf, h);
  ctx.closePath();
  ctx.fill();
  if (birchStyle) {
    paintOrganicBarkTrunk(ctx, cx, h * 0.28, h, 8, botHalf, seed + 17, {
      baseRgb: [164, 158, 144],
      ridgeTint: [18, 16, 12],
      ridgeFreq: 3.2,
      verticalScale: 1.9,
      contrast: 0.92,
      baseMoss: 0.0,
      palette: BIRCH_BARK_PALETTE,
    });
    for (let m = 0; m < 14; m++) {
      const my = h * (0.36 + hash1D(m * 29, seed + 503) * 0.56);
      const t = (my - h * 0.28) / (h * 0.72);
      const hw = 8 + (botHalf - 8) * Math.max(0, Math.min(1, t));
      ctx.fillStyle = m % 3 === 0 ? 'rgb(42,38,34)' : 'rgb(68,62,56)';
      ctx.fillRect(Math.round(cx - hw * 0.55), Math.round(my), Math.round(hw * 1.1), 5);
    }
  } else {
    paintOrganicBarkTrunk(ctx, cx, h * 0.28, h, 8, botHalf, seed + 17, {
      baseRgb: [72, 54, 38],
      ridgeTint: [14, 8, -2],
      ridgeFreq: 4.6,
      verticalScale: 2.0,
      contrast: 1.24,
      baseMoss: 0.0,
      palette: WOOD_PALETTE,
    });
  }
  ctx.strokeStyle = barkMain;
  ctx.lineWidth = birchStyle ? 16 : 22;
  ctx.beginPath();
  ctx.moveTo(cx, h);
  ctx.lineTo(cx + (birchStyle ? 8 : -6), h * 0.48);
  ctx.lineTo(cx + (birchStyle ? -10 : 8), h * 0.22);
  ctx.stroke();

  const limbs = birchStyle ? 14 : 18;
  for (let i = 0; i < limbs; i++) {
    const r1 = hash1D(i * 23, seed);
    const r2 = hash1D(i * 41, seed + 7);
    const r3 = hash1D(i * 61, seed + 13);
    const side = i % 2 === 0 ? -1 : 1;
    const y0 = h * (0.30 + r1 * 0.56);
    const x0 = cx + side * 4;
    const spread = birchStyle ? 0.24 : 0.34;
    const x1 = cx + side * w * (0.10 + r2 * spread);
    const y1 = y0 - h * (0.12 + r3 * 0.24);
    const mx = (x0 + x1) * 0.5 + (r3 - 0.5) * 32;
    const my = (y0 + y1) * 0.5 - 12;

    ctx.strokeStyle = i % 3 === 0 ? barkMain : barkTwig;
    ctx.lineWidth = 7 + (1 - r1) * 8;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();

    // Frost/snow line resting on upper surface of limb
    ctx.strokeStyle = pickSnowColor(r2);
    ctx.lineWidth = 5 + r3 * 4;
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 6);
    ctx.quadraticCurveTo(mx, my - 6, x1, y1 - 5);
    ctx.stroke();

    // Fine frosted sub-twigs
    for (let k = 0; k < 3; k++) {
      const tk = 0.4 + k * 0.24;
      const sx = x0 + (x1 - x0) * tk;
      const sy = y0 + (y1 - y0) * tk;
      const tx = sx + side * (22 + hash1D(i * 97 + k * 19, seed + 29) * 44);
      const ty = sy - (16 + hash1D(i * 71 + k * 31, seed + 37) * 42);
      ctx.strokeStyle = barkTwig;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      ctx.strokeStyle = pickSnowColor(0.3 + tk * 0.5);
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 3);
      ctx.lineTo(tx, ty - 3);
      ctx.stroke();

      if (autumnRemnants && k === 2 && r1 > 0.65) {
        ctx.fillStyle = 'rgb(112,72,34)';
        ctx.beginPath();
        ctx.ellipse(tx, ty + 4, 8, 5, r2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Bare frosted weeping willow with arched skeleton boughs and delicate hanging twigs. */
function buildWillowBareTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const trunkTopY = h * 0.44;
  ctx.fillStyle = 'rgb(70,60,50)';
  ctx.beginPath();
  ctx.moveTo(cx - 34, h);
  ctx.quadraticCurveTo(cx - 24, h * 0.86, cx - 20, h * 0.72);
  ctx.quadraticCurveTo(cx - 16, h * 0.56, cx - 13, trunkTopY);
  ctx.lineTo(cx + 15, trunkTopY);
  ctx.quadraticCurveTo(cx + 18, h * 0.56, cx + 22, h * 0.72);
  ctx.quadraticCurveTo(cx + 26, h * 0.86, cx + 36, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, trunkTopY, h, 14, 28, 4601, {
    baseRgb: [72, 60, 48],
    ridgeTint: [14, 10, 0],
    ridgeFreq: 5.2,
    verticalScale: 2.1,
    contrast: 1.28,
    centerOffsetAt: (t) => Math.sin(t * Math.PI) * 9 - 3,
    baseMoss: 0.0,
    palette: WILLOW_BARK_PALETTE,
  });

  const boughs = [
    { x0: cx - 8, y0: h * 0.49, cx: cx - 72, cy: h * 0.34, x1: cx - 152, y1: h * 0.36, lw: 15 },
    { x0: cx - 4, y0: h * 0.45, cx: cx - 56, cy: h * 0.24, x1: cx - 122, y1: h * 0.22, lw: 12 },
    { x0: cx + 2, y0: h * 0.44, cx: cx - 8, cy: h * 0.20, x1: cx - 20, y1: h * 0.14, lw: 10 },
    { x0: cx + 6, y0: h * 0.46, cx: cx + 64, cy: h * 0.24, x1: cx + 126, y1: h * 0.23, lw: 12 },
    { x0: cx + 10, y0: h * 0.50, cx: cx + 80, cy: h * 0.35, x1: cx + 158, y1: h * 0.38, lw: 15 },
  ];
  for (let i = 0; i < boughs.length; i++) {
    const b = boughs[i];
    ctx.strokeStyle = 'rgb(72,66,60)';
    ctx.lineWidth = b.lw;
    ctx.beginPath();
    ctx.moveTo(b.x0, b.y0);
    ctx.quadraticCurveTo(b.cx, b.cy, b.x1, b.y1);
    ctx.stroke();

    // Soft rime/snow perched on the upper face of each arching limb
    ctx.strokeStyle = pickSnowColor(hash1D(i * 29, 4613));
    ctx.lineWidth = Math.max(4, b.lw * 0.48);
    ctx.beginPath();
    ctx.moveTo(b.x0, b.y0 - b.lw * 0.35);
    ctx.quadraticCurveTo(b.cx, b.cy - b.lw * 0.38, b.x1, b.y1 - b.lw * 0.28);
    ctx.stroke();

    // Connected delicate bare drooping twigs arching off each bough
    for (let k = 0; k < 6; k++) {
      const u = 0.28 + (k / 5) * 0.70;
      const r1 = hash1D(i * 41 + k * 19, 4637);
      const r2 = hash1D(i * 53 + k * 23, 4649);
      const ax = (1 - u) * (1 - u) * b.x0 + 2 * (1 - u) * u * b.cx + u * u * b.x1;
      const ay = (1 - u) * (1 - u) * b.y0 + 2 * (1 - u) * u * b.cy + u * u * b.y1;
      const dir = b.x1 >= cx ? 1 : -1;
      const len = h * (0.14 + u * 0.16 + r1 * 0.10);
      const ex = ax + dir * (10 + r2 * 22);
      const ey = Math.min(h * 0.76, ay + len);
      ctx.strokeStyle = k % 3 === 0 ? pickSnowColor(r2) : (r1 > 0.5 ? 'rgb(96,90,82)' : 'rgb(70,66,60)');
      ctx.lineWidth = k % 3 === 0 ? 3.2 : 3.8;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(ax + dir * 12, (ay + ey) * 0.5, ex, ey);
      ctx.stroke();
    }
  }

  return downsampleAlphaCutout(hi, out, out);
}

/** Half-buried snow-banked dwarf mountain pine (krummholz). */
function buildDwarfPineSnowTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const minX = w * 0.08;
  const maxX = w * 0.92;

  ctx.lineCap = 'round';
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const x0 = w * (0.40 + (t - 0.5) * 0.24);
    const x1 = w * (0.18 + t * 0.64);
    const y1 = h * (0.62 + hash1D(i * 37, 4903) * 0.20);
    ctx.strokeStyle = 'rgb(64,54,44)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(x0, h * 0.98);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, h * 0.84, x1, y1);
    ctx.stroke();
  }

  // Dark evergreen needle tufts peeking out from beneath thick cool off-white snowdrifts
  for (let p = 0; p < 18; p++) {
    const r1 = hash1D(p * 23, 4901);
    const r2 = hash1D(p * 41, 4907);
    const arch = Math.sin(r1 * Math.PI);
    const cx = Math.max(minX + w * 0.09, Math.min(maxX - w * 0.09, w * (0.16 + r1 * 0.68)));
    const cy = h * (0.90 - r2 * (0.14 + arch * 0.34));
    const rx = w * (0.09 + hash1D(p * 59, 4913) * 0.06);
    const ry = h * (0.05 + hash1D(p * 71, 4919) * 0.04);

    ctx.fillStyle = 'rgb(28,44,32)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + ry * 0.30, rx * 0.94, ry * 0.85, 0, 0, Math.PI * 2);
    ctx.fill();

    // Heavy cool off-white snow pillow capping upper cushion
    ctx.fillStyle = pickSnowColor(r2);
    ctx.beginPath();
    ctx.ellipse(cx, cy - ry * 0.22, rx * 0.96, ry * 0.82, (r1 - 0.5) * 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Snow bank piling up around bottom base (half-buried appearance)
  ctx.fillStyle = 'rgb(184,194,204)';
  ctx.beginPath();
  ctx.ellipse(w * 0.5, h * 0.96, w * 0.42, h * 0.14, 0, Math.PI, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  return downsampleAlphaCutout(hi, out, out);
}

/** Snow-laden tall pine with reddish bark and snow-capped upper spreading pads. */
function buildPineSnowTexture(): THREE.CanvasTexture {
  const outW = 112;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.fillStyle = 'rgb(80,58,40)';
  ctx.beginPath();
  ctx.moveTo(cx - 18, h);
  ctx.lineTo(cx - 8, h * 0.24);
  ctx.lineTo(cx + 8, h * 0.24);
  ctx.lineTo(cx + 18, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.24, h, 8, 18, 4477, {
    baseRgb: [86, 56, 36],
    ridgeTint: [18, 9, -4],
    ridgeFreq: 4.0,
    verticalScale: 1.7,
    contrast: 1.25,
    baseMoss: 0.0,
    palette: PINE_BARK_PALETTE,
  });

  const pads = [
    { x: 0.5, y: 0.14, rx: 0.24, ry: 0.065 },
    { x: 0.34, y: 0.26, rx: 0.22, ry: 0.06 },
    { x: 0.66, y: 0.28, rx: 0.23, ry: 0.06 },
    { x: 0.48, y: 0.36, rx: 0.34, ry: 0.075 },
    { x: 0.28, y: 0.46, rx: 0.2, ry: 0.055 },
    { x: 0.72, y: 0.44, rx: 0.2, ry: 0.055 },
  ];
  for (let p = 0; p < pads.length; p++) {
    const pad = pads[p];
    const px = pad.x * w;
    const py = pad.y * h;
    ctx.strokeStyle = 'rgb(64,46,32)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(cx, py + 24);
    ctx.lineTo(px, py + 4);
    ctx.stroke();

    for (let i = 0; i < 30; i++) {
      const a = hash1D(p * 89 + i * 17, 4503) * Math.PI * 2;
      const r = Math.sqrt(hash1D(p * 53 + i * 29, 4521));
      const lx = px + Math.cos(a) * r * w * pad.rx;
      const ly = py + Math.sin(a) * r * h * pad.ry;
      ctx.fillStyle = ly > py ? 'rgb(30,46,34)' : pickSnowColor(hash1D(p * 37 + i * 43, 4539));
      ctx.beginPath();
      ctx.ellipse(lx, ly, 24, 12, a * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downsampleAlphaCutout(hi, outW, outH);
}

/** Frosted dead snag with snow ridges along upper limbs. */
function buildDeadTreeSnowTexture(): THREE.CanvasTexture {
  const outW = 96;
  const outH = 192;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgb(86,82,78)';
  ctx.lineWidth = 24;
  ctx.beginPath();
  ctx.moveTo(cx - 4, h);
  ctx.lineTo(cx + 8, h * 0.62);
  ctx.lineTo(cx - 10, h * 0.34);
  ctx.lineTo(cx + 4, h * 0.08);
  ctx.stroke();
  paintOrganicBarkTrunk(ctx, cx, h * 0.14, h, 8, 13, 4909, {
    baseRgb: [84, 78, 68],
    ridgeTint: [14, 12, 8],
    ridgeFreq: 4.2,
    verticalScale: 1.8,
    contrast: 1.22,
    centerOffsetAt: (t) => (t < 0.34 ? -10 + (t / 0.34) * 14 : t < 0.62 ? 8 - ((t - 0.34) / 0.28) * 18 : -4 + ((t - 0.62) / 0.38) * 12) * 0.55,
    palette: DEAD_WOOD_PALETTE,
  });

  const limbs = [
    [cx + 4, h * 0.72, cx + 92, h * 0.58, 12],
    [cx + 2, h * 0.56, cx - 88, h * 0.42, 11],
    [cx - 6, h * 0.44, cx + 82, h * 0.28, 10],
    [cx - 8, h * 0.30, cx - 72, h * 0.16, 8],
    [cx + 2, h * 0.22, cx + 54, h * 0.10, 7],
    [cx + 46, h * 0.64, cx + 104, h * 0.48, 6],
    [cx - 46, h * 0.49, cx - 96, h * 0.32, 6],
  ];
  for (let i = 0; i < limbs.length; i++) {
    const [x0, y0, x1, y1, lw] = limbs[i];
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(96,92,86)' : 'rgb(70,68,64)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo((x0 + x1) * 0.5 + (i % 2 === 0 ? -12 : 12), (y0 + y1) * 0.5 + 8);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.strokeStyle = pickSnowColor(i / limbs.length);
    ctx.lineWidth = Math.max(4, lw * 0.65);
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 6);
    ctx.lineTo((x0 + x1) * 0.5 + (i % 2 === 0 ? -12 : 12), (y0 + y1) * 0.5 + 1);
    ctx.lineTo(x1, y1 - 6);
    ctx.stroke();
  }
  return downsampleAlphaCutout(hi, outW, outH);
}

/** Snowy woody bush with cool off-white snow pillows. */
function buildSnowBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 42; i++) {
    const r1 = hash1D(i * 17, 5101);
    const r2 = hash1D(i * 31, 5109);
    const x = w * (0.14 + r1 * 0.72);
    const y = h * (0.42 + r2 * 0.50);
    ctx.fillStyle = r2 > 0.55 ? 'rgb(52,58,42)' : 'rgb(66,58,48)';
    ctx.beginPath();
    ctx.ellipse(x, y, 16 + r1 * 10, 10 + r2 * 8, r1 * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 36; i++) {
    const r1 = hash1D(i * 29, 5121);
    const r2 = hash1D(i * 47, 5147);
    const x = w * (0.16 + r1 * 0.68);
    const y = h * (0.36 + r2 * 0.42);
    ctx.fillStyle = pickSnowColor(hash1D(i * 61, 5153));
    ctx.beginPath();
    ctx.ellipse(x, y, 18 + r1 * 12, 10 + r2 * 7, (r1 - 0.5) * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Frosted dry golden-brown winter grass tuft. */
function buildFrostedGrassTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 28; i++) {
    const r1 = hash1D(i * 19, 5209);
    const r2 = hash1D(i * 37, 5227);
    const x0 = w * (0.14 + r1 * 0.72);
    const lean = (r2 - 0.5) * w * 0.48;
    const tipY = h * (0.20 + Math.abs(r2 - 0.5) * 0.62);
    ctx.fillStyle = r1 > 0.65 ? 'rgb(138,130,96)' : r1 > 0.3 ? 'rgb(108,100,72)' : 'rgb(84,82,66)';
    ctx.beginPath();
    ctx.moveTo(x0 - 8, h);
    ctx.quadraticCurveTo(x0 + lean * 0.35, h * 0.58, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.35 + 7, h * 0.62, x0 + 8, h);
    ctx.closePath();
    ctx.fill();
    // Thin rime-frost tip
    if (r2 > 0.42) {
      ctx.fillStyle = pickSnowColor(r1);
      ctx.beginPath();
      ctx.ellipse(x0 + lean, tipY + 4, 6, 9, lean * 0.008, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Tall frozen winter grass stalks with frost-rimmed seed heads. */
function buildFrozenSeedHeadTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 14; i++) {
    const r1 = hash1D(i * 23, 5303);
    const r2 = hash1D(i * 41, 5323);
    const x0 = w * (0.16 + r1 * 0.68);
    const tx = x0 + (r2 - 0.5) * 34;
    const ty = h * (0.12 + r2 * 0.34);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(112,102,78)' : 'rgb(92,86,70)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.quadraticCurveTo((x0 + tx) * 0.5, h * 0.54, tx, ty);
    ctx.stroke();

    // Plump frosted seed plume at stalk tip
    ctx.fillStyle = i % 3 === 0 ? 'rgb(168,158,136)' : pickSnowColor(r1);
    ctx.beginPath();
    ctx.ellipse(tx, ty + 8, 9, 16, (r2 - 0.5) * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Hardy pale off-white alpine snow-flowers (edelweiss-like muted white-silver tufts). */
function buildHardyWhiteFlowerTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 14; i++) {
    const r1 = hash1D(i * 19, 5407);
    const r2 = hash1D(i * 37, 5413);
    const x0 = w * (0.18 + r1 * 0.64);
    const lean = (r2 - 0.5) * 32;
    ctx.strokeStyle = 'rgb(88,100,82)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.lineTo(x0 + lean, h * (0.48 + r2 * 0.24));
    ctx.stroke();
  }
  // Sparse woolly off-white star blossoms
  for (let i = 0; i < 6; i++) {
    const fx = w * (0.22 + hash1D(i * 29, 5431) * 0.56);
    const fy = h * (0.36 + hash1D(i * 43, 5441) * 0.28);
    ctx.strokeStyle = 'rgb(82,92,78)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(fx, h);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.fillStyle = 'rgb(198,202,206)';
    for (let p = 0; p < 7; p++) {
      const a = (p / 7) * Math.PI * 2;
      ctx.beginPath();
      ctx.ellipse(fx + Math.cos(a) * 10, fy + Math.sin(a) * 8, 9, 4.5, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgb(168,158,104)';
    ctx.beginPath();
    ctx.arc(fx, fy, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Snow-capped weathered alpine boulder/stone. */
function buildSnowStoneTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.fillStyle = 'rgb(78,80,82)';
  ctx.beginPath();
  ctx.moveTo(w * 0.08, h * 0.98);
  ctx.lineTo(w * 0.14, h * 0.58);
  ctx.lineTo(w * 0.36, h * 0.34);
  ctx.lineTo(w * 0.68, h * 0.38);
  ctx.lineTo(w * 0.88, h * 0.62);
  ctx.lineTo(w * 0.92, h * 0.98);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgb(56,60,64)';
  ctx.beginPath();
  ctx.moveTo(w * 0.58, h * 0.37);
  ctx.lineTo(w * 0.88, h * 0.62);
  ctx.lineTo(w * 0.92, h * 0.98);
  ctx.lineTo(w * 0.48, h * 0.98);
  ctx.lineTo(w * 0.44, h * 0.64);
  ctx.closePath();
  ctx.fill();

  // Thick cool off-white snow cap crowning the stone
  ctx.fillStyle = 'rgb(194,200,208)';
  ctx.beginPath();
  ctx.moveTo(w * 0.16, h * 0.60);
  ctx.lineTo(w * 0.34, h * 0.32);
  ctx.lineTo(w * 0.68, h * 0.35);
  ctx.lineTo(w * 0.84, h * 0.56);
  ctx.quadraticCurveTo(w * 0.66, h * 0.50, w * 0.52, h * 0.58);
  ctx.quadraticCurveTo(w * 0.34, h * 0.48, w * 0.16, h * 0.60);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgb(154,170,190)';
  ctx.beginPath();
  ctx.ellipse(w * 0.66, h * 0.48, w * 0.14, h * 0.06, 0.25, 0, Math.PI * 2);
  ctx.fill();
  return downsampleAlphaCutout(hi, out, out);
}

/** Half-buried snow-dusted Carpathian juniper cushion shrub. */
function buildSnowJuniperTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 52; i++) {
    const rx = hash1D(i * 23, 5527);
    const ry = hash1D(i * 37, 5529);
    const spread = 1 - Math.abs(rx - 0.5) * 1.45;
    const x = w * (0.08 + rx * 0.84);
    const y = h * (0.94 - ry * (0.34 + Math.max(0, spread) * 0.24));
    ctx.fillStyle = ry > 0.46 ? pickSnowColor(rx) : 'rgb(34,50,38)';
    ctx.beginPath();
    ctx.ellipse(x, y, 16 + rx * 10, 7 + ry * 5, (rx - 0.5) * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgb(184,194,204)';
  ctx.beginPath();
  ctx.ellipse(w * 0.5, h * 0.96, w * 0.42, h * 0.14, 0, Math.PI, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  return downsampleAlphaCutout(hi, out, out);
}

/** Cluster of stout forest bolete (porcini) mushrooms with thick stems & rounded chestnut caps. */
function buildMushroomBrownTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const caps = [
    { x: 0.25, y: 0.62, rx: 0.14, ry: 0.12, sw: 0.075, tone: 0 },
    { x: 0.51, y: 0.42, rx: 0.22, ry: 0.19, sw: 0.105, tone: 1 },
    { x: 0.77, y: 0.60, rx: 0.14, ry: 0.13, sw: 0.08, tone: 2 },
    { x: 0.38, y: 0.76, rx: 0.11, ry: 0.09, sw: 0.06, tone: 1 },
    { x: 0.66, y: 0.75, rx: 0.12, ry: 0.10, sw: 0.065, tone: 0 },
  ];
  for (const c of caps) {
    const cx = c.x * w;
    const cy = c.y * h;
    ctx.fillStyle = c.tone === 1 ? 'rgb(196,178,144)' : 'rgb(174,154,120)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + (h - cy) * 0.56, c.sw * w * 0.78, (h - cy) * 0.58, 0, 0, Math.PI * 2);
    ctx.fill();
    // Dark spongy gills underside
    ctx.fillStyle = 'rgb(96,74,44)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 3, c.rx * w * 0.92, c.ry * h * 0.28, 0, 0, Math.PI);
    ctx.fill();
    // Rounded convex chestnut cap
    ctx.fillStyle = c.tone === 0 ? 'rgb(112,72,40)' : c.tone === 1 ? 'rgb(138,90,48)' : 'rgb(98,62,34)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, c.rx * w, c.ry * h, 0, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    // Warm sunlit cap highlight rim
    ctx.fillStyle = 'rgb(168,120,68)';
    ctx.beginPath();
    ctx.ellipse(cx - c.rx * w * 0.22, cy - c.ry * h * 0.44, c.rx * w * 0.36, c.ry * h * 0.22, -0.2, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Single classic spotted red toadstool (fly agaric) with rounded dome cap & pale stem. */
function buildMushroomSingleTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.44;
  // Ground-anchored tapered cream stem
  ctx.fillStyle = 'rgb(198,186,160)';
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.095, h);
  ctx.quadraticCurveTo(cx - w * 0.075, h * 0.68, cx - w * 0.06, cy + h * 0.02);
  ctx.lineTo(cx + w * 0.06, cy + h * 0.02);
  ctx.quadraticCurveTo(cx + w * 0.08, h * 0.68, cx + w * 0.095, h);
  ctx.closePath();
  ctx.fill();
  // Soft shadow on right half of stem + subtle veil ring
  ctx.fillStyle = 'rgb(168,154,128)';
  ctx.fillRect(cx + w * 0.015, cy + h * 0.02, w * 0.05, h - cy);
  ctx.fillStyle = 'rgb(218,208,186)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + h * 0.16, w * 0.105, h * 0.036, 0, 0, Math.PI * 2);
  ctx.fill();
  // Shaded gill underside
  ctx.fillStyle = 'rgb(138,122,96)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 4, w * 0.28, h * 0.065, 0, 0, Math.PI);
  ctx.fill();
  // Chunky domed red cap
  ctx.fillStyle = 'rgb(162,48,34)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, w * 0.30, h * 0.27, 0, Math.PI, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgb(192,66,44)';
  ctx.beginPath();
  ctx.ellipse(cx - w * 0.06, cy - h * 0.08, w * 0.17, h * 0.13, -0.25, Math.PI, Math.PI * 2);
  ctx.fill();
  // Cream spots
  ctx.fillStyle = 'rgb(230,220,198)';
  const spots = [
    [-0.14, -0.09, 9],
    [-0.02, -0.17, 10],
    [0.12, -0.11, 8.5],
    [0.19, -0.04, 6.5],
    [-0.08, -0.03, 6],
  ];
  for (const [sx, sy, sr] of spots) {
    ctx.beginPath();
    ctx.arc(cx + sx * w, cy + sy * h, sr, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Single stout chestnut forest bolete (porcini) with plump bulbous stem & domed cap. */
function buildMushroomBrownSingleTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.48;
  // Plump bulbous pale stem anchored at bottom
  ctx.fillStyle = 'rgb(196,178,144)';
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.13, h);
  ctx.quadraticCurveTo(cx - w * 0.18, h * 0.78, cx - w * 0.10, cy + h * 0.02);
  ctx.lineTo(cx + w * 0.10, cy + h * 0.02);
  ctx.quadraticCurveTo(cx + w * 0.18, h * 0.78, cx + w * 0.13, h);
  ctx.closePath();
  ctx.fill();
  // Shaded side of stem
  ctx.fillStyle = 'rgb(162,144,112)';
  ctx.beginPath();
  ctx.moveTo(cx + w * 0.02, cy + h * 0.02);
  ctx.lineTo(cx + w * 0.10, cy + h * 0.02);
  ctx.quadraticCurveTo(cx + w * 0.18, h * 0.78, cx + w * 0.13, h);
  ctx.lineTo(cx + w * 0.02, h);
  ctx.closePath();
  ctx.fill();
  // Spongy warm olive-brown pore underside
  ctx.fillStyle = 'rgb(104,80,46)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 4, w * 0.28, h * 0.075, 0, 0, Math.PI);
  ctx.fill();
  // Rounded chestnut cap dome
  ctx.fillStyle = 'rgb(122,78,42)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, w * 0.31, h * 0.26, 0, Math.PI, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
  // Warm sunlit highlight
  ctx.fillStyle = 'rgb(164,114,62)';
  ctx.beginPath();
  ctx.ellipse(cx - w * 0.07, cy - h * 0.11, w * 0.15, h * 0.095, -0.22, 0, Math.PI * 2);
  ctx.fill();
  return downsampleAlphaCutout(hi, out, out);
}

/** Cluster of golden-amber chanterelle funnel mushrooms. */
function buildMushroomChanterelleTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const stems = [
    { x: 0.25, y: 0.60, topW: 0.21, lean: -0.11 },
    { x: 0.47, y: 0.40, topW: 0.27, lean: -0.03 },
    { x: 0.69, y: 0.54, topW: 0.23, lean: 0.10 },
    { x: 0.80, y: 0.70, topW: 0.17, lean: 0.13 },
    { x: 0.35, y: 0.72, topW: 0.16, lean: -0.08 },
  ];
  for (const s of stems) {
    const bx = s.x * w;
    const tx = bx + s.lean * w;
    const ty = s.y * h;
    const tw = s.topW * w;
    ctx.fillStyle = 'rgb(198,136,40)';
    ctx.beginPath();
    ctx.moveTo(bx - tw * 0.16, h);
    ctx.lineTo(tx - tw * 0.52, ty);
    ctx.quadraticCurveTo(tx, ty + tw * 0.18, tx + tw * 0.52, ty);
    ctx.lineTo(bx + tw * 0.16, h);
    ctx.closePath();
    ctx.fill();
    // Lighter funnel rim
    ctx.fillStyle = 'rgb(226,174,64)';
    ctx.beginPath();
    ctx.ellipse(tx, ty, tw * 0.52, tw * 0.20, s.lean * 0.8, 0, Math.PI * 2);
    ctx.fill();
    // Shaded inner dip
    ctx.fillStyle = 'rgb(156,98,26)';
    ctx.beginPath();
    ctx.ellipse(tx, ty + 2, tw * 0.28, tw * 0.10, s.lean * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Single golden-amber funnel chanterelle mushroom. */
function buildMushroomChanterelleSingleTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const ty = h * 0.38;
  // Slightly curved tapered golden stem flaring into wavy funnel
  ctx.fillStyle = 'rgb(196,134,38)';
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.08, h);
  ctx.quadraticCurveTo(cx - w * 0.10, h * 0.66, cx - w * 0.28, ty);
  ctx.quadraticCurveTo(cx, ty + h * 0.08, cx + w * 0.28, ty - h * 0.02);
  ctx.quadraticCurveTo(cx + w * 0.10, h * 0.66, cx + w * 0.07, h);
  ctx.closePath();
  ctx.fill();
  // Shaded gill ridges along right side
  ctx.fillStyle = 'rgb(162,102,28)';
  ctx.beginPath();
  ctx.moveTo(cx + w * 0.01, h);
  ctx.lineTo(cx + w * 0.07, h);
  ctx.quadraticCurveTo(cx + w * 0.10, h * 0.66, cx + w * 0.28, ty - h * 0.02);
  ctx.lineTo(cx + w * 0.06, ty + h * 0.06);
  ctx.closePath();
  ctx.fill();
  // Wavy golden cup top
  ctx.fillStyle = 'rgb(228,176,66)';
  ctx.beginPath();
  ctx.ellipse(cx, ty - 2, w * 0.28, h * 0.10, -0.06, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgb(154,96,24)';
  ctx.beginPath();
  ctx.ellipse(cx, ty, w * 0.14, h * 0.05, -0.06, 0, Math.PI * 2);
  ctx.fill();
  return downsampleAlphaCutout(hi, out, out);
}

/** Layered tan/rust shelf (bracket) fungi growing tightly against damp rotting wood. */
function buildMushroomShelfTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Dark mossy stub stem
  ctx.fillStyle = 'rgb(64,52,38)';
  ctx.fillRect(w * 0.36, h * 0.26, w * 0.26, h * 0.74);
  ctx.fillStyle = 'rgb(74,94,46)';
  ctx.fillRect(w * 0.38, h * 0.30, w * 0.10, h * 0.58);

  const shelves = [
    { x: 0.45, y: 0.36, rx: 0.21, ry: 0.10, side: -1 },
    { x: 0.52, y: 0.49, rx: 0.25, ry: 0.11, side: 1 },
    { x: 0.44, y: 0.62, rx: 0.22, ry: 0.10, side: -1 },
    { x: 0.53, y: 0.75, rx: 0.19, ry: 0.09, side: 1 },
    { x: 0.48, y: 0.86, rx: 0.16, ry: 0.08, side: -1 },
  ];
  for (const sh of shelves) {
    const cx = (sh.x + sh.side * 0.11) * w;
    const cy = sh.y * h;
    ctx.fillStyle = 'rgb(112,66,34)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 4, sh.rx * w * 1.06, sh.ry * h * 1.08, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(186,132,68)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, sh.rx * w * 0.96, sh.ry * h * 0.90, 0, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgb(232,208,154)';
    ctx.beginPath();
    ctx.ellipse(cx, cy - 2, sh.rx * w * 1.0, sh.ry * h * 0.36, 0, Math.PI, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Tall slender cream/ivory parasol & woodland bell-cap mushrooms (distinct vertical silhouette). */
function buildMushroomPaleTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const stems = [
    { x: 0.30, y: 0.50, rx: 0.13, ry: 0.15, tilt: -0.06 },
    { x: 0.56, y: 0.24, rx: 0.22, ry: 0.14, tilt: 0.03 },
    { x: 0.77, y: 0.56, rx: 0.11, ry: 0.12, tilt: 0.08 },
  ];
  for (const s of stems) {
    const cx = s.x * w;
    const cy = s.y * h;
    // Tall slender ringed stem anchored to base
    ctx.fillStyle = 'rgb(198,192,174)';
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.036, h);
    ctx.lineTo(cx - w * 0.022 + s.tilt * w * 0.4, cy + 4);
    ctx.lineTo(cx + w * 0.022 + s.tilt * w * 0.4, cy + 4);
    ctx.lineTo(cx + w * 0.038, h);
    ctx.closePath();
    ctx.fill();
    // Delicate ring skirt on upper stem
    ctx.fillStyle = 'rgb(220,214,196)';
    ctx.beginPath();
    ctx.ellipse(cx + s.tilt * w * 0.25, cy + h * 0.14, w * 0.065, h * 0.026, 0, 0, Math.PI * 2);
    ctx.fill();
    // Dark umber gills underneath pale cap
    ctx.fillStyle = 'rgb(112,96,76)';
    ctx.beginPath();
    ctx.ellipse(cx + s.tilt * w * 0.4, cy + 4, s.rx * w * 0.94, s.ry * h * 0.24, 0, 0, Math.PI);
    ctx.fill();
    // Pale cream/ivory bell or parasol cap
    ctx.fillStyle = 'rgb(222,216,198)';
    ctx.beginPath();
    ctx.ellipse(cx + s.tilt * w * 0.4, cy, s.rx * w, s.ry * h, 0, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    // Muted tan crown center umbo
    ctx.fillStyle = 'rgb(168,144,112)';
    ctx.beginPath();
    ctx.ellipse(cx + s.tilt * w * 0.4, cy - s.ry * h * 0.68, s.rx * w * 0.34, s.ry * h * 0.30, 0, 0, Math.PI * 2);
    ctx.fill();
    // Tiny toasted scale flecks
    ctx.fillStyle = 'rgb(154,132,102)';
    ctx.fillRect(cx - s.rx * w * 0.45, cy - s.ry * h * 0.28, 7, 5);
    ctx.fillRect(cx + s.rx * w * 0.26, cy - s.ry * h * 0.34, 7, 5);
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Wide flat-cap tawny-grey woodland mushrooms (broad low saucer profile). */
function buildMushroomFlatTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const caps = [
    { x: 0.48, y: 0.56, rx: 0.36, ry: 0.095, stemW: 0.075 },
    { x: 0.24, y: 0.72, rx: 0.20, ry: 0.070, stemW: 0.052 },
    { x: 0.76, y: 0.70, rx: 0.19, ry: 0.068, stemW: 0.050 },
  ];
  for (const c of caps) {
    const cx = c.x * w;
    const cy = c.y * h;
    ctx.fillStyle = 'rgb(158,148,132)';
    ctx.fillRect(cx - c.stemW * w * 0.5, cy, c.stemW * w, h - cy);
    // Shaded gill striations
    ctx.fillStyle = 'rgb(96,86,74)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 5, c.rx * w * 0.94, c.ry * h * 0.42, 0, 0, Math.PI);
    ctx.fill();
    // Broad flat saucer cap (muted tawny-grey-olive)
    ctx.fillStyle = 'rgb(128,116,96)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, c.rx * w, c.ry * h, 0, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    // Subtle darker concentric ring + pale raised umbo
    ctx.fillStyle = 'rgb(102,90,72)';
    ctx.beginPath();
    ctx.ellipse(cx, cy - c.ry * h * 0.32, c.rx * w * 0.72, c.ry * h * 0.44, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(164,150,126)';
    ctx.beginPath();
    ctx.ellipse(cx, cy - c.ry * h * 0.62, c.rx * w * 0.28, c.ry * h * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Tight woodland tuft of honey/inkcap mushrooms (many thin curved stems & small domed amber caps). */
function buildMushroomHoneyTexture(): THREE.CanvasTexture {
  const out = 48;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const tuft = [
    { bx: 0.46, tx: 0.16, ty: 0.56, rx: 0.11, ry: 0.09, tone: 0 },
    { bx: 0.48, tx: 0.30, ty: 0.38, rx: 0.13, ry: 0.11, tone: 1 },
    { bx: 0.50, tx: 0.48, ty: 0.28, rx: 0.14, ry: 0.12, tone: 2 },
    { bx: 0.52, tx: 0.66, ty: 0.36, rx: 0.13, ry: 0.11, tone: 1 },
    { bx: 0.54, tx: 0.82, ty: 0.54, rx: 0.11, ry: 0.09, tone: 0 },
    { bx: 0.49, tx: 0.38, ty: 0.60, rx: 0.10, ry: 0.09, tone: 2 },
    { bx: 0.51, tx: 0.60, ty: 0.64, rx: 0.10, ry: 0.08, tone: 0 },
  ];
  for (const m of tuft) {
    const bx = m.bx * w;
    const tx = m.tx * w;
    const ty = m.ty * h;
    ctx.strokeStyle = m.tone === 2 ? 'rgb(196,174,132)' : 'rgb(172,150,112)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.quadraticCurveTo((bx + tx) * 0.5, (h + ty) * 0.56, tx, ty + 4);
    ctx.stroke();

    ctx.fillStyle = 'rgb(96,68,38)';
    ctx.beginPath();
    ctx.ellipse(tx, ty + 3, m.rx * w * 0.86, m.ry * h * 0.28, 0, 0, Math.PI);
    ctx.fill();

    ctx.fillStyle = m.tone === 2 ? 'rgb(194,138,54)' : m.tone === 1 ? 'rgb(168,112,44)' : 'rgb(138,88,36)';
    ctx.beginPath();
    ctx.ellipse(tx, ty, m.rx * w, m.ry * h, 0, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgb(220,174,88)';
    ctx.beginPath();
    ctx.ellipse(tx - m.rx * w * 0.18, ty - m.ry * h * 0.42, m.rx * w * 0.34, m.ry * h * 0.26, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Irregular low woodland moss cushion patch (rich deep forest, olive, and fresh green tips). */
function buildWoodlandMossTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const palette = [
    'rgb(32,58,20)',
    'rgb(44,78,24)',
    'rgb(58,98,30)',
    'rgb(74,114,34)',
    'rgb(92,126,42)',
    'rgb(50,70,26)',
  ];
  for (let i = 0; i < 84; i++) {
    const a = hash1D(i * 19, 6421) * Math.PI * 2;
    const rad = Math.pow(hash1D(i * 37, 6449), 0.65) * w * 0.36;
    const px = cx + Math.cos(a) * rad * (0.9 + hash1D(i * 53, 6469) * 0.25);
    const py = cy + Math.sin(a) * rad * (0.85 + hash1D(i * 71, 6481) * 0.25);
    const rx = 14 + hash1D(i * 11, 6491) * 18;
    const ry = 10 + hash1D(i * 17, 6521) * 14;
    ctx.fillStyle = palette[Math.floor(hash1D(i * 29, 6529) * palette.length) % palette.length];
    ctx.beginPath();
    ctx.ellipse(px, py, rx, ry, a * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  // Sparse sunlit velvet moss tips
  for (let i = 0; i < 42; i++) {
    const a = hash1D(i * 41, 6547) * Math.PI * 2;
    const rad = Math.pow(hash1D(i * 61, 6553), 0.7) * w * 0.28;
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    ctx.fillStyle = i % 2 === 0 ? 'rgb(112,140,48)' : 'rgb(88,124,38)';
    ctx.fillRect(px - 3, py - 3, 6, 6);
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Flat ground-lying cluster of fallen deciduous leaves (russet, ochre, chestnut, muted red, brown). */
function buildLeafLitterTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const leafColors = [
    'rgb(142,92,38)',  // warm russet
    'rgb(156,116,44)', // muted ochre gold
    'rgb(122,64,34)',  // chestnut / muted rust-red
    'rgb(96,68,36)',   // weathered brown
    'rgb(78,56,30)',   // dark damp leaf
    'rgb(108,88,38)',  // faded olive-amber
  ];
  // Irregular humus-flecked leaf bed center (keeps organic transparent edges!)
  for (let i = 0; i < 24; i++) {
    const a = hash1D(i * 23, 6607) * Math.PI * 2;
    const r = Math.pow(hash1D(i * 43, 6619), 0.7) * w * 0.26;
    ctx.fillStyle = i % 2 === 0 ? 'rgb(52,38,22)' : 'rgb(66,46,26)';
    ctx.beginPath();
    ctx.ellipse(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 22, 16, a, 0, Math.PI * 2);
    ctx.fill();
  }
  // Distinct overlapping leaf silhouettes (no flat solid carpet!)
  for (let i = 0; i < 48; i++) {
    const a = hash1D(i * 19, 6637) * Math.PI * 2;
    const r = Math.pow(hash1D(i * 31, 6653), 0.62) * w * 0.40;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    const rot = hash1D(i * 59, 6661) * Math.PI * 2;
    const lLen = 14 + hash1D(i * 73, 6673) * 14;
    const lWid = 7 + hash1D(i * 89, 6679) * 8;
    const col = leafColors[Math.floor(hash1D(i * 13, 6689) * leafColors.length) % leafColors.length];
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rot);
    ctx.fillStyle = 'rgb(34,24,14)';
    ctx.beginPath();
    ctx.ellipse(2, 2, lLen, lWid, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(-lLen, 0);
    ctx.quadraticCurveTo(0, -lWid * 1.15, lLen, 0);
    ctx.quadraticCurveTo(0, lWid * 1.15, -lLen, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgb(64,44,24)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-lLen * 0.7, 0);
    ctx.lineTo(lLen * 0.65, 0);
    ctx.stroke();
    ctx.restore();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Flat ground-lying conifer needle bed with chunky pine cones, dry twigs, and bark chips. */
function buildConiferLitterTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  // Irregular needle-duff base clumps
  for (let i = 0; i < 20; i++) {
    const a = hash1D(i * 17, 6701) * Math.PI * 2;
    const r = Math.pow(hash1D(i * 29, 6709), 0.72) * w * 0.28;
    ctx.fillStyle = i % 2 === 0 ? 'rgb(58,40,24)' : 'rgb(74,52,28)';
    ctx.beginPath();
    ctx.ellipse(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 22, 14, a, 0, Math.PI * 2);
    ctx.fill();
  }
  // Criss-crossing pine needles
  ctx.lineCap = 'round';
  for (let i = 0; i < 95; i++) {
    const a = hash1D(i * 37, 6719) * Math.PI * 2;
    const r = Math.pow(hash1D(i * 53, 6733), 0.62) * w * 0.40;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    const ang = hash1D(i * 71, 6737) * Math.PI;
    const len = 14 + hash1D(i * 83, 6761) * 18;
    ctx.strokeStyle = i % 3 === 0 ? 'rgb(122,82,42)' : i % 3 === 1 ? 'rgb(92,64,34)' : 'rgb(64,62,32)';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(px - Math.cos(ang) * len * 0.5, py - Math.sin(ang) * len * 0.5);
    ctx.lineTo(px + Math.cos(ang) * len * 0.5, py + Math.sin(ang) * len * 0.5);
    ctx.stroke();
  }
  // Small dry twigs
  for (let i = 0; i < 6; i++) {
    const a = hash1D(i * 41, 6763) * Math.PI * 2;
    const r = hash1D(i * 59, 6779) * w * 0.28;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    const ang = hash1D(i * 97, 6781) * Math.PI;
    ctx.strokeStyle = 'rgb(88,68,46)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(px - Math.cos(ang) * 28, py - Math.sin(ang) * 28);
    ctx.lineTo(px + Math.cos(ang) * 28, py + Math.sin(ang) * 28);
    ctx.stroke();
  }
  // 2 chunky pixelated pine cones resting on the needles
  const cones = [
    { x: 0.36, y: 0.44, rot: -0.5, s: 1.0 },
    { x: 0.64, y: 0.58, rot: 0.7, s: 0.85 },
  ];
  for (const cn of cones) {
    ctx.save();
    ctx.translate(cn.x * w, cn.y * h);
    ctx.rotate(cn.rot);
    ctx.fillStyle = 'rgb(36,24,14)';
    ctx.beginPath();
    ctx.ellipse(2, 3, 18 * cn.s, 11 * cn.s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(98,64,36)';
    ctx.beginPath();
    ctx.ellipse(0, 0, 17 * cn.s, 10 * cn.s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(136,94,52)';
    for (let k = -2; k <= 2; k++) {
      ctx.fillRect(k * 6 * cn.s - 2, -4 * cn.s, 4 * cn.s, 7 * cn.s);
    }
    ctx.restore();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Low woodland clover / wood-sorrel patch with sparse tiny cream blossoms. */
function buildWoodlandCloverTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Short overlapping stems + three-lobed rounded leaves
  for (let i = 0; i < 22; i++) {
    const r1 = hash1D(i * 19, 6803);
    const r2 = hash1D(i * 37, 6823);
    const bx = w * (0.14 + r1 * 0.72);
    const tx = bx + (r2 - 0.5) * w * 0.14;
    const ty = h * (0.48 + r2 * 0.42);
    ctx.strokeStyle = 'rgb(42,68,26)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    const col = i % 3 === 0 ? 'rgb(62,102,38)' : i % 3 === 1 ? 'rgb(78,120,44)' : 'rgb(48,86,32)';
    ctx.fillStyle = col;
    for (let l = 0; l < 3; l++) {
      const la = (l / 3) * Math.PI * 2 + r1 * 1.4;
      ctx.beginPath();
      ctx.ellipse(tx + Math.cos(la) * 9, ty + Math.sin(la) * 7, 10, 8, la, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Sparse delicate pale wood-sorrel blossoms
  for (let i = 0; i < 4; i++) {
    const fx = w * (0.22 + hash1D(i * 53, 6827) * 0.56);
    const fy = h * (0.44 + hash1D(i * 71, 6833) * 0.24);
    ctx.strokeStyle = 'rgb(52,82,32)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(fx, h);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.fillStyle = 'rgb(218,216,196)';
    ctx.beginPath();
    ctx.arc(fx, fy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(198,176,92)';
    ctx.fillRect(fx - 2, fy - 2, 4, 4);
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Scattered bark fragments, snapped wood chips, small mossy pebbles, and twigs. */
function buildBarkDebrisTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Bark slabs & wood chips
  for (let i = 0; i < 14; i++) {
    const rx = hash1D(i * 17, 6907);
    const ry = hash1D(i * 31, 6911);
    const px = w * (0.18 + rx * 0.64);
    const py = h * (0.18 + ry * 0.64);
    const rot = hash1D(i * 47, 6917) * Math.PI * 2;
    const lw = 14 + hash1D(i * 61, 6947) * 20;
    const lh = 6 + hash1D(i * 73, 6949) * 8;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rot);
    ctx.fillStyle = 'rgb(34,26,18)';
    ctx.fillRect(-lw * 0.5 + 2, -lh * 0.5 + 2, lw, lh);
    ctx.fillStyle = i % 3 === 0 ? 'rgb(88,64,40)' : i % 3 === 1 ? 'rgb(68,50,34)' : 'rgb(108,82,52)';
    ctx.fillRect(-lw * 0.5, -lh * 0.5, lw, lh);
    if (i % 4 === 0) {
      ctx.fillStyle = 'rgb(68,96,38)';
      ctx.fillRect(-lw * 0.35, -lh * 0.4, lw * 0.45, lh * 0.55);
    }
    ctx.restore();
  }
  // Small woodland pebbles
  for (let i = 0; i < 10; i++) {
    const px = w * (0.20 + hash1D(i * 23, 6959) * 0.60);
    const py = h * (0.20 + hash1D(i * 37, 6961) * 0.60);
    const r = 6 + hash1D(i * 59, 6967) * 8;
    ctx.fillStyle = i % 2 === 0 ? 'rgb(96,94,84)' : 'rgb(74,72,66)';
    ctx.beginPath();
    ctx.ellipse(px, py, r * 1.15, r * 0.85, 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Forked dry & moss-flecked fallen dead branches / twigs on the forest floor. */
function buildDeadBranchTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  const branches = [
    { x1: 0.08, y1: 0.92, x2: 0.88, y2: 0.46, lw: 14, col: 'rgb(76,60,44)' },
    { x1: 0.34, y1: 0.77, x2: 0.18, y2: 0.42, lw: 8, col: 'rgb(92,74,54)' },
    { x1: 0.52, y1: 0.66, x2: 0.48, y2: 0.28, lw: 7, col: 'rgb(84,68,50)' },
    { x1: 0.64, y1: 0.60, x2: 0.86, y2: 0.30, lw: 6, col: 'rgb(98,80,58)' },
    { x1: 0.26, y1: 0.84, x2: 0.92, y2: 0.80, lw: 11, col: 'rgb(64,50,36)' },
    { x1: 0.56, y1: 0.82, x2: 0.76, y2: 0.66, lw: 5, col: 'rgb(104,88,64)' },
  ];
  for (const b of branches) {
    ctx.strokeStyle = b.col;
    ctx.lineWidth = b.lw;
    ctx.beginPath();
    ctx.moveTo(b.x1 * w, b.y1 * h);
    ctx.lineTo(b.x2 * w, b.y2 * h);
    ctx.stroke();
  }
  // Small moss flecks along the main lower fork
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const mx = w * (0.16 + t * 0.68);
    const my = h * (0.86 - t * 0.36 + (hash1D(i * 19, 6101) - 0.5) * 0.04);
    ctx.fillStyle = i % 2 === 0 ? 'rgb(68,94,40)' : 'rgb(86,108,48)';
    ctx.beginPath();
    ctx.ellipse(mx, my, 8, 5, (hash1D(i * 7, 6113) - 0.5), 0, Math.PI * 2);
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Darker, wider arching woodland shade fern (shield/lady fern silhouette). */
function buildFernShadeTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 11; i++) {
    const r1 = hash1D(i * 31, 6217);
    const r2 = hash1D(i * 47, 6229);
    const frac = i / 10;
    const baseX = w * (0.44 + (r1 - 0.5) * 0.14);
    const tipX = w * (0.04 + frac * 0.92);
    const tipY = h * (0.10 + Math.abs(frac - 0.5) * 0.42 + r2 * 0.12);
    const col = r2 > 0.7 ? 'rgb(56,88,34)' : r2 > 0.32 ? 'rgb(38,68,28)' : 'rgb(28,50,24)';
    ctx.strokeStyle = col;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(baseX, h);
    ctx.quadraticCurveTo((baseX + tipX) * 0.5, h * 0.42, tipX, tipY);
    ctx.stroke();
    // Paired pinnae leaflets along arching stem
    ctx.fillStyle = col;
    for (let p = 2; p <= 8; p++) {
      const s = p / 9;
      const omt = 1 - s;
      const px = omt * omt * baseX + 2 * omt * s * ((baseX + tipX) * 0.5) + s * s * tipX;
      const py = omt * omt * h + 2 * omt * s * (h * 0.42) + s * s * tipY;
      const pw = (1 - s * 0.55) * 18;
      ctx.beginPath();
      ctx.ellipse(px - pw * 0.5, py, pw * 0.65, 5, -0.35, 0, Math.PI * 2);
      ctx.ellipse(px + pw * 0.5, py, pw * 0.65, 5, 0.35, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downsampleAlphaCutout(hi, out, out);
}

/** Broader drooping woodland & meadow grass blades (low-res 32x32 crisp PS1 texture). */
function buildBroadGrassTexture(): THREE.CanvasTexture {
  const out = 32;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.fillStyle = 'rgb(24,42,18)';
  ctx.fillRect(Math.round(w * 0.08), Math.round(h * 0.78), Math.round(w * 0.84), Math.round(h * 0.22));
  for (let i = 0; i < 24; i++) {
    const r1 = hash1D(i * 19, 6311);
    const r2 = hash1D(i * 37, 6323);
    const bx = w * (0.08 + (i / 23) * 0.84 + (r1 - 0.5) * 0.07);
    const lean = (i / 23 - 0.5) * 1.35 + (r2 - 0.5) * 0.40;
    const tipX = Math.max(4, Math.min(w - 4, bx + lean * w * 0.28));
    const tipY = h * (0.14 + r2 * 0.34);
    const midX = (bx + tipX) * 0.5;
    const midY = h * (0.48 + r1 * 0.14);
    const bw = 7 + r1 * 3.5;
    ctx.fillStyle =
      r2 > 0.68
        ? 'rgb(64,88,40)'
        : r2 > 0.32
          ? 'rgb(42,66,28)'
          : 'rgb(26,46,20)';
    ctx.beginPath();
    ctx.moveTo(bx - bw * 0.5, h);
    ctx.quadraticCurveTo(midX - bw * 0.22, midY, tipX, tipY);
    ctx.quadraticCurveTo(midX + bw * 0.38, midY + 2, bx + bw * 0.5, h);
    ctx.closePath();
    ctx.fill();
  }
  return downsampleAlphaCutout(hi, out, out);
}

/**
 * Hand-pixelled low-res spruce/fir sprite helper for Mountain Conifer Forest.
 * Painted at 4x, nearest-downscaled, strict 0/255 alpha, pointed top, layered ragged boughs, dark inner shading.
 */
function buildMtnSpruceLikeTexture(opts: {
  outW: number;
  outH: number;
  tiers: number;
  widthExp: number;
  maxHalfSpanFrac: number;
  droopMul: number;
  bareBottomFrac: number;
  seed: number;
  palette: readonly [string, string, string, string, string];
  snowy: boolean;
}): THREE.CanvasTexture {
  const { outW, outH, tiers, widthExp, maxHalfSpanFrac, droopMul, bareBottomFrac, seed, palette, snowy } = opts;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Central dark bark trunk running from base up into spire tip so every branch stays anchored
  const trunkTopY = h * 0.08;
  const trunkBotHalf = Math.max(12, Math.round(w * 0.042));
  ctx.fillStyle = snowy ? 'rgb(52,44,38)' : 'rgb(58,40,26)';
  ctx.beginPath();
  ctx.moveTo(cx - trunkBotHalf, h * 0.995);
  ctx.lineTo(cx - 4, trunkTopY);
  ctx.lineTo(cx + 4, trunkTopY);
  ctx.lineTo(cx + trunkBotHalf, h * 0.995);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * Math.max(0.45, 0.98 - bareBottomFrac - 0.12), h * 0.995, 9, trunkBotHalf, seed + 17, {
    baseRgb: [64, 42, 26],
    ridgeTint: [14, 7, -4],
    ridgeFreq: 4.8,
    verticalScale: 2.2,
    contrast: 1.25,
    baseMoss: snowy ? 0.0 : 0.10,
    palette: WOOD_PALETTE,
  });
  const barkSnap = snowy ? null : snapshotBarkLayer(hi);

  // Sharp pointed leader tip spike at the very crown apex
  ctx.fillStyle = snowy ? 'rgb(168,180,192)' : palette[3];
  ctx.beginPath();
  ctx.moveTo(cx, h * 0.015);
  ctx.lineTo(cx - 10, h * 0.12);
  ctx.lineTo(cx + 10, h * 0.12);
  ctx.closePath();
  ctx.fill();

  const crownBotFrac = 0.96 - bareBottomFrac;
  const crownSpan = Math.max(0.35, crownBotFrac - 0.055);
  for (let t = 0; t < tiers; t++) {
    const frac = t / Math.max(1, tiers - 1);
    const yBase = h * (0.055 + frac * crownSpan);
    const raggedTier = 0.84 + hash1D(t * 73, seed + 31) * 0.30;
    const halfSpan = w * (0.04 + Math.pow(frac, widthExp) * maxHalfSpanFrac) * raggedTier;
    const droop = (14 + frac * 34) * droopMul;

    // Dark interior branch shadow mass kept tight inside outer feathery sprays
    ctx.fillStyle = snowy ? 'rgb(24,36,30)' : palette[0];
    ctx.beginPath();
    ctx.moveTo(cx, yBase - 30 - frac * 14);
    ctx.lineTo(cx - halfSpan * 0.46, yBase + droop * 0.55);
    ctx.lineTo(cx + halfSpan * 0.46, yBase + droop * 0.55);
    ctx.closePath();
    ctx.fill();

    const branches = 14 + Math.floor(frac * 22);
    for (let b = 0; b < branches; b++) {
      const bf = branches <= 1 ? 0 : (b / (branches - 1)) * 2 - 1;
      const r1 = hash1D(t * 97 + b * 17, seed + 53);
      const r2 = hash1D(t * 53 + b * 29, seed + 71);
      const side = bf < 0 ? -1 : 1;
      const reach = Math.abs(bf) * (0.35 + r1 * 0.65);
      const bx = cx + side * halfSpan * reach;
      const by = yBase + reach * droop * (0.65 + r2 * 0.60);
      const distBias = reach * 0.24 + (1 - frac) * 0.20 - (r2 < 0.35 ? 0.14 : 0);
      const cIdx = Math.max(0, Math.min(4, Math.floor((0.36 + distBias) * 5)));
      const needleCol = snowy
        ? (r2 > 0.42 ? 'rgb(34,54,40)' : 'rgb(22,36,28)')
        : palette[cIdx];

      ctx.fillStyle = needleCol;
      ctx.beginPath();
      ctx.moveTo(cx + side * halfSpan * 0.04, yBase - 22 - r2 * 12);
      ctx.lineTo(bx + (r1 - 0.5) * 20, by + 22);
      ctx.lineTo(bx - side * 20, by + 4 + r1 * 10);
      ctx.closePath();
      ctx.fill();

      // Ragged downward needle sprigs breaking up geometric triangle edges
      ctx.strokeStyle = needleCol;
      ctx.lineWidth = 4.5;
      for (let k = 0; k < 3; k++) {
        const kr = hash1D(t * 191 + b * 23 + k * 7, seed + 97);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + (kr - 0.5) * 26, by + 12 + kr * 18);
        ctx.stroke();
      }

      if (snowy && (r1 > 0.16 || frac < 0.42)) {
        ctx.fillStyle = pickSnowColor(hash1D(t * 41 + b * 19, seed + 131) + (1 - frac) * 0.16);
        ctx.beginPath();
        ctx.ellipse(
          (cx + side * halfSpan * 0.08 + bx) * 0.5,
          yBase - 10 + reach * droop * 0.42,
          Math.max(14, Math.abs(bx - cx) * 0.36 + 10),
          11 + r2 * 10,
          side * 0.24 * droopMul,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }
  }
  return snowy
    ? downsampleAlphaCutout(hi, outW, outH)
    : downscaleAlphaCut(hi, outW, outH, false, true, WOOD_PALETTE, barkSnap);
}

/** Tall narrow alpine spruce spire (96x256). */
function buildMtnSpruceNarrowTexture(snowy: boolean): THREE.CanvasTexture {
  return buildMtnSpruceLikeTexture({
    outW: 96,
    outH: 256,
    tiers: 18,
    widthExp: 0.72,
    maxHalfSpanFrac: 0.38,
    droopMul: 1.25,
    bareBottomFrac: 0.04,
    seed: 7101,
    palette: ['rgb(18,32,20)', 'rgb(28,48,28)', 'rgb(40,66,34)', 'rgb(56,82,40)', 'rgb(74,98,46)'],
    snowy,
  });
}

/** Full lush Norway spruce reaching near the forest floor (128x256). */
function buildMtnSpruceFullTexture(snowy: boolean): THREE.CanvasTexture {
  return buildMtnSpruceLikeTexture({
    outW: 128,
    outH: 256,
    tiers: 15,
    widthExp: 0.84,
    maxHalfSpanFrac: 0.44,
    droopMul: 1.12,
    bareBottomFrac: 0.02,
    seed: 7207,
    palette: ['rgb(20,34,18)', 'rgb(30,52,26)', 'rgb(44,70,32)', 'rgb(60,88,38)', 'rgb(80,104,44)'],
    snowy,
  });
}

/** Silver fir with flatter layered horizontal boughs and cool sage-green needles (112x256). */
function buildMtnFirTexture(snowy: boolean): THREE.CanvasTexture {
  return buildMtnSpruceLikeTexture({
    outW: 112,
    outH: 256,
    tiers: 14,
    widthExp: 0.90,
    maxHalfSpanFrac: 0.42,
    droopMul: 0.74,
    bareBottomFrac: 0.08,
    seed: 7309,
    palette: ['rgb(18,32,24)', 'rgb(28,50,34)', 'rgb(40,68,44)', 'rgb(54,84,52)', 'rgb(72,98,58)'],
    snowy,
  });
}

/** Mountain pine with bare reddish-brown lower trunk and ragged tiered upper conifer crown (112x240). */
function buildMtnPineTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 112;
  const outH = 240;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Bare furrowed reddish-brown lower trunk (~38% exposed)
  ctx.fillStyle = snowy ? 'rgb(78,56,42)' : 'rgb(88,54,34)';
  ctx.beginPath();
  ctx.moveTo(cx - 21, h * 0.995);
  ctx.lineTo(cx - 8, h * 0.22);
  ctx.lineTo(cx + 8, h * 0.22);
  ctx.lineTo(cx + 21, h * 0.995);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.26, h * 0.995, 9, 21, 7411, {
    baseRgb: snowy ? [82, 56, 40] : [96, 56, 34],
    ridgeTint: [20, 9, -4],
    ridgeFreq: 4.0,
    verticalScale: 1.8,
    contrast: 1.28,
    baseMoss: snowy ? 0.0 : 0.08,
    palette: PINE_BARK_PALETTE,
  });
  const barkSnap = snowy ? null : snapshotBarkLayer(hi);

  // Layered irregular conifer crown pads tapering to a pointed tufted apex
  const pads = [
    { x: 0.50, y: 0.08, rx: 0.14, ry: 0.055 },
    { x: 0.48, y: 0.16, rx: 0.24, ry: 0.062 },
    { x: 0.34, y: 0.25, rx: 0.22, ry: 0.058 },
    { x: 0.66, y: 0.27, rx: 0.23, ry: 0.060 },
    { x: 0.49, y: 0.36, rx: 0.33, ry: 0.072 },
    { x: 0.29, y: 0.46, rx: 0.22, ry: 0.058 },
    { x: 0.71, y: 0.45, rx: 0.22, ry: 0.058 },
    { x: 0.48, y: 0.55, rx: 0.28, ry: 0.058 },
  ];
  for (let p = 0; p < pads.length; p++) {
    const pad = pads[p];
    const px = pad.x * w;
    const py = pad.y * h;
    ctx.strokeStyle = snowy ? 'rgb(58,46,36)' : 'rgb(64,42,26)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(cx, py + 26);
    ctx.lineTo(px, py + 4);
    ctx.stroke();

    for (let i = 0; i < 38; i++) {
      const a = hash1D(p * 89 + i * 17, 7433) * Math.PI * 2;
      const r = Math.sqrt(hash1D(p * 53 + i * 29, 7451));
      const lx = px + Math.cos(a) * r * w * pad.rx;
      const ly = py + Math.sin(a) * r * h * pad.ry;
      if (snowy && ly < py - 2) {
        ctx.fillStyle = pickSnowColor(hash1D(p * 37 + i * 43, 7477));
      } else {
        const shade = hash1D(p * 37 + i * 43, 7477) - (ly > py ? 0.22 : -0.06);
        ctx.fillStyle = shade > 0.68 ? 'rgb(68,90,38)' : shade > 0.30 ? 'rgb(42,64,28)' : 'rgb(24,40,20)';
      }
      ctx.beginPath();
      ctx.ellipse(lx, ly, 22, 11, a * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return snowy
    ? downsampleAlphaCutout(hi, outW, outH)
    : downscaleAlphaCut(hi, outW, outH, true, true, PINE_BARK_PALETTE, barkSnap);
}

/** Young spruce sapling with slim stem and lively layered olive-green whorls (64x128). */
function buildMtnSaplingTexture(snowy: boolean): THREE.CanvasTexture {
  return buildMtnSpruceLikeTexture({
    outW: 64,
    outH: 128,
    tiers: 8,
    widthExp: 0.78,
    maxHalfSpanFrac: 0.39,
    droopMul: 0.92,
    bareBottomFrac: 0.08,
    seed: 7517,
    palette: ['rgb(24,42,22)', 'rgb(38,64,30)', 'rgb(52,82,36)', 'rgb(68,98,42)', 'rgb(88,116,48)'],
    snowy,
  });
}

/** Rust-coloured dead conifer snag (bare skeletal drooping limbs & sparse dead rust needle patches, 96x224). */
function buildMtnDeadConiferTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 96;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  const trunkOffset = (t: number) => Math.sin(t * Math.PI * 2.1) * 7;
  ctx.fillStyle = 'rgb(74,52,36)';
  ctx.beginPath();
  ctx.moveTo(cx - 17, h * 0.995);
  ctx.lineTo(cx - 4, h * 0.04);
  ctx.lineTo(cx + 4, h * 0.04);
  ctx.lineTo(cx + 17, h * 0.995);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.08, h * 0.995, 6, 16, 7603, {
    baseRgb: [78, 54, 38],
    ridgeTint: [18, 8, 0],
    ridgeFreq: 4.0,
    verticalScale: 2.0,
    contrast: 1.12,
    centerOffsetAt: trunkOffset,
    palette: PINE_BARK_PALETTE,
  });

  // Rust-brown needle palette (muted early-2000s, never neon)
  const rustPalette = ['rgb(78,38,20)', 'rgb(104,48,24)', 'rgb(128,60,26)', 'rgb(144,72,32)', 'rgb(92,46,26)'];
  const tiers = 13;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.08 + frac * 0.78);
    const tx = cx + trunkOffset(frac);
    const halfSpan = w * (0.06 + Math.pow(frac, 0.78) * 0.36);

    for (let side = -1; side <= 1; side += 2) {
      const r1 = hash1D(t * 47 + (side > 0 ? 11 : 3), 7621);
      const r2 = hash1D(t * 71 + (side > 0 ? 19 : 7), 7639);
      const bx = tx + side * halfSpan * (0.55 + r1 * 0.45);
      const by = yBase + 22 + r2 * 26;

      ctx.strokeStyle = snowy ? 'rgb(84,74,64)' : 'rgb(64,46,34)';
      ctx.lineWidth = 7 + frac * 3;
      ctx.beginPath();
      ctx.moveTo(tx, yBase);
      ctx.lineTo(bx, by);
      ctx.stroke();

      // Sparse ragged dead rust needle tufts clinging to skeletal whorls
      const tufts = 5 + Math.floor(frac * 6);
      for (let k = 0; k < tufts; k++) {
        const kt = (k + 0.3) / tufts;
        const kr = hash1D(t * 131 + k * 29 + (side > 0 ? 5 : 2), 7673);
        if (kr < 0.22) continue;
        const nx = tx + (bx - tx) * kt + (kr - 0.5) * 18;
        const ny = yBase + (by - yBase) * kt + 6 + kr * 12;
        ctx.fillStyle = rustPalette[Math.floor(kr * rustPalette.length) % rustPalette.length];
        ctx.beginPath();
        ctx.ellipse(nx, ny, 14 + kr * 10, 8 + kr * 6, side * 0.42, 0, Math.PI * 2);
        ctx.fill();

        if (snowy && kr > 0.56) {
          ctx.fillStyle = pickSnowColor(kr);
          ctx.beginPath();
          ctx.ellipse(nx, ny - 6, 11 + kr * 7, 6 + kr * 4, side * 0.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  return downsampleAlphaCutout(hi, outW, outH);
}

/** European Beech: straight silvery-grey trunk + dense rounded dome crown with deep inner vault. */
function buildBeechTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const botHalf = 22;

  ctx.fillStyle = 'rgb(106,102,96)';
  ctx.beginPath();
  ctx.moveTo(cx - botHalf, h);
  ctx.lineTo(cx - 10, h * 0.34);
  ctx.lineTo(cx + 10, h * 0.34);
  ctx.lineTo(cx + botHalf, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.34, h, 10, botHalf, 8101, {
    baseRgb: [108, 104, 98],
    ridgeTint: [10, 10, 8],
    ridgeFreq: 3.4,
    verticalScale: 1.5,
    contrast: 0.90,
    baseMoss: 0.08,
    palette: BEECH_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Heavy ascending smooth beech limbs
  ctx.strokeStyle = 'rgb(74,72,68)';
  ctx.lineCap = 'round';
  for (const ang of [-0.95, -0.52, -0.14, 0.22, 0.58, 0.96]) {
    const sy = h * (0.64 - Math.abs(ang) * 0.14);
    const len = w * 0.30;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(cx, sy);
    ctx.lineTo(cx + Math.sin(ang) * len, sy - Math.cos(ang * 0.6) * len * 0.85);
    ctx.stroke();
  }

  // Dense layered dome canopy (distinct smooth rounded silhouette vs ragged oak)
  const cy = h * 0.42;
  for (let pass = 0; pass < 2; pass++) {
    const count = pass === 0 ? 44 : 28;
    for (let i = 0; i < count; i++) {
      const a = hash1D(i * 29 + pass * 11, 8123) * Math.PI * 2;
      const rr = pass === 0 ? Math.pow(hash1D(i * 43, 8147), 0.56) : Math.pow(hash1D(i * 47, 8161), 0.72);
      const lx = cx + Math.cos(a) * rr * w * 0.36;
      const ly = cy + Math.sin(a) * rr * h * 0.28 + (pass === 0 ? 12 : -6);
      const rx = 28 + hash1D(i * 17, 8171) * 18;
      const ry = 20 + hash1D(i * 19, 8179) * 12;
      const shade = (cy - ly) / (h * 0.32) * 0.26 + hash1D(i * 31 + pass * 7, 8191) * 0.74;
      ctx.fillStyle =
        shade > 0.76 ? 'rgb(66,94,38)' :
        shade > 0.48 ? 'rgb(48,74,30)' :
        shade > 0.24 ? 'rgb(34,54,24)' : 'rgb(24,38,18)';
      ctx.beginPath();
      ctx.ellipse(lx, ly, rx, ry, (hash1D(i * 23, 8209) - 0.5) * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out, false, true, BEECH_BARK_PALETTE, barkSnap);
}

/** Aspen / Poplar: tall slender pale greenish-cream trunk with dark diamond knots & high narrow crown. */
function buildAspenTexture(): THREE.CanvasTexture {
  const outW = 96;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const botHalf = 15;

  ctx.fillStyle = 'rgb(148,146,130)';
  ctx.beginPath();
  ctx.moveTo(cx - botHalf, h);
  ctx.lineTo(cx - 6, h * 0.16);
  ctx.lineTo(cx + 6, h * 0.16);
  ctx.lineTo(cx + botHalf, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.16, h, 6, botHalf, 8311, {
    baseRgb: [148, 146, 128],
    ridgeTint: [14, 14, 10],
    ridgeFreq: 3.0,
    verticalScale: 2.1,
    contrast: 0.90,
    baseMoss: 0.04,
    palette: ASPEN_BARK_PALETTE,
  });
  // Signature dark aspen branch-scar diamonds & furrowed dark base
  for (let k = 0; k < 20; k++) {
    const ky = h * (0.28 + hash1D(k * 23, 8329) * 0.64);
    const t = (ky - h * 0.16) / (h * 0.84);
    const hw = 6 + (botHalf - 6) * t;
    const kx = cx + (hash1D(k * 41, 8353) - 0.5) * hw * 0.9;
    const kw = 6 + hash1D(k * 17, 8363) * hw * 0.55;
    ctx.fillStyle = k % 3 === 0 ? 'rgb(40,38,32)' : 'rgb(68,66,56)';
    ctx.fillRect(Math.round(kx - kw * 0.5), Math.round(ky), Math.round(kw), 5 + (k % 2) * 3);
  }
  ctx.fillStyle = 'rgb(68,66,56)';
  ctx.fillRect(Math.round(cx - botHalf), Math.round(h * 0.91), Math.round(botHalf * 2), Math.round(h * 0.09));
  const barkSnap = snapshotBarkLayer(hi);

  // High narrow trembling column crown (starts ~44% down so pale tall stem reads clearly!)
  for (let i = 0; i < 64; i++) {
    const r1 = hash1D(i * 19, 8387);
    const r2 = hash1D(i * 37, 8389);
    const ny = 0.08 + r1 * 0.52;
    const env = Math.sin(((ny - 0.08) / 0.52) * Math.PI);
    const lx = cx + (r2 - 0.5) * w * (0.18 + env * 0.52);
    const ly = h * ny;
    ctx.strokeStyle = 'rgb(96,92,76)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx, ly + 18);
    ctx.lineTo(lx, ly);
    ctx.stroke();

    const shade = hash1D(i * 53, 8419) + (0.34 - ny) * 0.35;
    ctx.fillStyle =
      shade > 0.72 ? 'rgb(112,126,52)' :
      shade > 0.42 ? 'rgb(84,102,42)' :
      shade > 0.20 ? 'rgb(58,76,32)' : 'rgb(40,56,24)';
    ctx.beginPath();
    ctx.ellipse(lx, ly, 16 + r2 * 10, 12 + r1 * 8, r2 * 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, ASPEN_BARK_PALETTE, barkSnap);
}

/** Field / Norway Maple: forked warm bark trunk + multi-lobed tiered crown with warm olive-amber edge leaves. */
function buildMapleTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const botHalf = 22;

  ctx.fillStyle = 'rgb(74,56,38)';
  ctx.beginPath();
  ctx.moveTo(cx - botHalf, h);
  ctx.lineTo(cx - 9, h * 0.38);
  ctx.lineTo(cx + 9, h * 0.38);
  ctx.lineTo(cx + botHalf, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.38, h, 9, botHalf, 8501, {
    baseRgb: [76, 56, 38],
    ridgeTint: [14, 10, 0],
    ridgeFreq: 5.0,
    verticalScale: 2.1,
    contrast: 1.24,
    baseMoss: 0.10,
    palette: WOOD_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Distinctly lobed asymmetric maple bough clusters
  const lobes = [
    { x: 0.50, y: 0.18, r: 0.15 },
    { x: 0.28, y: 0.32, r: 0.14 },
    { x: 0.72, y: 0.30, r: 0.15 },
    { x: 0.50, y: 0.36, r: 0.16 },
    { x: 0.22, y: 0.50, r: 0.12 },
    { x: 0.78, y: 0.49, r: 0.13 },
    { x: 0.44, y: 0.52, r: 0.13 },
    { x: 0.62, y: 0.54, r: 0.12 },
  ];
  ctx.strokeStyle = 'rgb(58,42,26)';
  ctx.lineCap = 'round';
  for (let i = 0; i < lobes.length; i++) {
    const lb = lobes[i];
    ctx.lineWidth = i < 4 ? 10 : 7;
    ctx.beginPath();
    ctx.moveTo(cx, Math.min(h * 0.76, lb.y * h + 74));
    ctx.lineTo(lb.x * w, lb.y * h);
    ctx.stroke();

    for (let k = 0; k < 22; k++) {
      const a = hash1D(i * 61 + k * 11, 8527) * Math.PI * 2;
      const d = Math.pow(hash1D(i * 41 + k * 17, 8539), 0.64) * lb.r * w;
      const x = lb.x * w + Math.cos(a) * d;
      const y = lb.y * h + Math.sin(a) * d * 0.78;
      const sh = hash1D(i * 37 + k * 29, 8563) - (y > h * 0.46 ? 0.18 : 0);
      ctx.fillStyle =
        sh > 0.80 ? 'rgb(128,108,42)' : // warm sunlit amber-olive rim
        sh > 0.52 ? 'rgb(88,96,36)' :
        sh > 0.26 ? 'rgb(58,72,28)' : 'rgb(36,48,20)';
      ctx.beginPath();
      ctx.ellipse(x, y, 16 + sh * 10, 12 + sh * 8, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out, false, true, WOOD_PALETTE, barkSnap);
}

/** European Larch: delicate feathery deciduous conifer with drooping airy whorls (golden-frosty in snow). */
function buildLarchTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 112;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  ctx.fillStyle = 'rgb(88,68,50)';
  ctx.beginPath();
  ctx.moveTo(cx - 18, h);
  ctx.lineTo(cx - 5, h * 0.08);
  ctx.lineTo(cx + 5, h * 0.08);
  ctx.lineTo(cx + 18, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.08, h, 5, 18, 8623, {
    baseRgb: [88, 68, 50],
    ridgeTint: [16, 12, 6],
    ridgeFreq: 4.5,
    verticalScale: 2.2,
    contrast: 1.24,
    baseMoss: 0.06,
    palette: LARCH_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  const tiers = 16;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y = h * (0.10 + f * 0.72);
    const halfSpan = w * (0.08 + Math.pow(f, 0.78) * 0.38) * (0.86 + hash1D(t * 29, 8641) * 0.28);
    // Airy drooping branches with visible trunk gaps between whorls
    for (const side of [-1, 1] as const) {
      const tipX = cx + side * halfSpan;
      const tipY = y + 18 + f * 22;
      ctx.strokeStyle = 'rgb(66,52,38)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(cx, y);
      ctx.quadraticCurveTo(cx + side * halfSpan * 0.55, y + 16, tipX, tipY - 8);
      ctx.stroke();

      const fronds = 8 + Math.floor(f * 6);
      for (let k = 0; k < fronds; k++) {
        const kf = k / Math.max(1, fronds - 1);
        const fx = cx + side * halfSpan * (0.14 + kf * 0.86);
        const fy = y + 12 * kf + (hash1D(t * 47 + k * 13, 8663) - 0.5) * 14;
        const r = hash1D(t * 19 + k * 31, 8677);
        if (snowy) {
          ctx.fillStyle = r > 0.62 ? 'rgb(168,176,184)' : r > 0.28 ? 'rgb(122,94,52)' : 'rgb(88,68,38)';
        } else {
          ctx.fillStyle = r > 0.70 ? 'rgb(106,124,52)' : r > 0.35 ? 'rgb(76,96,42)' : 'rgb(52,68,30)';
        }
        ctx.beginPath();
        ctx.ellipse(fx, fy + 8, 12 + r * 8, 18 + r * 12, side * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, LARCH_BARK_PALETTE, barkSnap);
}

/** Black Alder: forked multi-stem dark rough trunk + compact upright oval-pyramidal deep green crown. */
function buildAlderTexture(): THREE.CanvasTexture {
  const outW = 112;
  const outH = 200;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Characteristic multi-stem forked riverbank alder base
  ctx.fillStyle = 'rgb(58,50,38)';
  ctx.beginPath();
  ctx.moveTo(cx - 24, h);
  ctx.lineTo(cx - 10, h * 0.32);
  ctx.lineTo(cx + 10, h * 0.32);
  ctx.lineTo(cx + 24, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.32, h, 10, 24, 8713, {
    baseRgb: [58, 50, 38],
    ridgeTint: [12, 10, 4],
    ridgeFreq: 5.4,
    verticalScale: 2.3,
    contrast: 1.28,
    baseMoss: 0.16,
    palette: WILLOW_BARK_PALETTE,
  });
  // Secondary leaning companion stem
  ctx.strokeStyle = 'rgb(52,44,34)';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo(cx - 8, h);
  ctx.lineTo(cx - 48, h * 0.42);
  ctx.stroke();
  const barkSnap = snapshotBarkLayer(hi);

  for (let i = 0; i < 66; i++) {
    const r1 = hash1D(i * 23, 8731);
    const r2 = hash1D(i * 41, 8741);
    const ny = 0.08 + r1 * 0.66;
    const env = Math.sin(((ny - 0.08) / 0.66) * Math.PI * 0.94);
    const lx = cx + (r2 - 0.5) * w * (0.14 + env * 0.62);
    const ly = h * ny;
    ctx.strokeStyle = 'rgb(48,42,32)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx, Math.min(h * 0.80, ly + 42));
    ctx.lineTo(lx, ly);
    ctx.stroke();

    const sh = hash1D(i * 59, 8753) + (0.38 - ny) * 0.25;
    ctx.fillStyle =
      sh > 0.76 ? 'rgb(64,96,42)' :
      sh > 0.44 ? 'rgb(44,72,32)' :
      sh > 0.20 ? 'rgb(28,50,24)' : 'rgb(20,36,18)';
    ctx.beginPath();
    ctx.ellipse(lx, ly, 20 + r2 * 12, 14 + r1 * 9, (r2 - 0.5) * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, WILLOW_BARK_PALETTE, barkSnap);
}

/** Ancient Gnarled Oak: massive twisted buttressed trunk + wide crooked heavy limbs + sparse craggy crown. */
function buildOldOakTexture(): THREE.CanvasTexture {
  const outW = 160;
  const outH = 160;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const botHalf = 38;
  const twistOffset = (t: number) => Math.sin(t * Math.PI * 1.4) * 10 - 3;

  // Massive wide buttressed root flare
  ctx.fillStyle = 'rgb(66,46,30)';
  ctx.beginPath();
  ctx.moveTo(cx - botHalf - 16, h);
  ctx.lineTo(cx - 20, h * 0.42);
  ctx.lineTo(cx + 18, h * 0.42);
  ctx.lineTo(cx + botHalf + 14, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, h * 0.42, h, 20, botHalf + 10, 8807, {
    baseRgb: [68, 48, 30],
    ridgeTint: [16, 10, -2],
    ridgeFreq: 6.2,
    verticalScale: 2.2,
    contrast: 1.32,
    centerOffsetAt: twistOffset,
    baseMoss: 0.22,
    palette: WOOD_PALETTE,
  });

  // Heavy crooked ancient limbs stretching wide laterally
  ctx.strokeStyle = 'rgb(52,36,24)';
  ctx.lineCap = 'round';
  const limbs = [
    [cx - 8, h * 0.56, cx - w * 0.34, h * 0.38, 22],
    [cx - w * 0.34, h * 0.38, cx - w * 0.42, h * 0.26, 11],
    [cx + 6, h * 0.54, cx + w * 0.36, h * 0.36, 20],
    [cx + w * 0.36, h * 0.36, cx + w * 0.44, h * 0.22, 10],
    [cx - 6, h * 0.46, cx - w * 0.22, h * 0.20, 16],
    [cx + 4, h * 0.44, cx + w * 0.24, h * 0.18, 15],
    [cx, h * 0.42, cx - 12, h * 0.12, 13],
  ];
  for (const [x0, y0, x1, y1, lw] of limbs) {
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + 18, x1, y1);
    ctx.stroke();
  }
  const barkSnap = snapshotBarkLayer(hi);

  // Sparse weathered ancient foliage pads sitting on crooked limb ends (limbs stay dramatically readable)
  const pads = [
    { x: 0.14, y: 0.28, rx: 0.12, ry: 0.085 },
    { x: 0.28, y: 0.22, rx: 0.14, ry: 0.09 },
    { x: 0.48, y: 0.14, rx: 0.16, ry: 0.095 },
    { x: 0.72, y: 0.20, rx: 0.15, ry: 0.09 },
    { x: 0.86, y: 0.26, rx: 0.12, ry: 0.08 },
    { x: 0.36, y: 0.38, rx: 0.13, ry: 0.075 },
    { x: 0.66, y: 0.36, rx: 0.13, ry: 0.075 },
  ];
  for (let p = 0; p < pads.length; p++) {
    const pd = pads[p];
    for (let k = 0; k < 24; k++) {
      const a = hash1D(p * 71 + k * 13, 8831) * Math.PI * 2;
      const d = Math.pow(hash1D(p * 47 + k * 19, 8837), 0.62);
      const x = pd.x * w + Math.cos(a) * d * pd.rx * w;
      const y = pd.y * h + Math.sin(a) * d * pd.ry * h;
      const sh = hash1D(p * 29 + k * 37, 8849);
      ctx.fillStyle =
        sh > 0.78 ? 'rgb(74,90,40)' :
        sh > 0.44 ? 'rgb(52,66,30)' :
        sh > 0.18 ? 'rgb(34,46,22)' : 'rgb(24,32,16)';
      ctx.beginPath();
      ctx.ellipse(x, y, 20 + sh * 12, 13 + sh * 8, a * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, WOOD_PALETTE, barkSnap);
}

/** Frosted/bare winter silhouette matching any custom broadleaf trunk & branch shape. */
function buildSpeciesBareTexture(opts: {
  outW: number;
  outH: number;
  topHalf: number;
  botHalf: number;
  crownStartFrac: number;
  palette: ReadonlyArray<RGB>;
  baseRgb: RGB;
  seed: number;
  wideSpreading?: boolean;
}): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(opts.outW * 4, opts.outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const topY = h * opts.crownStartFrac;

  ctx.fillStyle = `rgb(${opts.baseRgb[0]},${opts.baseRgb[1]},${opts.baseRgb[2]})`;
  ctx.beginPath();
  ctx.moveTo(cx - opts.botHalf, h);
  ctx.lineTo(cx - opts.topHalf, topY);
  ctx.lineTo(cx + opts.topHalf, topY);
  ctx.lineTo(cx + opts.botHalf, h);
  ctx.closePath();
  ctx.fill();
  paintOrganicBarkTrunk(ctx, cx, topY, h, opts.topHalf, opts.botHalf, opts.seed, {
    baseRgb: opts.baseRgb,
    ridgeTint: [12, 10, 6],
    ridgeFreq: 4.2,
    verticalScale: 2.0,
    contrast: 1.10,
    baseMoss: 0.02,
    palette: opts.palette,
  });

  const branches = opts.wideSpreading ? 10 : 8;
  ctx.lineCap = 'round';
  for (let i = 0; i < branches; i++) {
    const f = (i / Math.max(1, branches - 1)) * 2 - 1;
    const sy = h * (0.34 + hash1D(i * 17, opts.seed + 11) * 0.34);
    const span = w * (opts.wideSpreading ? 0.38 : 0.28) * (0.65 + hash1D(i * 31, opts.seed + 23) * 0.45);
    const ex = cx + f * span;
    const ey = sy - h * (opts.wideSpreading ? 0.16 : 0.22) * (0.7 + hash1D(i * 41, opts.seed + 37) * 0.5);
    ctx.strokeStyle = `rgb(${Math.max(24, opts.baseRgb[0] - 14)},${Math.max(22, opts.baseRgb[1] - 14)},${Math.max(18, opts.baseRgb[2] - 12)})`;
    ctx.lineWidth = opts.wideSpreading ? 16 : 11;
    ctx.beginPath();
    ctx.moveTo(cx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Soft winter frost ridge clinging to upper side of boughs
    ctx.strokeStyle = 'rgb(164,174,186)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx + f * 6, sy - 6);
    ctx.lineTo(ex, ey - 5);
    ctx.stroke();
  }
  return downsampleAlphaCutout(hi, opts.outW, opts.outH);
}

/**
 * Authentic PS1/PS2 64x96 crossed-plane cut tree stump:
 * - Wide flared roots grounded flush at the bottom edge (h)
 * - Deep furrowed dark bark painted with paintOrganicBarkTrunk
 * - Angled oval pale splintered heartwood cut top with growth rings & cracks
 * - Snowy variant adds a sculpted cool off-white/ice-blue/slate snow pillow cap & root drifts
 */
function buildStumpTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = STANDARD_TEX_W; // 64
  const outH = STANDARD_TEX_H; // 96
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4); // 256 x 384
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cutY = Math.round(h * 0.24);
  const topHW = w * 0.28;
  const botHW = w * 0.34;

  // Flared lateral roots anchoring stump into terrain
  const rootDefs = [
    { x0: cx - 32, y0: h * 0.62, x1: cx - 108, y1: h, w0: 32, w1: 12 },
    { x0: cx - 16, y0: h * 0.68, x1: cx - 64, y1: h, w0: 28, w1: 16 },
    { x0: cx + 16, y0: h * 0.68, x1: cx + 66, y1: h, w0: 28, w1: 16 },
    { x0: cx + 32, y0: h * 0.62, x1: cx + 110, y1: h, w0: 32, w1: 12 },
  ];
  for (let i = 0; i < rootDefs.length; i++) {
    const r = rootDefs[i];
    ctx.fillStyle = i % 2 === 0 ? 'rgb(52,38,26)' : 'rgb(64,46,32)';
    ctx.beginPath();
    ctx.moveTo(r.x0, r.y0);
    ctx.quadraticCurveTo((r.x0 + r.x1) * 0.5 + (r.x1 < cx ? -10 : 10), (r.y0 + r.y1) * 0.54, r.x1 - r.w1, r.y1);
    ctx.lineTo(r.x1 + r.w1, r.y1);
    ctx.quadraticCurveTo((r.x0 + r.x1) * 0.5 + (r.x1 < cx ? 8 : -8), (r.y0 + r.y1) * 0.62, r.x0 + (r.x1 < cx ? r.w0 : -r.w0), r.y0 + 22);
    ctx.closePath();
    ctx.fill();
  }

  // Slight base fill so alpha stays solid behind flared trunk taper
  ctx.fillStyle = 'rgb(58,42,28)';
  ctx.beginPath();
  ctx.moveTo(cx - topHW, cutY + 12);
  ctx.lineTo(cx + topHW, cutY + 12);
  ctx.lineTo(cx + botHW + 20, h);
  ctx.lineTo(cx - botHW - 20, h);
  ctx.closePath();
  ctx.fill();

  // Organic furrowed PS1/PS2 bark body
  paintOrganicBarkTrunk(ctx, cx, cutY + 4, h, topHW, botHW + 14, snowy ? 7309 : 7307, {
    baseRgb: snowy ? [66, 54, 44] : [76, 56, 38],
    ridgeTint: [18, 11, 2],
    ridgeFreq: 5.4,
    verticalScale: 2.2,
    contrast: 1.32,
    baseMoss: snowy ? 0.0 : 0.36,
    palette: WOOD_PALETTE,
  });

  // Subtle vertical dark buttress clefts between roots
  for (let i = 0; i < 4; i++) {
    const off = (i - 1.5) * 34;
    ctx.strokeStyle = 'rgb(30,22,16)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + off * 0.65, h * 0.64);
    ctx.quadraticCurveTo(cx + off * 0.9, h * 0.84, cx + off * 1.15, h);
    ctx.stroke();
  }

  // Angled splintered pale heartwood cut top
  const rx = topHW + 6;
  const ry = 26;
  ctx.fillStyle = 'rgb(96,74,48)';
  ctx.beginPath();
  ctx.ellipse(cx, cutY + 4, rx + 4, ry + 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgb(142,114,78)';
  ctx.beginPath();
  ctx.ellipse(cx, cutY, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  // Growth rings + heartwood split
  ctx.strokeStyle = 'rgb(108,82,52)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(cx, cutY, rx * 0.68, ry * 0.68, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgb(164,136,96)';
  ctx.beginPath();
  ctx.ellipse(cx, cutY, rx * 0.36, ry * 0.36, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgb(74,54,36)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx - rx * 0.55, cutY - 6);
  ctx.lineTo(cx + 2, cutY + 2);
  ctx.lineTo(cx + rx * 0.45, cutY + 10);
  ctx.stroke();

  if (snowy) {
    // Sculpted layered cool off-white snow pillow cap on cut top (never flat pure white)
    for (let i = 0; i < 18; i++) {
      const r1 = hash1D(i * 17, 7411);
      const r2 = hash1D(i * 29, 7417);
      const px = cx + (r1 - 0.5) * rx * 1.85;
      const py = cutY - 12 + (r2 - 0.5) * 28;
      const prx = 18 + r1 * 18;
      const pry = 12 + r2 * 10;
      ctx.fillStyle = pickSnowColor(r2 * 0.85 + 0.15);
      ctx.beginPath();
      ctx.ellipse(px, py, prx, pry, (r1 - 0.5) * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }
    // Dripping snow lip along front edge with slate shadow underside
    for (let i = 0; i < 9; i++) {
      const frac = i / 8;
      const lx = cx - rx * 0.86 + frac * rx * 1.72;
      const droop = 8 + hash1D(i * 37, 7433) * 26;
      ctx.fillStyle = 'rgb(122,138,158)';
      ctx.beginPath();
      ctx.ellipse(lx, cutY + droop * 0.65 + 6, 12, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pickSnowColor(hash1D(i * 43, 7451));
      ctx.beginPath();
      ctx.ellipse(lx, cutY + droop * 0.52, 12, 9, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Pixelated bark frost crevices & drifted root pockets
    for (let py = cutY + 24; py < h; py += 4) {
      const t = (py - cutY) / (h - cutY);
      const hw = topHW + (botHW + 12 - topHW) * t;
      for (let px = cx - hw; px <= cx + hw; px += 4) {
        const n = tileableNoise2D((px / w) * 6, (py / h) * 8, 6, 8, 7477);
        const hsh = hash2D(Math.floor(px / 4), Math.floor(py / 4), 7489);
        const rootDrift = t > 0.72 ? (t - 0.72) / 0.28 : 0;
        const frostRidge = n > 0.68 && hsh > 0.45 && t < 0.45;
        if (frostRidge || (rootDrift > 0.15 && n + rootDrift * 0.48 > 0.72 && hsh > 0.35)) {
          ctx.fillStyle = pickSnowColor(n * 0.7 + hsh * 0.3);
          ctx.fillRect(px, py, 4, 4);
        }
      }
    }
  } else {
    // Grounded woodland moss tufts nestled into lower root crevices
    for (let i = 0; i < 16; i++) {
      const r1 = hash1D(i * 23, 7507);
      const r2 = hash1D(i * 41, 7517);
      const mx = cx + (r1 - 0.5) * botHW * 2.1;
      const my = h * (0.76 + r2 * 0.22);
      ctx.fillStyle = r2 > 0.5 ? 'rgb(52,72,34)' : 'rgb(38,56,28)';
      ctx.beginPath();
      ctx.ellipse(mx, my, 12 + r1 * 10, 7 + r2 * 6, (r1 - 0.5) * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return downsampleAlphaCutout(hi, outW, outH);
}

/**
 * Authentic PS1/PS2 64x96 crossed-plane tall lightning-split snag stump:
 * - Narrower weathered trunk with jagged splintered asymmetric top crown & broken stub
 * - Flared roots anchored flush at bottom edge (h)
 * - Snowy variant drapes cool textured snow ledges on top tips, stub, and root pockets
 */
function buildTallSnagStumpTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = STANDARD_TEX_W; // 64
  const outH = STANDARD_TEX_H; // 96
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4); // 256 x 384
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const topHW = w * 0.16;
  const botHW = w * 0.27;
  const crownY = Math.round(h * 0.14);

  // Flared dead roots at base
  const roots = [
    { x0: cx - 22, y0: h * 0.72, x1: cx - 96, y1: h, w1: 12 },
    { x0: cx - 10, y0: h * 0.76, x1: cx - 54, y1: h, w1: 14 },
    { x0: cx + 10, y0: h * 0.76, x1: cx + 56, y1: h, w1: 14 },
    { x0: cx + 22, y0: h * 0.72, x1: cx + 98, y1: h, w1: 12 },
  ];
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i];
    ctx.fillStyle = i % 2 === 0 ? 'rgb(60,54,48)' : 'rgb(74,66,56)';
    ctx.beginPath();
    ctx.moveTo(r.x0, r.y0);
    ctx.quadraticCurveTo((r.x0 + r.x1) * 0.5, (r.y0 + r.y1) * 0.58, r.x1 - r.w1, r.y1);
    ctx.lineTo(r.x1 + r.w1, r.y1);
    ctx.lineTo(r.x0 + (r.x1 < cx ? 24 : -24), r.y0 + 18);
    ctx.closePath();
    ctx.fill();
  }

  // Main weathered snag silhouette with jagged splintered crown
  ctx.fillStyle = 'rgb(72,64,56)';
  ctx.beginPath();
  ctx.moveTo(cx - botHW - 12, h);
  ctx.lineTo(cx - topHW - 4, h * 0.34);
  ctx.lineTo(cx - topHW, crownY + 42);
  ctx.lineTo(cx - 18, crownY + 12);
  ctx.lineTo(cx - 4, crownY - 12);
  ctx.lineTo(cx + 14, crownY + 26);
  ctx.lineTo(cx + topHW - 6, crownY + 4);
  ctx.lineTo(cx + topHW + 8, crownY + 52);
  ctx.lineTo(cx + botHW + 14, h);
  ctx.closePath();
  ctx.fill();

  // Organic weathered dead-wood bark over trunk body
  paintOrganicBarkTrunk(ctx, cx, crownY + 44, h, topHW + 2, botHW + 8, snowy ? 7621 : 7607, {
    baseRgb: snowy ? [76, 72, 66] : [88, 76, 62],
    ridgeTint: [16, 14, 10],
    ridgeFreq: 4.8,
    verticalScale: 2.4,
    contrast: 1.28,
    baseMoss: snowy ? 0.0 : 0.16,
    palette: DEAD_WOOD_PALETTE,
  });

  // Broken side branch stub
  ctx.strokeStyle = 'rgb(78,68,58)';
  ctx.lineWidth = 22;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(cx + 18, h * 0.50);
  ctx.lineTo(cx + 88, h * 0.40);
  ctx.stroke();

  // Exposed pale splintered heartwood shards at broken top
  ctx.fillStyle = 'rgb(142,126,102)';
  ctx.beginPath();
  ctx.moveTo(cx - 26, crownY + 64);
  ctx.lineTo(cx - 12, crownY + 12);
  ctx.lineTo(cx - 4, crownY - 12);
  ctx.lineTo(cx + 10, crownY + 48);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgb(118,104,84)';
  ctx.beginPath();
  ctx.moveTo(cx + 8, crownY + 68);
  ctx.lineTo(cx + topHW - 6, crownY + 4);
  ctx.lineTo(cx + topHW + 6, crownY + 56);
  ctx.closePath();
  ctx.fill();

  // Vertical lightning split groove
  ctx.strokeStyle = 'rgb(34,28,22)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx + 2, crownY + 38);
  ctx.lineTo(cx - 4, h * 0.46);
  ctx.lineTo(cx + 8, h * 0.72);
  ctx.stroke();

  if (snowy) {
    // Snow caps resting naturally on jagged crown tips (NOT covering the whole snag!)
    const capPts: Array<[number, number, number, number]> = [
      [cx - 6, crownY - 6, 20, 12],
      [cx - 24, crownY + 26, 18, 11],
      [cx + topHW - 4, crownY + 10, 20, 12],
      [cx + 6, crownY + 42, 16, 10],
      [cx + 58, h * 0.39, 34, 11], // snow ridge along broken stub branch
    ];
    for (let i = 0; i < capPts.length; i++) {
      const [sx, sy, srx, sry] = capPts[i];
      ctx.fillStyle = 'rgb(126,142,162)';
      ctx.beginPath();
      ctx.ellipse(sx, sy + 6, srx, sry, -0.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pickSnowColor(0.35 + hash1D(i * 31, 7699) * 0.65);
      ctx.beginPath();
      ctx.ellipse(sx, sy, srx, sry, -0.1, 0, Math.PI * 2);
      ctx.fill();
    }
    // Crisp bark rime-frost speckles + root snow drifts
    for (let py = crownY + 48; py < h; py += 4) {
      const t = (py - crownY) / (h - crownY);
      const hw = topHW + (botHW + 10 - topHW) * t;
      for (let px = cx - hw; px <= cx + hw; px += 4) {
        const n = tileableNoise2D((px / w) * 6, (py / h) * 8, 6, 8, 7717);
        const hsh = hash2D(Math.floor(px / 4), Math.floor(py / 4), 7727);
        const rootDrift = t > 0.78 ? (t - 0.78) / 0.22 : 0;
        if ((n > 0.70 && hsh > 0.44 && t < 0.50) || (rootDrift > 0.14 && n + rootDrift * 0.46 > 0.70 && hsh > 0.36)) {
          ctx.fillStyle = pickSnowColor(n * 0.65 + hsh * 0.35);
          ctx.fillRect(px, py, 4, 4);
        }
      }
    }
  }

  return downsampleAlphaCutout(hi, outW, outH);
}

/**
 * Tileable 64x96 PS1/PS2 snow-crust & rime-frost detail overlay texture.
 * RGB carries crisp cool-white / ice-blue / slate shadow micro-clusters (never flat solid white).
 * Alpha carries organic snow-clump density so blades, petals, and bark furrows show through underneath.
 */
function buildSnowFrostOverlayTexture(): THREE.CanvasTexture {
  const outW = STANDARD_TEX_W; // 64
  const outH = STANDARD_TEX_H; // 96
  const { canvas, ctx } = makeCanvas(outW, outH);
  const img = ctx.createImageData(outW, outH);
  const d = img.data;
  for (let y = 0; y < outH; y++) {
    const v = y / outH;
    for (let x = 0; x < outW; x++) {
      const u = x / outW;
      const macro = tileableNoise2D(u * 4, v * 6, 4, 6, 8101);
      const clump = tileableNoise2D(u * 8, v * 12, 8, 12, 8123);
      const grit = tileableNoise2D(u * 16, v * 24, 16, 24, 8147);
      const speck = hash2D(x, y, 8161);

      // Layered cool PS1 snow value strictly capped below pure white (<= 212)
      const val = macro * 0.44 + clump * 0.34 + grit * 0.14 + speck * 0.08;
      let r: number;
      let g: number;
      let b: number;
      if (val > 0.66) {
        r = 204;
        g = 210;
        b = 216;
      } else if (val > 0.50) {
        r = 180;
        g = 192;
        b = 206;
      } else if (val > 0.36) {
        r = 152;
        g = 168;
        b = 188;
      } else {
        r = 124;
        g = 142;
        b = 166;
      }
      // Subtle pixel sparkle/crust grain
      const jitter = Math.round((speck - 0.5) * 14);
      const idx = (y * outW + x) * 4;
      d[idx] = Math.max(96, Math.min(212, r + jitter));
      d[idx + 1] = Math.max(112, Math.min(216, g + jitter));
      d[idx + 2] = Math.max(134, Math.min(224, b + jitter));
      // Alpha encodes snow clump thickness (rich patchy coverage, never a uniform veil)
      const aNorm = Math.max(0, Math.min(1, (macro * 0.52 + clump * 0.36 + grit * 0.12 - 0.22) * 1.65));
      d[idx + 3] = Math.round(aNorm * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true, { keepSize: true });
}

export function createFoliageTextures(): FoliageTextureSet {
  const coniferRaw = buildConiferTexture();
  const broadleafRaw = buildLeafCrown(128, 1701, false);
  const birchRaw = buildLeafCrown(128, 1801, true);
  const dwarfPineRaw = buildDwarfPineTexture();
  const pineRaw = buildPineTexture();
  const willowRaw = buildWillowTexture();
  const autumnBroadleafRaw = buildAutumnBroadleafTexture();
  const deadTreeRaw = buildDeadTreeTexture();
  const mtnSpruceNarrowRaw = buildMtnSpruceNarrowTexture(false);
  const mtnSpruceFullRaw = buildMtnSpruceFullTexture(false);
  const mtnFirRaw = buildMtnFirTexture(false);
  const mtnPineRaw = buildMtnPineTexture(false);
  const mtnSaplingRaw = buildMtnSaplingTexture(false);
  const mtnDeadConiferRaw = buildMtnDeadConiferTexture(false);
  const beechRaw = buildBeechTexture();
  const aspenRaw = buildAspenTexture();
  const mapleRaw = buildMapleTexture();
  const larchRaw = buildLarchTexture(false);
  const alderRaw = buildAlderTexture();
  const oldOakRaw = buildOldOakTexture();

  const coniferSnowRaw = buildConiferSnowTexture();
  const broadleafBareRaw = buildBareFrostedCrown(4701, false, false);
  const birchBareRaw = buildBareFrostedCrown(4801, true, false);
  const dwarfPineSnowRaw = buildDwarfPineSnowTexture();
  const pineSnowRaw = buildPineSnowTexture();
  const willowBareRaw = buildWillowBareTexture();
  const autumnBareRaw = buildBareFrostedCrown(4751, false, true);
  const deadTreeSnowRaw = buildDeadTreeSnowTexture();
  const mtnSpruceNarrowSnowRaw = buildMtnSpruceNarrowTexture(true);
  const mtnSpruceFullSnowRaw = buildMtnSpruceFullTexture(true);
  const mtnFirSnowRaw = buildMtnFirTexture(true);
  const mtnPineSnowRaw = buildMtnPineTexture(true);
  const mtnSaplingSnowRaw = buildMtnSaplingTexture(true);
  const mtnDeadConiferSnowRaw = buildMtnDeadConiferTexture(true);
  const beechBareRaw = buildSpeciesBareTexture({ outW: 128, outH: 128, topHalf: 10, botHalf: 22, crownStartFrac: 0.34, palette: BEECH_BARK_PALETTE, baseRgb: [108, 104, 98], seed: 9101 });
  const aspenBareRaw = buildSpeciesBareTexture({ outW: 96, outH: 224, topHalf: 6, botHalf: 15, crownStartFrac: 0.18, palette: ASPEN_BARK_PALETTE, baseRgb: [148, 146, 128], seed: 9127 });
  const mapleBareRaw = buildSpeciesBareTexture({ outW: 128, outH: 128, topHalf: 9, botHalf: 22, crownStartFrac: 0.36, palette: WOOD_PALETTE, baseRgb: [76, 56, 38], seed: 9151 });
  const larchSnowRaw = buildLarchTexture(true);
  const alderBareRaw = buildSpeciesBareTexture({ outW: 112, outH: 200, topHalf: 9, botHalf: 24, crownStartFrac: 0.30, palette: WILLOW_BARK_PALETTE, baseRgb: [58, 50, 38], seed: 9173 });
  const oldOakBareRaw = buildSpeciesBareTexture({ outW: 160, outH: 160, topHalf: 20, botHalf: 42, crownStartFrac: 0.40, palette: WOOD_PALETTE, baseRgb: [68, 48, 30], seed: 9199, wideSpreading: true });
  const medRaw = createMediterraneanFoliageRaw();
  const maquisBush = medRaw.maquisBush;
  const rosemary = medRaw.rosemary;
  const warmRaw = createWarmBiomeFoliageRaw();
  const goldenGrass = warmRaw.goldenGrass;
  const thornBush = warmRaw.thornBush;
  const termiteMound = warmRaw.termiteMound;
  const desertShrub = warmRaw.desertShrub;
  const tropicalFern = warmRaw.tropicalFern;
  const liana = warmRaw.liana;
  const oasisFlora = createOasisFloraTextures();
  const pomegranate = oasisFlora.pomegranate;
  const fig = oasisFlora.fig;
  const oleander = oasisFlora.oleander;
  const tamarisk = oasisFlora.tamarisk;
  const saltbush = oasisFlora.saltbush;
  const camelThorn = oasisFlora.camelThorn;
  const fallenFrond = oasisFlora.fallenFrond;
  const savannaRaw = createSavannaFoliageRaw();
  const redOatGrass = savannaRaw.redOatGrass;
  const elephantGrass = savannaRaw.elephantGrass;
  const bleachedBranch = savannaRaw.bleachedBranch;
  const graniteOutcrop = savannaRaw.graniteOutcrop;
  const savannaGroundVariants = savannaRaw.savannaGroundVariants;
  const regionalRaw = createRegionalFoliageRaw();

  const bush = buildBushTexture();
  const fern = buildFernTexture();
  const fernShade = buildFernShadeTexture();
  const grassTuft = buildGrassTuftTexture();
  const broadGrass = buildBroadGrassTexture();
  const tallGrass = buildTallGrassTexture();
  const wildflower = buildWildflowerTexture();
  const wildflowerCool = buildWildflowerCoolTexture();
  const dryTuft = buildDryTuftTexture();
  const stone = buildStoneTexture();
  const mushroom = buildMushroomTexture();
  const mushroomSingle = buildMushroomSingleTexture();
  const mushroomBrown = buildMushroomBrownTexture();
  const mushroomBrownSingle = buildMushroomBrownSingleTexture();
  const mushroomChanterelle = buildMushroomChanterelleTexture();
  const mushroomChanterelleSingle = buildMushroomChanterelleSingleTexture();
  const mushroomShelf = buildMushroomShelfTexture();
  const mushroomPale = buildMushroomPaleTexture();
  const mushroomFlat = buildMushroomFlatTexture();
  const mushroomHoney = buildMushroomHoneyTexture();
  const deadBranch = buildDeadBranchTexture();
  const woodlandMoss = buildWoodlandMossTexture();
  const leafLitter = buildLeafLitterTexture();
  const coniferLitter = buildConiferLitterTexture();
  const woodlandClover = buildWoodlandCloverTexture();
  const barkDebris = buildBarkDebrisTexture();
  const shoreReed = buildShoreReedTexture();
  const sedge = buildSedgeTexture();
  const juniper = buildJuniperTexture();
  const heather = buildHeatherTexture();
  const blueberry = buildBlueberryTexture();
  const alpineMoss = buildAlpineMossTexture();
  const lichenBoulder = buildLichenBoulderTexture();

  const snowBush = buildSnowBushTexture();
  const frostedGrass = buildFrostedGrassTexture();
  const frozenSeedHead = buildFrozenSeedHeadTexture();
  const hardyWhiteFlower = buildHardyWhiteFlowerTexture();
  const snowStone = buildSnowStoneTexture();
  const snowJuniper = buildSnowJuniperTexture();
  const stump = buildStumpTexture(false);
  const stumpSnow = buildStumpTexture(true);
  const stumpSnag = buildTallSnagStumpTexture(false);
  const stumpSnagSnow = buildTallSnagStumpTexture(true);
  const snowFrostOverlay = buildSnowFrostOverlayTexture();

  const coniferClumpRaw = buildClumpTexture('conifer');
  const broadleafClumpRaw = buildClumpTexture('broadleaf');
  const mixedClumpRaw = buildClumpTexture('mixed');
  const billboardAtlas = buildBillboardAtlasFromNearTextures(
    {
      [SPECIES_CONIFER]: coniferRaw,
      [SPECIES_BROADLEAF]: broadleafRaw,
      [SPECIES_BIRCH]: birchRaw,
      [SPECIES_DWARF_PINE]: dwarfPineRaw,
      [SPECIES_PINE]: pineRaw,
      [SPECIES_WILLOW]: willowRaw,
      [SPECIES_AUTUMN_BROADLEAF]: autumnBroadleafRaw,
      [SPECIES_DEAD_TREE]: deadTreeRaw,
      [SPECIES_MTN_SPRUCE_NARROW]: mtnSpruceNarrowRaw,
      [SPECIES_MTN_SPRUCE_FULL]: mtnSpruceFullRaw,
      [SPECIES_MTN_FIR]: mtnFirRaw,
      [SPECIES_MTN_PINE]: mtnPineRaw,
      [SPECIES_MTN_SAPLING]: mtnSaplingRaw,
      [SPECIES_MTN_DEAD_CONIFER]: mtnDeadConiferRaw,
      [SPECIES_BEECH]: beechRaw,
      [SPECIES_ASPEN]: aspenRaw,
      [SPECIES_MAPLE]: mapleRaw,
      [SPECIES_LARCH]: larchRaw,
      [SPECIES_ALDER]: alderRaw,
      [SPECIES_OLD_OAK]: oldOakRaw,
      [SPECIES_HOLM_OAK]: medRaw.holmOakRaw,
      [SPECIES_CORK_OAK]: medRaw.corkOakRaw,
      [SPECIES_ALEPPO_PINE]: medRaw.aleppoPineRaw,
      [SPECIES_UMBRELLA_PINE]: medRaw.umbrellaPineRaw,
      [SPECIES_CYPRESS]: medRaw.cypressRaw,
      [SPECIES_OLIVE_TREE]: warmRaw.oliveTreeRaw,
      [SPECIES_ORANGE_TREE]: warmRaw.orangeTreeRaw,
      [SPECIES_DATE_PALM]: warmRaw.datePalmRaw,
      [SPECIES_FAN_PALM]: warmRaw.fanPalmRaw,
      [SPECIES_ACACIA]: warmRaw.acaciaRaw,
      [SPECIES_BAOBAB]: warmRaw.baobabRaw,
      [SPECIES_CANOPY_TREE]: warmRaw.canopyTreeRaw,
      [SPECIES_JUNGLE_PALM]: warmRaw.junglePalmRaw,
      [SPECIES_WESTERN_HEMLOCK]: regionalRaw.westernHemlockRaw,
      [SPECIES_DOUGLAS_FIR]: regionalRaw.douglasFirRaw,
      [SPECIES_SITKA_SPRUCE]: regionalRaw.sitkaSpruceRaw,
      [SPECIES_WESTERN_REDCEDAR]: regionalRaw.westernRedcedarRaw,
      [SPECIES_RED_ALDER]: regionalRaw.redAlderRaw,
      [SPECIES_SIBERIAN_SPRUCE]: regionalRaw.siberianSpruceRaw,
    },
    {
      [SPECIES_CONIFER]: coniferSnowRaw,
      [SPECIES_BROADLEAF]: broadleafBareRaw,
      [SPECIES_BIRCH]: birchBareRaw,
      [SPECIES_DWARF_PINE]: dwarfPineSnowRaw,
      [SPECIES_PINE]: pineSnowRaw,
      [SPECIES_WILLOW]: willowBareRaw,
      [SPECIES_AUTUMN_BROADLEAF]: autumnBareRaw,
      [SPECIES_DEAD_TREE]: deadTreeSnowRaw,
      [SPECIES_MTN_SPRUCE_NARROW]: mtnSpruceNarrowSnowRaw,
      [SPECIES_MTN_SPRUCE_FULL]: mtnSpruceFullSnowRaw,
      [SPECIES_MTN_FIR]: mtnFirSnowRaw,
      [SPECIES_MTN_PINE]: mtnPineSnowRaw,
      [SPECIES_MTN_SAPLING]: mtnSaplingSnowRaw,
      [SPECIES_MTN_DEAD_CONIFER]: mtnDeadConiferSnowRaw,
      [SPECIES_BEECH]: beechBareRaw,
      [SPECIES_ASPEN]: aspenBareRaw,
      [SPECIES_MAPLE]: mapleBareRaw,
      [SPECIES_LARCH]: larchSnowRaw,
      [SPECIES_ALDER]: alderBareRaw,
      [SPECIES_OLD_OAK]: oldOakBareRaw,
      [SPECIES_HOLM_OAK]: medRaw.holmOakSnowRaw,
      [SPECIES_CORK_OAK]: medRaw.corkOakSnowRaw,
      [SPECIES_ALEPPO_PINE]: medRaw.aleppoPineSnowRaw,
      [SPECIES_UMBRELLA_PINE]: medRaw.umbrellaPineSnowRaw,
      [SPECIES_CYPRESS]: medRaw.cypressSnowRaw,
      [SPECIES_OLIVE_TREE]: warmRaw.oliveTreeSnowRaw,
      [SPECIES_ORANGE_TREE]: warmRaw.orangeTreeSnowRaw,
      [SPECIES_DATE_PALM]: warmRaw.datePalmSnowRaw,
      [SPECIES_FAN_PALM]: warmRaw.fanPalmSnowRaw,
      [SPECIES_ACACIA]: warmRaw.acaciaSnowRaw,
      [SPECIES_BAOBAB]: warmRaw.baobabSnowRaw,
      [SPECIES_CANOPY_TREE]: warmRaw.canopyTreeSnowRaw,
      [SPECIES_JUNGLE_PALM]: warmRaw.junglePalmSnowRaw,
      [SPECIES_WESTERN_HEMLOCK]: regionalRaw.westernHemlockSnowRaw,
      [SPECIES_DOUGLAS_FIR]: regionalRaw.douglasFirSnowRaw,
      [SPECIES_SITKA_SPRUCE]: regionalRaw.sitkaSpruceSnowRaw,
      [SPECIES_WESTERN_REDCEDAR]: regionalRaw.westernRedcedarSnowRaw,
      [SPECIES_RED_ALDER]: regionalRaw.redAlderBareRaw,
      [SPECIES_SIBERIAN_SPRUCE]: regionalRaw.siberianSpruceSnowRaw,
    },
  );
  const impostorAtlas = buildImpostorAtlasTexture();

  const toMipTree = (
    src: THREE.CanvasTexture,
    mipContrastSoften: number,
    targetW = TREE_TEX_W,
    targetH = TREE_TEX_H,
  ): THREE.Texture => {
    // Full-frame nearest resample keeps tree height & UV framing 1:1 with 0.1.1 speciesWidthRatio
    // (padding square broadleafs inside 128x256 would shrink them to half height on screen)
    const stdCanvas = resampleCanvasNearest(src.image as HTMLCanvasElement, targetW, targetH);
    const tex = makeMipmappedTextureFromCanvas(stdCanvas, {
      alphaTest: 0.45,
      maxLevels: 6,
      dilatePasses: 3,
      mipContrastSoften,
      repeat: false,
      isColor: true,
    });
    src.dispose();
    return tex;
  };

  const conifer = toMipTree(coniferRaw, 0.16);
  const broadleaf = toMipTree(broadleafRaw, 0.14);
  const birch = toMipTree(birchRaw, 0.14);
  const dwarfPine = toMipTree(dwarfPineRaw, 0.16);
  const pine = toMipTree(pineRaw, 0.16);
  const willow = toMipTree(willowRaw, 0.14);
  const autumnBroadleaf = toMipTree(autumnBroadleafRaw, 0.14);
  const deadTree = toMipTree(deadTreeRaw, 0.18);
  const mtnSpruceNarrow = toMipTree(mtnSpruceNarrowRaw, 0.16);
  const mtnSpruceFull = toMipTree(mtnSpruceFullRaw, 0.16);
  const mtnFir = toMipTree(mtnFirRaw, 0.16);
  const mtnPine = toMipTree(mtnPineRaw, 0.16);
  const mtnSapling = toMipTree(mtnSaplingRaw, 0.16);
  const mtnDeadConifer = toMipTree(mtnDeadConiferRaw, 0.18);
  const beech = toMipTree(beechRaw, 0.14);
  const aspen = toMipTree(aspenRaw, 0.14);
  const maple = toMipTree(mapleRaw, 0.14);
  const larch = toMipTree(larchRaw, 0.16);
  const alder = toMipTree(alderRaw, 0.14);
  const oldOak = toMipTree(oldOakRaw, 0.16);
  const holmOak = toMipTree(medRaw.holmOakRaw, 0.16);
  const corkOak = toMipTree(medRaw.corkOakRaw, 0.16);
  const aleppoPine = toMipTree(medRaw.aleppoPineRaw, 0.16);
  const umbrellaPine = toMipTree(medRaw.umbrellaPineRaw, 0.16);
  const cypress = toMipTree(medRaw.cypressRaw, 0.16);
  const oliveTree = toMipTree(warmRaw.oliveTreeRaw, 0.16);
  const orangeTree = toMipTree(warmRaw.orangeTreeRaw, 0.14);
  const datePalm = toMipTree(warmRaw.datePalmRaw, 0.16);
  const datePalmAutumn = toMipTree(warmRaw.datePalmAutumnRaw, 0.16);
  const fanPalm = toMipTree(warmRaw.fanPalmRaw, 0.16);
  const acacia = toMipTree(warmRaw.acaciaRaw, 0.16);
  const baobab = toMipTree(warmRaw.baobabRaw, 0.16);
  const canopyTree = toMipTree(warmRaw.canopyTreeRaw, 0.14);
  const junglePalm = toMipTree(warmRaw.junglePalmRaw, 0.16);
  const westernHemlock = toMipTree(regionalRaw.westernHemlockRaw, 0.16);
  const douglasFir = toMipTree(regionalRaw.douglasFirRaw, 0.16);
  const sitkaSpruce = toMipTree(regionalRaw.sitkaSpruceRaw, 0.16);
  const westernRedcedar = toMipTree(regionalRaw.westernRedcedarRaw, 0.16);
  const redAlder = toMipTree(regionalRaw.redAlderRaw, 0.14);
  const siberianSpruce = toMipTree(regionalRaw.siberianSpruceRaw, 0.16);

  const coniferSnow = toMipTree(coniferSnowRaw, 0.22);
  const broadleafBare = toMipTree(broadleafBareRaw, 0.22);
  const birchBare = toMipTree(birchBareRaw, 0.22);
  const dwarfPineSnow = toMipTree(dwarfPineSnowRaw, 0.22);
  const pineSnow = toMipTree(pineSnowRaw, 0.22);
  const willowBare = toMipTree(willowBareRaw, 0.22);
  const autumnBare = toMipTree(autumnBareRaw, 0.22);
  const deadTreeSnow = toMipTree(deadTreeSnowRaw, 0.22);
  const mtnSpruceNarrowSnow = toMipTree(mtnSpruceNarrowSnowRaw, 0.22);
  const mtnSpruceFullSnow = toMipTree(mtnSpruceFullSnowRaw, 0.22);
  const mtnFirSnow = toMipTree(mtnFirSnowRaw, 0.22);
  const mtnPineSnow = toMipTree(mtnPineSnowRaw, 0.22);
  const mtnSaplingSnow = toMipTree(mtnSaplingSnowRaw, 0.22);
  const mtnDeadConiferSnow = toMipTree(mtnDeadConiferSnowRaw, 0.22);
  const beechBare = toMipTree(beechBareRaw, 0.22);
  const aspenBare = toMipTree(aspenBareRaw, 0.22);
  const mapleBare = toMipTree(mapleBareRaw, 0.22);
  const larchSnow = toMipTree(larchSnowRaw, 0.22);
  const alderBare = toMipTree(alderBareRaw, 0.22);
  const oldOakBare = toMipTree(oldOakBareRaw, 0.22);
  const holmOakSnow = toMipTree(medRaw.holmOakSnowRaw, 0.22);
  const corkOakSnow = toMipTree(medRaw.corkOakSnowRaw, 0.22);
  const aleppoPineSnow = toMipTree(medRaw.aleppoPineSnowRaw, 0.22);
  const umbrellaPineSnow = toMipTree(medRaw.umbrellaPineSnowRaw, 0.22);
  const cypressSnow = toMipTree(medRaw.cypressSnowRaw, 0.22);
  const oliveTreeSnow = toMipTree(warmRaw.oliveTreeSnowRaw, 0.22);
  const orangeTreeSnow = toMipTree(warmRaw.orangeTreeSnowRaw, 0.22);
  const datePalmSnow = toMipTree(warmRaw.datePalmSnowRaw, 0.22);
  const fanPalmSnow = toMipTree(warmRaw.fanPalmSnowRaw, 0.22);
  const acaciaSnow = toMipTree(warmRaw.acaciaSnowRaw, 0.22);
  const baobabSnow = toMipTree(warmRaw.baobabSnowRaw, 0.22);
  const canopyTreeSnow = toMipTree(warmRaw.canopyTreeSnowRaw, 0.22);
  const junglePalmSnow = toMipTree(warmRaw.junglePalmSnowRaw, 0.22);
  const westernHemlockSnow = toMipTree(regionalRaw.westernHemlockSnowRaw, 0.22);
  const douglasFirSnow = toMipTree(regionalRaw.douglasFirSnowRaw, 0.22);
  const sitkaSpruceSnow = toMipTree(regionalRaw.sitkaSpruceSnowRaw, 0.22);
  const westernRedcedarSnow = toMipTree(regionalRaw.westernRedcedarSnowRaw, 0.22);
  const redAlderBare = toMipTree(regionalRaw.redAlderBareRaw, 0.22);
  const siberianSpruceSnow = toMipTree(regionalRaw.siberianSpruceSnowRaw, 0.22);
  const whistlingThorn = toMipTree(savannaRaw.whistlingThornRaw, 0.14);
  const candelabraEuphorbia = toMipTree(savannaRaw.candelabraEuphorbiaRaw, 0.16);
  const sausageTree = toMipTree(savannaRaw.sausageTreeRaw, 0.14);
  const feverTree = toMipTree(savannaRaw.feverTreeRaw, 0.14);
  const whistlingThornSnow = toMipTree(savannaRaw.whistlingThornSnowRaw, 0.22);
  const candelabraEuphorbiaSnow = toMipTree(savannaRaw.candelabraEuphorbiaSnowRaw, 0.22);
  const sausageTreeSnow = toMipTree(savannaRaw.sausageTreeSnowRaw, 0.22);
  const feverTreeSnow = toMipTree(savannaRaw.feverTreeSnowRaw, 0.22);

  const coniferClump = toMipTree(coniferClumpRaw, 0.26, CLUMP_TEX_W, CLUMP_TEX_H);
  const broadleafClump = toMipTree(broadleafClumpRaw, 0.26, CLUMP_TEX_W, CLUMP_TEX_H);
  const mixedClump = toMipTree(mixedClumpRaw, 0.26, CLUMP_TEX_W, CLUMP_TEX_H);

  return {
    conifer,
    broadleaf,
    birch,
    dwarfPine,
    pine,
    willow,
    autumnBroadleaf,
    deadTree,
    mtnSpruceNarrow,
    mtnSpruceFull,
    mtnFir,
    mtnPine,
    mtnSapling,
    mtnDeadConifer,
    beech,
    aspen,
    maple,
    larch,
    alder,
    oldOak,
    holmOak,
    corkOak,
    aleppoPine,
    umbrellaPine,
    cypress,
    oliveTree,
    orangeTree,
    datePalm,
    datePalmAutumn,
    fanPalm,
    acacia,
    baobab,
    canopyTree,
    junglePalm,
    westernHemlock,
    douglasFir,
    sitkaSpruce,
    westernRedcedar,
    redAlder,
    siberianSpruce,
    coniferSnow,
    broadleafBare,
    birchBare,
    dwarfPineSnow,
    pineSnow,
    willowBare,
    autumnBare,
    deadTreeSnow,
    mtnSpruceNarrowSnow,
    mtnSpruceFullSnow,
    mtnFirSnow,
    mtnPineSnow,
    mtnSaplingSnow,
    mtnDeadConiferSnow,
    beechBare,
    aspenBare,
    mapleBare,
    larchSnow,
    alderBare,
    oldOakBare,
    holmOakSnow,
    corkOakSnow,
    aleppoPineSnow,
    umbrellaPineSnow,
    cypressSnow,
    oliveTreeSnow,
    orangeTreeSnow,
    datePalmSnow,
    fanPalmSnow,
    acaciaSnow,
    baobabSnow,
    canopyTreeSnow,
    junglePalmSnow,
    westernHemlockSnow,
    douglasFirSnow,
    sitkaSpruceSnow,
    westernRedcedarSnow,
    redAlderBare,
    siberianSpruceSnow,
    bush,
    maquisBush,
    rosemary,
    goldenGrass,
    thornBush,
    termiteMound,
    desertShrub,
    whistlingThorn,
    candelabraEuphorbia,
    sausageTree,
    feverTree,
    whistlingThornSnow,
    candelabraEuphorbiaSnow,
    sausageTreeSnow,
    feverTreeSnow,
    redOatGrass,
    elephantGrass,
    bleachedBranch,
    graniteOutcrop,
    savannaGroundVariants,
    pomegranate,
    fig,
    oleander,
    tamarisk,
    saltbush,
    camelThorn,
    fallenFrond,
    tropicalFern,
    liana,
    fern,
    fernShade,
    grassTuft,
    broadGrass,
    tallGrass,
    wildflower,
    wildflowerCool,
    dryTuft,
    stone,
    mushroom,
    mushroomSingle,
    mushroomBrown,
    mushroomBrownSingle,
    mushroomChanterelle,
    mushroomChanterelleSingle,
    mushroomShelf,
    mushroomPale,
    mushroomFlat,
    mushroomHoney,
    deadBranch,
    woodlandMoss,
    leafLitter,
    coniferLitter,
    woodlandClover,
    barkDebris,
    shoreReed,
    sedge,
    juniper,
    heather,
    blueberry,
    alpineMoss,
    lichenBoulder,
    snowBush,
    frostedGrass,
    frozenSeedHead,
    hardyWhiteFlower,
    snowStone,
    snowJuniper,
    stump,
    stumpSnow,
    stumpSnag,
    stumpSnagSnow,
    snowFrostOverlay,
    coniferClump,
    broadleafClump,
    mixedClump,
    billboardAtlas,
    impostorAtlas,
    dispose: () => {
      conifer.dispose();
      broadleaf.dispose();
      birch.dispose();
      dwarfPine.dispose();
      pine.dispose();
      willow.dispose();
      autumnBroadleaf.dispose();
      deadTree.dispose();
      mtnSpruceNarrow.dispose();
      mtnSpruceFull.dispose();
      mtnFir.dispose();
      mtnPine.dispose();
      mtnSapling.dispose();
      mtnDeadConifer.dispose();
      beech.dispose();
      aspen.dispose();
      maple.dispose();
      larch.dispose();
      alder.dispose();
      oldOak.dispose();
      holmOak.dispose();
      corkOak.dispose();
      aleppoPine.dispose();
      umbrellaPine.dispose();
      cypress.dispose();
      oliveTree.dispose();
      orangeTree.dispose();
      datePalm.dispose();
      fanPalm.dispose();
      acacia.dispose();
      baobab.dispose();
      canopyTree.dispose();
      junglePalm.dispose();
      westernHemlock.dispose();
      douglasFir.dispose();
      sitkaSpruce.dispose();
      westernRedcedar.dispose();
      redAlder.dispose();
      siberianSpruce.dispose();
      coniferSnow.dispose();
      broadleafBare.dispose();
      birchBare.dispose();
      dwarfPineSnow.dispose();
      pineSnow.dispose();
      willowBare.dispose();
      autumnBare.dispose();
      deadTreeSnow.dispose();
      mtnSpruceNarrowSnow.dispose();
      mtnSpruceFullSnow.dispose();
      mtnFirSnow.dispose();
      mtnPineSnow.dispose();
      mtnSaplingSnow.dispose();
      mtnDeadConiferSnow.dispose();
      beechBare.dispose();
      aspenBare.dispose();
      mapleBare.dispose();
      larchSnow.dispose();
      alderBare.dispose();
      oldOakBare.dispose();
      holmOakSnow.dispose();
      corkOakSnow.dispose();
      aleppoPineSnow.dispose();
      umbrellaPineSnow.dispose();
      cypressSnow.dispose();
      oliveTreeSnow.dispose();
      orangeTreeSnow.dispose();
      datePalmSnow.dispose();
      fanPalmSnow.dispose();
      acaciaSnow.dispose();
      baobabSnow.dispose();
      canopyTreeSnow.dispose();
      junglePalmSnow.dispose();
      westernHemlockSnow.dispose();
      douglasFirSnow.dispose();
      sitkaSpruceSnow.dispose();
      westernRedcedarSnow.dispose();
      redAlderBare.dispose();
      siberianSpruceSnow.dispose();
      bush.dispose();
      maquisBush.dispose();
      rosemary.dispose();
      goldenGrass.dispose();
      thornBush.dispose();
      termiteMound.dispose();
      desertShrub.dispose();
      whistlingThorn.dispose();
      candelabraEuphorbia.dispose();
      sausageTree.dispose();
      feverTree.dispose();
      whistlingThornSnow.dispose();
      candelabraEuphorbiaSnow.dispose();
      sausageTreeSnow.dispose();
      feverTreeSnow.dispose();
      redOatGrass.dispose();
      elephantGrass.dispose();
      bleachedBranch.dispose();
      graniteOutcrop.dispose();
      savannaGroundVariants.dispose();
      pomegranate.dispose();
      fig.dispose();
      oleander.dispose();
      tamarisk.dispose();
      saltbush.dispose();
      camelThorn.dispose();
      fallenFrond.dispose();
      tropicalFern.dispose();
      liana.dispose();
      datePalmAutumn.dispose();
      fern.dispose();
      fernShade.dispose();
      grassTuft.dispose();
      broadGrass.dispose();
      tallGrass.dispose();
      wildflower.dispose();
      wildflowerCool.dispose();
      dryTuft.dispose();
      stone.dispose();
      mushroom.dispose();
      mushroomSingle.dispose();
      mushroomBrown.dispose();
      mushroomBrownSingle.dispose();
      mushroomChanterelle.dispose();
      mushroomChanterelleSingle.dispose();
      mushroomShelf.dispose();
      mushroomPale.dispose();
      mushroomFlat.dispose();
      mushroomHoney.dispose();
      deadBranch.dispose();
      woodlandMoss.dispose();
      leafLitter.dispose();
      coniferLitter.dispose();
      woodlandClover.dispose();
      barkDebris.dispose();
      shoreReed.dispose();
      sedge.dispose();
      juniper.dispose();
      heather.dispose();
      blueberry.dispose();
      alpineMoss.dispose();
      lichenBoulder.dispose();
      snowBush.dispose();
      frostedGrass.dispose();
      frozenSeedHead.dispose();
      hardyWhiteFlower.dispose();
      snowStone.dispose();
      snowJuniper.dispose();
      stump.dispose();
      stumpSnow.dispose();
      stumpSnag.dispose();
      stumpSnagSnow.dispose();
      snowFrostOverlay.dispose();
      coniferClump.dispose();
      broadleafClump.dispose();
      mixedClump.dispose();
      billboardAtlas.dispose();
      impostorAtlas.dispose();
    },
  };
}
