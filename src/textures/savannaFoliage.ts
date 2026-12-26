/**
 * Procedural PS1/PS2-style alpha-cut textures for African Savanna:
 *  Trees (full tree-tier draw distance via BakedTreeRenderer):
 *   - whistlingThorn       — low twisted acacia with flat airy crown & pale swollen ant-galls
 *   - candelabraEuphorbia  — iconic ribbed curving succulent candelabra arms
 *   - sausageTree          — sturdy trunk, broad olive crown, hanging cylindrical sausage fruits
 *   - feverTree            — unmistakable powdery yellow-green bark & airy flat crown (near water)
 *  Grass & Undergrowth Props:
 *   - redOatGrass          — waist-high arching grass clump with coppery-red oat seed plumes
 *   - elephantGrass        — tall dense broad-bladed arching grass for damp hollows
 *   - bleachedBranch       — sun-bleached bone-pale dead branch cluster on the ground
 *   - graniteOutcrop       — rare stacked/rounded weathered pale-grey granite kopje boulders
 *  Tileable Ground Variant Atlas (3 low-res 64x96 PS1 tileable variants packed horizontally 192x96):
 *   - Tile 0: rust-red laterite soil with ironstone grit
 *   - Tile 1: sandy tan soil with warm ochre pebbles
 *   - Tile 2: dark cracked mud with desiccated polygon cracks
 *
 * Zero external files; painted at 4x & nearest-downscaled with crisp 50% alpha cut.
 */

import * as THREE from 'three';
import { hash1D, tileableNoise2D } from '../core/noise';
import { type RGB } from '../style/palettes';
import {
  makeCanvas,
  resampleHorizontalStripNearest,
  STANDARD_TEX_H,
  STANDARD_TEX_W,
} from './texUtils';
import {
  downscaleAlphaCut,
  paintOrganicBarkTrunk,
  snapshotBarkLayer,
} from './foliage';

const DARK_ACACIA_BARK: ReadonlyArray<RGB> = [
  [34, 28, 22],
  [50, 42, 32],
  [68, 56, 44],
  [84, 70, 56],
];

const FEVER_BARK_PALETTE: ReadonlyArray<RGB> = [
  [92, 102, 46],
  [124, 134, 62],
  [156, 166, 78],
  [184, 190, 94],
  [138, 146, 70],
];

const SAUSAGE_BARK_PALETTE: ReadonlyArray<RGB> = [
  [62, 54, 44],
  [88, 76, 62],
  [116, 100, 82],
  [136, 120, 98],
];

const EUPHORBIA_PALETTE: ReadonlyArray<RGB> = [
  [28, 46, 26],
  [44, 70, 38],
  [62, 92, 48],
  [82, 114, 58],
  [104, 132, 70],
  [168, 178, 188],
];

const SAVANNA_LEAF_PALETTE: ReadonlyArray<RGB> = [
  [38, 48, 22],
  [58, 72, 32],
  [82, 96, 42],
  [108, 118, 52],
  [136, 136, 66],
  [166, 152, 78],
  [176, 184, 192],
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
  dotRx = 13,
  dotRy = 7,
): void {
  for (let i = 0; i < count; i++) {
    const a = hash1D(i * 37, seed + 11) * Math.PI * 2;
    const d = Math.pow(hash1D(i * 53, seed + 29), 0.56);
    const x = cx + Math.cos(a) * d * rx;
    const y = cy + Math.sin(a) * d * ry;
    const roll = hash1D(i * 19, seed + 47);
    const ny = Math.max(0, Math.min(1, (y - (cy - ry)) / Math.max(1, ry * 2)));
    ctx.fillStyle = colorFn(roll, ny);
    ctx.beginPath();
    ctx.ellipse(x, y, dotRx * (0.7 + roll * 0.6), dotRy * (0.7 + roll * 0.55), a * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Whistling thorn acacia: compact shrubby flat crown with signature pale swollen ant-galls along forked twigs. */
function buildWhistlingThornTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 144;
  const outH = 120;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.44, h, 8, 15, 44101, {
    baseRgb: [58, 48, 38],
    ridgeTint: [10, 8, 6],
    ridgeFreq: 4.8,
    verticalScale: 2.2,
    contrast: 1.2,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.4) * 18 - 6,
    palette: DARK_ACACIA_BARK,
  });
  const barkSnap = snapshotBarkLayer(hi);

  ctx.lineCap = 'round';
  const limbs: ReadonlyArray<[number, number, number, number]> = [
    [cx - 196, h * 0.32, cx - 88, h * 0.50],
    [cx - 110, h * 0.24, cx - 44, h * 0.48],
    [cx + 118, h * 0.25, cx + 48, h * 0.48],
    [cx + 204, h * 0.34, cx + 92, h * 0.52],
    [cx - 22, h * 0.20, cx - 8, h * 0.46],
  ];
  for (const [x1, y1, mx, my] of limbs) {
    ctx.strokeStyle = 'rgb(50,42,32)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.68);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();

    // Signature bulbous pale ant-galls along branches
    for (const gt of [0.46, 0.72]) {
      const omt = 1 - gt;
      const gx = omt * omt * cx + 2 * omt * gt * mx + gt * gt * x1;
      const gy = omt * omt * (h * 0.68) + 2 * omt * gt * my + gt * gt * y1;
      ctx.fillStyle = 'rgb(176,162,132)';
      ctx.beginPath();
      ctx.arc(gx, gy - 4, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgb(96,80,58)';
      ctx.beginPath();
      ctx.arc(gx + 2, gy - 1, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Flat scrubby two-tier thorny canopy
  const pads: ReadonlyArray<[number, number, number, number, number]> = [
    [0.50, 0.24, 0.38, 0.088, 96],
    [0.24, 0.32, 0.18, 0.068, 48],
    [0.76, 0.33, 0.18, 0.068, 48],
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
      44140 + i * 53,
      (roll, ny) => {
        if (snowy && ny < 0.42 && roll > 0.5) return 'rgb(176,184,192)';
        const s = roll - ny * 0.25;
        if (s > 0.74) return 'rgb(136,136,66)';
        if (s > 0.46) return 'rgb(82,96,42)';
        if (s > 0.20) return 'rgb(58,72,32)';
        return 'rgb(38,48,22)';
      },
      12,
      6,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, DARK_ACACIA_BARK, barkSnap, SAVANNA_LEAF_PALETTE);
}

/** Candelabra euphorbia: thick woody trunk branching into iconic ribbed vertical green succulent arms. */
function buildCandelabraEuphorbiaTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 128;
  const outH = 184;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Woody gray-brown base trunk
  paintOrganicBarkTrunk(ctx, cx, h * 0.54, h, 14, 24, 44201, {
    baseRgb: [72, 62, 50],
    ridgeTint: [14, 12, 10],
    ridgeFreq: 5.0,
    verticalScale: 2.4,
    contrast: 1.22,
    palette: SAUSAGE_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Curved upward-pointing ribbed candelabra arms
  const paintArm = (
    x0: number,
    y0: number,
    ctrlX: number,
    ctrlY: number,
    x1: number,
    y1: number,
    lw: number,
  ): void => {
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgb(28,46,26)';
    ctx.lineWidth = lw + 4;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x1, y1);
    ctx.stroke();

    ctx.strokeStyle = 'rgb(62,92,48)';
    ctx.lineWidth = lw - 2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x1, y1);
    ctx.stroke();

    ctx.strokeStyle = snowy ? 'rgb(168,178,188)' : 'rgb(104,132,70)';
    ctx.lineWidth = Math.max(4, lw * 0.34);
    ctx.beginPath();
    ctx.moveTo(x0 - lw * 0.14, y0);
    ctx.quadraticCurveTo(ctrlX - lw * 0.14, ctrlY, x1 - lw * 0.14, y1);
    ctx.stroke();
  };

  // Primary outer & inner arms rising like a giant chandelier
  const arms: ReadonlyArray<[number, number, number, number, number, number, number]> = [
    [cx, h * 0.56, cx - 180, h * 0.52, cx - 178, h * 0.24, 24],
    [cx, h * 0.54, cx - 122, h * 0.44, cx - 118, h * 0.14, 22],
    [cx, h * 0.50, cx - 64, h * 0.38, cx - 62, h * 0.08, 22],
    [cx, h * 0.52, cx - 6, h * 0.30, cx + 2, h * 0.06, 24],
    [cx, h * 0.50, cx + 62, h * 0.38, cx + 66, h * 0.09, 22],
    [cx, h * 0.54, cx + 124, h * 0.44, cx + 120, h * 0.15, 22],
    [cx, h * 0.56, cx + 182, h * 0.52, cx + 176, h * 0.25, 24],
    // Secondary forks
    [cx - 122, h * 0.34, cx - 166, h * 0.32, cx - 156, h * 0.13, 18],
    [cx + 124, h * 0.35, cx + 168, h * 0.33, cx + 158, h * 0.14, 18],
    [cx - 64, h * 0.28, cx - 94, h * 0.26, cx - 90, h * 0.11, 16],
    [cx + 66, h * 0.28, cx + 96, h * 0.26, cx + 92, h * 0.11, 16],
  ];
  for (const a of arms) paintArm(...a);

  return downscaleAlphaCut(hi, outW, outH, true, true, SAUSAGE_BARK_PALETTE, barkSnap, EUPHORBIA_PALETTE);
}

/** Sausage tree (Kigelia): sturdy pale-brown trunk, broad dense crown & iconic hanging grey-brown sausage fruits. */
function buildSausageTreeTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 160;
  const outH = 168;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.44, h, 16, 30, 44301, {
    baseRgb: [100, 86, 70],
    ridgeTint: [16, 14, 12],
    ridgeFreq: 4.4,
    verticalScale: 2.3,
    contrast: 1.25,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.1) * 14,
    palette: SAUSAGE_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Broad arching limbs
  ctx.lineCap = 'round';
  for (const [x1, y1, lw] of [
    [cx - 190, h * 0.42, 18],
    [cx + 196, h * 0.44, 18],
    [cx - 98, h * 0.28, 16],
    [cx + 104, h * 0.28, 16],
  ] as const) {
    ctx.strokeStyle = 'rgb(88,76,62)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.60);
    ctx.quadraticCurveTo((cx + x1) * 0.5, y1 + 36, x1, y1);
    ctx.stroke();
  }

  // Hanging sausage fruits on long thin cords beneath the canopy (signature Kigelia silhouette!)
  const fruits: ReadonlyArray<[number, number, number]> = [
    [cx - 148, h * 0.52, 68],
    [cx - 94, h * 0.56, 76],
    [cx - 46, h * 0.50, 64],
    [cx + 52, h * 0.53, 72],
    [cx + 108, h * 0.57, 74],
    [cx + 158, h * 0.51, 62],
  ];
  for (const [fx, topY, len] of fruits) {
    ctx.strokeStyle = 'rgb(62,54,44)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(fx, topY - 46);
    ctx.lineTo(fx, topY);
    ctx.stroke();

    ctx.fillStyle = 'rgb(116,94,68)';
    ctx.beginPath();
    ctx.roundRect(fx - 10, topY, 20, len, 10);
    ctx.fill();
    ctx.fillStyle = 'rgb(144,120,88)';
    ctx.beginPath();
    ctx.roundRect(fx - 7, topY + 6, 8, len - 12, 4);
    ctx.fill();
  }

  // Dense lush rounded olive-green crown
  const lobes: ReadonlyArray<[number, number, number, number, number]> = [
    [0.50, 0.28, 0.40, 0.20, 155],
    [0.24, 0.37, 0.22, 0.14, 72],
    [0.76, 0.37, 0.22, 0.14, 72],
    [0.37, 0.18, 0.21, 0.12, 56],
    [0.64, 0.18, 0.21, 0.12, 56],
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
      44340 + i * 67,
      (roll, ny) => {
        if (snowy && ny < 0.42 && roll > 0.48) return 'rgb(176,184,192)';
        const s = roll - ny * 0.24;
        if (s > 0.72) return 'rgb(108,118,52)';
        if (s > 0.42) return 'rgb(82,96,42)';
        if (s > 0.20) return 'rgb(58,72,32)';
        return 'rgb(38,48,22)';
      },
      16,
      11,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, SAUSAGE_BARK_PALETTE, barkSnap, SAVANNA_LEAF_PALETTE);
}

/** Fever tree (Vachellia xanthophloea): unmistakable powdery yellow-green bark & airy flat feathery crown near water. */
function buildFeverTreeTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 172;
  const outH = 160;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Bright yellow-green powdery smooth bark trunk
  paintOrganicBarkTrunk(ctx, cx, h * 0.36, h, 10, 20, 44401, {
    baseRgb: [158, 168, 80],
    ridgeTint: [14, 16, 8],
    ridgeFreq: 3.4,
    verticalScale: 2.2,
    contrast: 1.08,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.18) * 20,
    palette: FEVER_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Graceful wide lime-yellow-green spreading limbs
  ctx.lineCap = 'round';
  const limbs: ReadonlyArray<[number, number, number, number]> = [
    [cx - 246, h * 0.26, cx - 108, h * 0.44],
    [cx - 134, h * 0.20, cx - 60, h * 0.42],
    [cx + 140, h * 0.21, cx + 62, h * 0.42],
    [cx + 250, h * 0.28, cx + 114, h * 0.46],
    [cx - 18, h * 0.16, cx - 4, h * 0.38],
  ];
  for (const [x1, y1, mx, my] of limbs) {
    ctx.strokeStyle = 'rgb(124,134,62)';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.58);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();

    ctx.strokeStyle = 'rgb(184,190,94)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx - 2, h * 0.56);
    ctx.quadraticCurveTo(mx - 2, my - 2, x1, y1 - 2);
    ctx.stroke();
  }

  // Airy feathery riparian yellow-green-olive flat umbrella crown
  const pads: ReadonlyArray<[number, number, number, number, number]> = [
    [0.50, 0.18, 0.40, 0.085, 118],
    [0.21, 0.26, 0.19, 0.068, 56],
    [0.79, 0.27, 0.19, 0.068, 56],
    [0.36, 0.12, 0.18, 0.052, 44],
    [0.64, 0.12, 0.18, 0.052, 44],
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
      44440 + i * 61,
      (roll, ny) => {
        if (snowy && ny < 0.42 && roll > 0.48) return 'rgb(176,184,192)';
        const s = roll - ny * 0.26;
        if (s > 0.74) return 'rgb(166,152,78)';
        if (s > 0.48) return 'rgb(108,118,52)';
        if (s > 0.24) return 'rgb(82,96,42)';
        return 'rgb(58,72,32)';
      },
      13,
      7,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, FEVER_BARK_PALETTE, barkSnap, SAVANNA_LEAF_PALETTE);
}

/** Red oat grass (Themeda triandra): waist-high arching grass clump with signature reddish-rust oat seed plumes. */
function buildRedOatGrassTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  for (let i = 0; i < 36; i++) {
    const bx = w * (0.14 + hash1D(i * 19, 44601) * 0.72);
    const lean = (hash1D(i * 31, 44617) - 0.5) * 110;
    const tipY = h * (0.12 + hash1D(i * 43, 44631) * 0.30);
    const r = hash1D(i * 59, 44643);
    ctx.strokeStyle =
      r > 0.68 ? 'rgb(198,176,102)' :
      r > 0.36 ? 'rgb(174,142,74)' : 'rgb(126,104,52)';
    ctx.lineWidth = 6 + r * 4;
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.quadraticCurveTo(bx + lean * 0.42, (h + tipY) * 0.52, bx + lean, tipY);
    ctx.stroke();

    // Signature nodding coppery-red / rust oat spikelets on ~45% of stems
    if (r > 0.55) {
      const tx = bx + lean;
      ctx.fillStyle = r > 0.80 ? 'rgb(168,78,44)' : 'rgb(138,62,36)';
      ctx.beginPath();
      ctx.ellipse(tx + (lean > 0 ? 5 : -5), tipY + 4, 9, 5, lean * 0.008, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Tall elephant grass (Pennisetum purpureum) in damp hollows: broad arching lush green-gold blades. */
function buildElephantGrassTexture(): THREE.CanvasTexture {
  const outW = 72;
  const outH = 88;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  for (let i = 0; i < 30; i++) {
    const bx = w * (0.16 + hash1D(i * 23, 44701) * 0.68);
    const lean = (hash1D(i * 37, 44717) - 0.5) * 145;
    const tipY = h * (0.04 + hash1D(i * 41, 44731) * 0.28);
    const r = hash1D(i * 61, 44743);
    ctx.strokeStyle =
      r > 0.72 ? 'rgb(132,148,68)' :
      r > 0.40 ? 'rgb(88,118,46)' : 'rgb(48,74,28)';
    ctx.lineWidth = 9 + r * 5;
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.quadraticCurveTo(bx + lean * 0.36, h * 0.42, bx + lean, tipY);
    ctx.stroke();

    // Pale feathery seed spike on tall stems
    if (r > 0.78) {
      ctx.fillStyle = 'rgb(206,192,138)';
      ctx.beginPath();
      ctx.ellipse(bx + lean, tipY + 6, 6, 18, lean * 0.004, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH, true, false);
}

/** Sun-bleached pale bone-grey dry savanna branch cluster lying flush on the ground. */
function buildBleachedBranchTexture(): THREE.CanvasTexture {
  const outW = 72;
  const outH = 48;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  // Main crooked sun-bleached limb
  ctx.strokeStyle = 'rgb(112,102,88)';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.moveTo(w * 0.12, h * 0.86);
  ctx.quadraticCurveTo(w * 0.48, h * 0.66, w * 0.88, h * 0.56);
  ctx.stroke();

  ctx.strokeStyle = 'rgb(198,188,168)';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo(w * 0.12, h * 0.82);
  ctx.quadraticCurveTo(w * 0.48, h * 0.62, w * 0.88, h * 0.52);
  ctx.stroke();

  // Snapped pale forks sticking upward
  for (const [x0, y0, x1, y1, lw] of [
    [w * 0.38, h * 0.70, w * 0.24, h * 0.30, 10],
    [w * 0.56, h * 0.62, w * 0.62, h * 0.18, 9],
    [w * 0.70, h * 0.58, w * 0.86, h * 0.24, 8],
  ] as const) {
    ctx.strokeStyle = 'rgb(138,128,112)';
    ctx.lineWidth = lw + 4;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.strokeStyle = 'rgb(212,202,182)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 2);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  return downscaleAlphaCut(hi, outW, outH, true, false);
}

/** Rare rounded pale-grey/warm-pinkish-grey granite kopje boulder outcrop. */
function buildGraniteOutcropTexture(): THREE.CanvasTexture {
  const outW = 96;
  const outH = 64;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;

  const paintBoulder = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    seed: number,
  ): void => {
    const g = ctx.createLinearGradient(cx - rx * 0.7, cy - ry, cx + rx * 0.8, cy + ry);
    g.addColorStop(0.0, 'rgb(176,164,148)');
    g.addColorStop(0.45, 'rgb(142,130,118)');
    g.addColorStop(0.82, 'rgb(98,88,78)');
    g.addColorStop(1.0, 'rgb(64,56,50)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, (hash1D(seed, 44901) - 0.5) * 0.16, 0, Math.PI * 2);
    ctx.fill();

    // Subtle horizontal granite exfoliation cracks & warm ochre lichen flecks
    ctx.strokeStyle = 'rgba(54,48,42,0.58)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx - rx * 0.72, cy + ry * 0.14);
    ctx.quadraticCurveTo(cx, cy + ry * 0.28, cx + rx * 0.68, cy + ry * 0.08);
    ctx.stroke();

    for (let i = 0; i < 10; i++) {
      const lx = cx + (hash1D(i * 19, seed + 7) - 0.5) * rx * 1.2;
      const ly = cy - ry * (0.1 + hash1D(i * 31, seed + 13) * 0.6);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(164,152,96,0.52)' : 'rgba(196,184,166,0.45)';
      ctx.beginPath();
      ctx.ellipse(lx, ly, 10, 6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  paintBoulder(w * 0.34, h * 0.72, w * 0.28, h * 0.28, 44911);
  paintBoulder(w * 0.68, h * 0.76, w * 0.24, h * 0.24, 44923);
  paintBoulder(w * 0.52, h * 0.50, w * 0.22, h * 0.24, 44937);

  return downscaleAlphaCut(hi, outW, outH, true, false);
}

/**
 * Low-res tileable 3-variant PS1 savanna ground texture strip (192x64 = three 64x64 tileable tiles):
 *  - Tile 0 (u: 0..1/3):   rust-red laterite soil with ironstone grit
 *  - Tile 1 (u: 1/3..2/3): sandy tan soil with ochre grains
 *  - Tile 2 (u: 2/3..1):   dark cracked mud for low spots
 */
function buildSavannaGroundVariantsTexture(): THREE.CanvasTexture {
  const tile = 64;
  const { canvas, ctx } = makeCanvas(tile * 3, tile);
  const img = ctx.createImageData(tile * 3, tile);
  const d = img.data;

  // Deterministic Voronoi-like crack centers wrapped seamlessly inside tile 2
  const crackPts: Array<[number, number]> = [];
  for (let i = 0; i < 18; i++) {
    crackPts.push([hash1D(i * 29, 45101), hash1D(i * 47, 45119)]);
  }

  for (let y = 0; y < tile; y++) {
    const v = y / tile;
    for (let x = 0; x < tile; x++) {
      const u = x / tile;
      const n1 = tileableNoise2D(u * 4, v * 4, 4, 4, 45201);
      const n2 = tileableNoise2D(u * 8, v * 8, 8, 8, 45219);
      const grit = hash1D(x * 131 + y * 977, 45233);
      const fbm = n1 * 0.6 + n2 * 0.4;

      // Tile 0: rust-red laterite
      let r0 = 148 + (fbm - 0.5) * 42 + (grit - 0.5) * 18;
      let g0 = 76 + (fbm - 0.5) * 26 + (grit - 0.5) * 12;
      let b0 = 44 + (fbm - 0.5) * 18 + (grit - 0.5) * 10;
      if (grit > 0.94) {
        r0 -= 26;
        g0 -= 16;
        b0 -= 10;
      }

      // Tile 1: sandy tan soil
      const r1 = 186 + (fbm - 0.5) * 38 + (grit - 0.5) * 20;
      const g1 = 152 + (fbm - 0.5) * 32 + (grit - 0.5) * 16;
      const b1 = 104 + (fbm - 0.5) * 24 + (grit - 0.5) * 12;

      // Tile 2: dark cracked mud (wrapped F2 - F1 crack edge)
      let f1 = 9;
      let f2 = 9;
      for (let i = 0; i < crackPts.length; i++) {
        let dx = Math.abs(u - crackPts[i][0]);
        let dy = Math.abs(v - crackPts[i][1]);
        if (dx > 0.5) dx = 1 - dx;
        if (dy > 0.5) dy = 1 - dy;
        const dist = Math.hypot(dx, dy);
        if (dist < f1) {
          f2 = f1;
          f1 = dist;
        } else if (dist < f2) {
          f2 = dist;
        }
      }
      const edge = f2 - f1;
      const isCrack = edge < 0.028;
      const r2 = (isCrack ? 34 : 74 + (fbm - 0.5) * 26) + (grit - 0.5) * 8;
      const g2 = (isCrack ? 28 : 62 + (fbm - 0.5) * 22) + (grit - 0.5) * 8;
      const b2 = (isCrack ? 22 : 48 + (fbm - 0.5) * 18) + (grit - 0.5) * 6;

      const write = (tx: number, r: number, g: number, b: number) => {
        const o = (y * tile * 3 + tx) * 4;
        d[o] = Math.max(0, Math.min(255, Math.round(r)));
        d[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
        d[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
        d[o + 3] = 255;
      };
      write(x, r0, g0, b0);
      write(x + tile, r1, g1, b1);
      write(x + tile * 2, r2, g2, b2);
    }
  }
  ctx.putImageData(img, 0, 0);

  const stdStrip = resampleHorizontalStripNearest(canvas, 3, STANDARD_TEX_W, STANDARD_TEX_H);
  const tex = new THREE.CanvasTexture(stdStrip);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface SavannaRawTextures {
  whistlingThornRaw: THREE.CanvasTexture;
  candelabraEuphorbiaRaw: THREE.CanvasTexture;
  sausageTreeRaw: THREE.CanvasTexture;
  feverTreeRaw: THREE.CanvasTexture;
  whistlingThornSnowRaw: THREE.CanvasTexture;
  candelabraEuphorbiaSnowRaw: THREE.CanvasTexture;
  sausageTreeSnowRaw: THREE.CanvasTexture;
  feverTreeSnowRaw: THREE.CanvasTexture;
  redOatGrass: THREE.CanvasTexture;
  elephantGrass: THREE.CanvasTexture;
  bleachedBranch: THREE.CanvasTexture;
  graniteOutcrop: THREE.CanvasTexture;
  savannaGroundVariants: THREE.CanvasTexture;
}

export function createSavannaFoliageRaw(): SavannaRawTextures {
  return {
    whistlingThornRaw: buildWhistlingThornTexture(false),
    candelabraEuphorbiaRaw: buildCandelabraEuphorbiaTexture(false),
    sausageTreeRaw: buildSausageTreeTexture(false),
    feverTreeRaw: buildFeverTreeTexture(false),
    whistlingThornSnowRaw: buildWhistlingThornTexture(true),
    candelabraEuphorbiaSnowRaw: buildCandelabraEuphorbiaTexture(true),
    sausageTreeSnowRaw: buildSausageTreeTexture(true),
    feverTreeSnowRaw: buildFeverTreeTexture(true),
    redOatGrass: buildRedOatGrassTexture(),
    elephantGrass: buildElephantGrassTexture(),
    bleachedBranch: buildBleachedBranchTexture(),
    graniteOutcrop: buildGraniteOutcropTexture(),
    savannaGroundVariants: buildSavannaGroundVariantsTexture(),
  };
}
