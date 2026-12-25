/**
 * Procedural PS1/PS2-style foliage & undergrowth textures for Mediterranean scrub/woodland.
 *
 * Painted at 4x resolution, nearest-downscaled, and alpha-cut at 50% (alpha strictly 0 or 255),
 * matching the MediEvil / Mu Online dark desaturated procedural style in ./foliage.ts.
 *
 * Trees (with frosted/snowy variants for high-altitude cold overrides):
 *  - Holm oak (Quercus ilex)         — dense rounded dark evergreen dome
 *  - Cork oak (Quercus suber)        — spreading gnarled crown + thick ridged ochre-grey cork bark
 *  - Aleppo pine (Pinus halepensis)  — airy pale-bark Mediterranean pine with tufted crowns
 *  - Umbrella pine (Pinus pinea)     — tall straight reddish trunk + flat dome stone-pine canopy
 *  - Cypress (Cupressus sempervirens)— tall narrow columnar dark flame silhouette
 *
 * Undergrowth:
 *  - maquisBush — evergreen sage-olive Mediterranean garrigue/maquis shrub
 *  - rosemary   — woody upright stems with grey-green needle clusters and subtle pale violet blooms
 */

import * as THREE from 'three';
import { hash1D } from '../core/noise';
import { type RGB } from '../style/palettes';
import { makeCanvas } from './texUtils';
import {
  downscaleAlphaCut,
  paintOrganicBarkTrunk,
  PINE_BARK_PALETTE,
  snapshotBarkLayer,
} from './foliage';

/** Distinctive thick, spongy, ridged ochre-grey cork bark palette. */
const CORK_BARK_PALETTE: ReadonlyArray<RGB> = [
  [36, 28, 22],
  [60, 46, 34],
  [88, 66, 46],
  [116, 86, 58],
  [138, 104, 70],
  [96, 80, 62],
  [70, 58, 44],
];

/** Pale silvery-grey bark of Aleppo pine. */
const ALEPPO_BARK_PALETTE: ReadonlyArray<RGB> = [
  [44, 40, 36],
  [68, 62, 54],
  [98, 90, 78],
  [124, 114, 100],
  [148, 136, 120],
  [82, 74, 62],
];

/** Dark greyish-brown holm oak / cypress bark. */
const HOLM_BARK_PALETTE: ReadonlyArray<RGB> = [
  [30, 26, 22],
  [46, 40, 34],
  [64, 56, 46],
  [82, 72, 60],
  [96, 86, 72],
  [54, 48, 40],
];

/** Mediterranean evergreen olive-sage foliage palette for alpha-cut downscaling. */
const MED_FOLIAGE_PALETTE: ReadonlyArray<RGB> = [
  [22, 32, 20],
  [32, 46, 28],
  [42, 58, 34],
  [54, 72, 40],
  [68, 86, 48],
  [82, 98, 56],
  [98, 112, 68],
  [114, 124, 82],
  [50, 66, 44],
  [66, 84, 58],
  [86, 100, 74],
  [104, 116, 92],
  [132, 138, 102], // dry sunlit tip
  [158, 168, 178], // frost/snow rim
  [184, 192, 202], // snow cap
];

function paintLeafCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  count: number,
  seed: number,
  colorFn: (roll: number, ny: number) => string,
  leafRx = 14,
  leafRy = 10,
): void {
  for (let i = 0; i < count; i++) {
    const a = hash1D(i * 31, seed + 11) * Math.PI * 2;
    const d = Math.pow(hash1D(i * 47, seed + 23), 0.60);
    const x = cx + Math.cos(a) * d * rx;
    const y = cy + Math.sin(a) * d * ry;
    const roll = hash1D(i * 19, seed + 37);
    const ny = (y - (cy - ry)) / Math.max(1, ry * 2);
    ctx.fillStyle = colorFn(roll, ny);
    ctx.beginPath();
    ctx.ellipse(x, y, leafRx * (0.72 + roll * 0.62), leafRy * (0.72 + roll * 0.56), a * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Holm oak: stout dark furrowed trunk + dense rounded dark olive-green evergreen dome. */
function buildHolmOakTexture(snowy: boolean): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.42, h, 14, 30, 12101, {
    baseRgb: [58, 52, 42],
    ridgeTint: [10, 8, 6],
    ridgeFreq: 5.5,
    verticalScale: 2.2,
    contrast: 1.24,
    palette: HOLM_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Inner stout boughs
  ctx.strokeStyle = 'rgb(44,38,32)';
  ctx.lineCap = 'round';
  for (const [bx, by, lw] of [
    [cx - 90, h * 0.44, 15],
    [cx + 84, h * 0.42, 14],
    [cx - 48, h * 0.28, 12],
    [cx + 52, h * 0.26, 12],
  ] as const) {
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.56);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }

  const lobes: Array<[number, number, number, number, number]> = [
    [0.50, 0.36, 0.34, 0.25, 110],
    [0.27, 0.42, 0.19, 0.17, 56],
    [0.73, 0.41, 0.20, 0.18, 56],
    [0.37, 0.22, 0.18, 0.14, 48],
    [0.63, 0.23, 0.18, 0.14, 48],
    [0.50, 0.18, 0.17, 0.11, 40],
  ];
  for (let i = 0; i < lobes.length; i++) {
    const [fx, fy, frx, fry, cnt] = lobes[i];
    paintLeafCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      12140 + i * 71,
      (roll, ny) => {
        if (snowy && ny < 0.46 && roll > 0.42) {
          return roll > 0.72 ? 'rgb(184,192,202)' : 'rgb(158,168,178)';
        }
        const shade = roll - ny * 0.22;
        if (shade > 0.74) return 'rgb(82,98,56)';
        if (shade > 0.46) return 'rgb(54,72,40)';
        if (shade > 0.22) return 'rgb(36,52,30)';
        return 'rgb(22,32,20)';
      },
      16,
      12,
    );
  }
  return downscaleAlphaCut(hi, out, out, false, true, HOLM_BARK_PALETTE, barkSnap, MED_FOLIAGE_PALETTE);
}

/** Cork oak: wide gnarled trunk with unmistakable thick ridged ochre cork bark + airy spreading crown. */
function buildCorkOakTexture(snowy: boolean): THREE.CanvasTexture {
  const out = 136;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.42, h, 20, 38, 12211, {
    baseRgb: [106, 78, 52],
    ridgeTint: [22, 16, 10],
    ridgeFreq: 4.8,
    verticalScale: 2.5,
    contrast: 1.42,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.1) * 18 - 8,
    palette: CORK_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Spreading crooked cork-oak limbs
  ctx.lineCap = 'round';
  const limbs: Array<[number, number, number, number, number]> = [
    [cx - 8, h * 0.56, cx - 140, h * 0.34, 18],
    [cx + 6, h * 0.54, cx + 148, h * 0.36, 18],
    [cx - 4, h * 0.48, cx - 78, h * 0.20, 14],
    [cx + 4, h * 0.48, cx + 92, h * 0.22, 14],
    [cx - 110, h * 0.38, cx - 178, h * 0.28, 10],
    [cx + 116, h * 0.39, cx + 184, h * 0.30, 10],
  ];
  for (const [x0, y0, x1, y1, lw] of limbs) {
    ctx.strokeStyle = 'rgb(74,56,40)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + 16, x1, y1);
    ctx.stroke();
  }

  // Distinctly sunlit warm olive-sage pads with air gaps between boughs
  const pads: Array<[number, number, number, number, number]> = [
    [0.21, 0.31, 0.16, 0.12, 54],
    [0.42, 0.19, 0.17, 0.12, 60],
    [0.64, 0.20, 0.17, 0.12, 60],
    [0.80, 0.32, 0.15, 0.12, 52],
    [0.34, 0.38, 0.14, 0.10, 44],
    [0.66, 0.37, 0.14, 0.10, 44],
    [0.51, 0.28, 0.15, 0.11, 46],
  ];
  for (let i = 0; i < pads.length; i++) {
    const [fx, fy, frx, fry, cnt] = pads[i];
    paintLeafCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      12260 + i * 59,
      (roll, ny) => {
        if (snowy && ny < 0.48 && roll > 0.45) {
          return roll > 0.74 ? 'rgb(184,192,202)' : 'rgb(158,168,178)';
        }
        const shade = roll - ny * 0.18;
        if (shade > 0.76) return 'rgb(114,124,82)';
        if (shade > 0.48) return 'rgb(86,100,74)';
        if (shade > 0.24) return 'rgb(54,72,40)';
        return 'rgb(32,46,28)';
      },
      15,
      11,
    );
  }
  return downscaleAlphaCut(hi, out, out, false, true, CORK_BARK_PALETTE, barkSnap, MED_FOLIAGE_PALETTE);
}

/** Aleppo pine: pale silvery-grey slightly sinuous trunk + airy tufted bright Mediterranean pine clusters. */
function buildAleppoPineTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 120;
  const outH = 200;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.22, h, 8, 22, 12301, {
    baseRgb: [118, 108, 94],
    ridgeTint: [18, 14, 10],
    ridgeFreq: 4.4,
    verticalScale: 2.3,
    contrast: 1.18,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.6 + 0.4) * 26,
    palette: ALEPPO_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Ascending crooked pale-grey branches
  ctx.lineCap = 'round';
  const tufts: Array<[number, number, number, number, number]> = [
    [0.50, 0.13, 0.22, 0.08, 62],
    [0.29, 0.21, 0.19, 0.075, 52],
    [0.72, 0.20, 0.20, 0.075, 52],
    [0.20, 0.34, 0.16, 0.068, 44],
    [0.79, 0.33, 0.17, 0.068, 44],
    [0.44, 0.30, 0.18, 0.07, 46],
    [0.60, 0.42, 0.16, 0.062, 38],
    [0.34, 0.46, 0.14, 0.058, 34],
  ];
  for (let i = 0; i < tufts.length; i++) {
    const [fx, fy] = tufts[i];
    ctx.strokeStyle = 'rgb(102,92,80)';
    ctx.lineWidth = i < 3 ? 11 : 8;
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(fy * Math.PI * 1.6 + 0.4) * 26, Math.min(h * 0.68, fy * h + 85));
    ctx.quadraticCurveTo(cx + (fx - 0.5) * w * 0.45, fy * h + 38, fx * w, fy * h);
    ctx.stroke();
  }
  for (let i = 0; i < tufts.length; i++) {
    const [fx, fy, frx, fry, cnt] = tufts[i];
    paintLeafCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      12360 + i * 67,
      (roll, ny) => {
        if (snowy && ny < 0.48 && roll > 0.38) {
          return roll > 0.70 ? 'rgb(184,192,202)' : 'rgb(158,168,178)';
        }
        const shade = roll - ny * 0.22;
        if (shade > 0.72) return 'rgb(114,124,82)';
        if (shade > 0.44) return 'rgb(82,98,56)';
        if (shade > 0.20) return 'rgb(54,72,40)';
        return 'rgb(32,46,28)';
      },
      14,
      8,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, ALEPPO_BARK_PALETTE, barkSnap, MED_FOLIAGE_PALETTE);
}

/** Umbrella (stone) pine: tall straight reddish trunk + iconic broad flat-dome parasol canopy. */
function buildUmbrellaPineTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 144;
  const outH = 200;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.34, h, 12, 26, 12401, {
    baseRgb: [108, 70, 44],
    ridgeTint: [18, 12, 6],
    ridgeFreq: 4.2,
    verticalScale: 2.0,
    contrast: 1.32,
    palette: PINE_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Iconic radial umbrella struts visible just beneath the parasol crown
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgb(76,48,30)';
  for (const dx of [-185, -120, -52, 54, 124, 188]) {
    ctx.lineWidth = Math.abs(dx) > 150 ? 9 : 13;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.44);
    ctx.quadraticCurveTo(cx + dx * 0.52, h * 0.33, cx + dx, h * 0.24);
    ctx.stroke();
  }

  // Broad flat-topped parasol dome made of dense needle puffs
  const dome: Array<[number, number, number, number, number]> = [
    [0.50, 0.16, 0.42, 0.088, 160],
    [0.24, 0.22, 0.21, 0.072, 74],
    [0.76, 0.22, 0.21, 0.072, 74],
    [0.50, 0.24, 0.30, 0.068, 86],
    [0.37, 0.12, 0.22, 0.06, 56],
    [0.63, 0.12, 0.22, 0.06, 56],
  ];
  for (let i = 0; i < dome.length; i++) {
    const [fx, fy, frx, fry, cnt] = dome[i];
    paintLeafCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      12470 + i * 53,
      (roll, ny) => {
        if (snowy && ny < 0.46 && roll > 0.36) {
          return roll > 0.68 ? 'rgb(184,192,202)' : 'rgb(158,168,178)';
        }
        const shade = roll - ny * 0.26;
        if (shade > 0.72) return 'rgb(82,98,56)';
        if (shade > 0.42) return 'rgb(54,72,40)';
        if (shade > 0.18) return 'rgb(32,46,28)';
        return 'rgb(22,32,20)';
      },
      15,
      9,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, PINE_BARK_PALETTE, barkSnap, MED_FOLIAGE_PALETTE);
}

/** Mediterranean cypress: tall, narrow, flame-shaped columnar dark evergreen silhouette. */
function buildCypressTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 64;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Short visible trunk base
  paintOrganicBarkTrunk(ctx, cx, h * 0.72, h, 8, 13, 12501, {
    baseRgb: [58, 48, 38],
    ridgeTint: [10, 8, 6],
    ridgeFreq: 4.0,
    verticalScale: 2.0,
    contrast: 1.2,
    palette: HOLM_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Flame-like narrow silhouette built from overlapping vertical scale-leaf tufts
  const layers = 44;
  for (let i = 0; i < layers; i++) {
    const f = i / (layers - 1); // 0 top .. 1 bottom of crown
    const y = h * (0.04 + f * 0.80);
    // Classic narrow spindle profile, tapering sharp at top, rounded just above base
    const env = Math.sin(Math.pow(f, 0.72) * Math.PI * 0.96);
    const halfW = w * (0.04 + env * 0.34);
    const count = 8 + Math.round(env * 10);
    for (let k = 0; k < count; k++) {
      const r1 = hash1D(i * 43 + k * 17, 12527);
      const r2 = hash1D(i * 29 + k * 31, 12541);
      const x = cx + (r1 * 2 - 1) * halfW;
      const py = y + (r2 - 0.5) * 18;
      const edgeBright = Math.abs(r1 * 2 - 1) * 0.25;
      if (snowy && r2 > 0.62 && (f < 0.45 || Math.abs(r1 * 2 - 1) > 0.55)) {
        ctx.fillStyle = r1 > 0.5 ? 'rgb(184,192,202)' : 'rgb(158,168,178)';
      } else {
        const shade = r2 + edgeBright - (1 - Math.abs(r1 * 2 - 1)) * 0.14;
        ctx.fillStyle =
          shade > 0.78 ? 'rgb(68,86,48)' :
          shade > 0.50 ? 'rgb(42,58,34)' :
          shade > 0.24 ? 'rgb(32,46,28)' : 'rgb(22,32,20)';
      }
      ctx.beginPath();
      ctx.ellipse(x, py, 8 + r1 * 6, 16 + r2 * 10, (r1 - 0.5) * 0.28, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH, false, true, HOLM_BARK_PALETTE, barkSnap, MED_FOLIAGE_PALETTE);
}

/** Maquis bush: low dense evergreen Mediterranean scrub with dusty olive-sage leaves. */
function buildMaquisBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Woody basal twigs anchoring bush firmly to ground
  ctx.strokeStyle = 'rgb(66,52,38)';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const f = (i / 5) * 2 - 1;
    ctx.beginPath();
    ctx.moveTo(cx + f * 18, h);
    ctx.lineTo(cx + f * 62, h * (0.48 + hash1D(i * 17, 12601) * 0.18));
    ctx.stroke();
  }

  paintLeafCluster(
    ctx,
    cx,
    h * 0.66,
    w * 0.42,
    h * 0.30,
    92,
    12619,
    (roll, ny) => {
      const shade = roll - ny * 0.24;
      if (shade > 0.80) return 'rgb(114,124,82)';
      if (shade > 0.54) return 'rgb(82,98,56)';
      if (shade > 0.28) return 'rgb(54,72,40)';
      return 'rgb(32,46,28)';
    },
    14,
    10,
  );
  return downscaleAlphaCut(hi, out, out, true, false, HOLM_BARK_PALETTE, null, MED_FOLIAGE_PALETTE);
}

/** Rosemary: woody upright stems studded with silvery grey-green needles and sparse pale violet blooms. */
function buildRosemaryTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  ctx.lineCap = 'round';
  const stems = 11;
  for (let i = 0; i < stems; i++) {
    const f = (i / (stems - 1)) * 2 - 1;
    const bx = cx + f * 34;
    const tx = cx + f * (96 + hash1D(i * 23, 12703) * 22);
    const ty = h * (0.18 + Math.abs(f) * 0.18 + hash1D(i * 41, 12713) * 0.16);
    ctx.strokeStyle = 'rgb(82,70,54)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.quadraticCurveTo((bx + tx) * 0.5, (h + ty) * 0.52, tx, ty);
    ctx.stroke();

    // Silvery grey-green needle sprigs along each woody stem
    const sprigs = 14;
    for (let s = 1; s <= sprigs; s++) {
      const t = s / sprigs;
      const sx = bx + (tx - bx) * t;
      const sy = h + (ty - h) * t;
      for (const side of [-1, 1] as const) {
        const roll = hash1D(i * 61 + s * 13 + side, 12739);
        ctx.strokeStyle =
          roll > 0.68 ? 'rgb(112,126,102)' :
          roll > 0.34 ? 'rgb(80,98,74)' : 'rgb(52,68,48)';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + side * (12 + roll * 10), sy - 10 - roll * 8);
        ctx.stroke();
      }
      // Subtle pale violet-blue rosemary blossoms near upper tips
      if (t > 0.62 && hash1D(i * 37 + s * 29, 12757) > 0.62) {
        ctx.fillStyle = hash1D(i * 19 + s * 43, 12763) > 0.5 ? 'rgb(144,132,188)' : 'rgb(116,108,162)';
        ctx.beginPath();
        ctx.ellipse(sx, sy - 4, 7, 5, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

export interface MediterraneanRawTextures {
  holmOakRaw: THREE.CanvasTexture;
  corkOakRaw: THREE.CanvasTexture;
  aleppoPineRaw: THREE.CanvasTexture;
  umbrellaPineRaw: THREE.CanvasTexture;
  cypressRaw: THREE.CanvasTexture;
  holmOakSnowRaw: THREE.CanvasTexture;
  corkOakSnowRaw: THREE.CanvasTexture;
  aleppoPineSnowRaw: THREE.CanvasTexture;
  umbrellaPineSnowRaw: THREE.CanvasTexture;
  cypressSnowRaw: THREE.CanvasTexture;
  maquisBush: THREE.CanvasTexture;
  rosemary: THREE.CanvasTexture;
}

export function createMediterraneanFoliageRaw(): MediterraneanRawTextures {
  return {
    holmOakRaw: buildHolmOakTexture(false),
    corkOakRaw: buildCorkOakTexture(false),
    aleppoPineRaw: buildAleppoPineTexture(false),
    umbrellaPineRaw: buildUmbrellaPineTexture(false),
    cypressRaw: buildCypressTexture(false),
    holmOakSnowRaw: buildHolmOakTexture(true),
    corkOakSnowRaw: buildCorkOakTexture(true),
    aleppoPineSnowRaw: buildAleppoPineTexture(true),
    umbrellaPineSnowRaw: buildUmbrellaPineTexture(true),
    cypressSnowRaw: buildCypressTexture(true),
    maquisBush: buildMaquisBushTexture(),
    rosemary: buildRosemaryTexture(),
  };
}
