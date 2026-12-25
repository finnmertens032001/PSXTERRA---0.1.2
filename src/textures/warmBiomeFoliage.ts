/**
 * Procedural PS1/PS2-style foliage & prop textures for warm-belt biomes:
 *  - Olive tree (gnarled silver-grey trunk + dusty grey-green crown)
 *  - Orange tree (round dense dark-green foliage dotted with bright oranges)
 *  - Date palm (tall ringed curved trunk + feather fronds + golden date clusters)
 *  - Fan palm (stout trunk + starburst fan fronds)
 *  - Umbrella acacia (wide flat layered savanna canopy + slender dark trunk)
 *  - Baobab (massive swollen bottle trunk + sparse gnarled high limbs & tufts)
 *  - Tropical canopy tree (tall buttressed trunk + multi-tier lush wet canopy)
 *  - Jungle palm (broad glossy arching rainforest palm fronds)
 *
 * Undergrowth / Props:
 *  - goldenGrass  — tall golden African savanna grass tuft
 *  - thornBush    — spiny dry dark-branching savanna thorn bush
 *  - termiteMound — sculpted red-clay PS1 savanna termite mound
 *  - desertShrub  — sparse brittle pale-olive hot-desert shrub
 *  - tropicalFern — lush broad dark-emerald rainforest fern
 *  - liana        — dense hanging/tangled mossy rainforest vine/liana cluster
 *
 * Painted at 4x resolution, nearest-downscaled, and alpha-cut at 50% (alpha strictly 0 or 255).
 */

import * as THREE from 'three';
import { hash1D } from '../core/noise';
import { type RGB } from '../style/palettes';
import { makeCanvas } from './texUtils';
import {
  downscaleAlphaCut,
  paintOrganicBarkTrunk,
  snapshotBarkLayer,
} from './foliage';

const OLIVE_BARK_PALETTE: ReadonlyArray<RGB> = [
  [38, 34, 30],
  [58, 54, 48],
  [82, 78, 70],
  [106, 100, 90],
  [124, 118, 106],
  [70, 66, 58],
];

const CITRUS_BARK_PALETTE: ReadonlyArray<RGB> = [
  [32, 26, 20],
  [48, 38, 28],
  [68, 54, 38],
  [86, 70, 50],
  [60, 48, 34],
];

const PALM_BARK_PALETTE: ReadonlyArray<RGB> = [
  [44, 32, 22],
  [68, 50, 34],
  [94, 70, 46],
  [118, 90, 60],
  [136, 106, 72],
  [78, 60, 42],
];

const BAOBAB_BARK_PALETTE: ReadonlyArray<RGB> = [
  [54, 42, 36],
  [82, 66, 56],
  [110, 90, 76],
  [136, 114, 96],
  [154, 130, 110],
  [94, 78, 66],
];

const RAINFOREST_BARK_PALETTE: ReadonlyArray<RGB> = [
  [24, 22, 18],
  [38, 36, 28],
  [52, 50, 38],
  [66, 62, 46],
  [46, 54, 36], // mossy bark tint
];

const OLIVE_FOLIAGE_PALETTE: ReadonlyArray<RGB> = [
  [36, 46, 30],
  [52, 64, 42],
  [70, 84, 56],
  [90, 104, 72],
  [112, 124, 90],
  [132, 142, 110],
  [154, 160, 134], // silver olive underside
  [172, 180, 190], // frost rim
];

const ORANGE_FOLIAGE_PALETTE: ReadonlyArray<RGB> = [
  [20, 38, 16],
  [32, 58, 22],
  [46, 80, 30],
  [62, 102, 38],
  [84, 122, 48],
  [184, 98, 24], // deep PS1 orange
  [218, 128, 32], // bright ripe orange
  [234, 152, 48], // sunlit orange highlight
  [176, 186, 196], // frost rim
];

const PALM_FOLIAGE_PALETTE: ReadonlyArray<RGB> = [
  [26, 40, 18],
  [40, 60, 28],
  [58, 82, 40],
  [78, 102, 50],
  [98, 114, 72],  // dusty oasis olive-sage
  [124, 134, 92], // sunlit silver-sage frond
  [122, 100, 62], // shaded dry skirt frond
  [158, 136, 92], // warm straw dry lower frond
  [146, 112, 42], // golden dates
  [228, 118, 28], // autumn ripe orange date cluster
  [244, 158, 48], // autumn sunlit orange date highlight
  [172, 182, 192], // frost rim
];

const SAVANNA_FOLIAGE_PALETTE: ReadonlyArray<RGB> = [
  [38, 42, 20],
  [56, 62, 28],
  [76, 84, 38],
  [98, 104, 48],
  [122, 122, 60],
  [148, 134, 68],
  [176, 152, 76], // golden savanna highlight
  [176, 184, 192], // frost rim
];

const RAINFOREST_FOLIAGE_PALETTE: ReadonlyArray<RGB> = [
  [14, 28, 14],
  [22, 44, 20],
  [32, 62, 28],
  [44, 82, 36],
  [58, 102, 44],
  [78, 122, 54],
  [96, 134, 64],
  [168, 178, 188], // frost rim
];

function paintEllipticalCluster(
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
    const a = hash1D(i * 31, seed + 13) * Math.PI * 2;
    const d = Math.pow(hash1D(i * 47, seed + 29), 0.58);
    const x = cx + Math.cos(a) * d * rx;
    const y = cy + Math.sin(a) * d * ry;
    const roll = hash1D(i * 19, seed + 41);
    const ny = (y - (cy - ry)) / Math.max(1, ry * 2);
    ctx.fillStyle = colorFn(roll, ny);
    ctx.beginPath();
    ctx.ellipse(x, y, leafRx * (0.72 + roll * 0.62), leafRy * (0.72 + roll * 0.56), a * 0.42, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Olive tree: gnarled twisted silver-grey trunk + wide airy dusty grey-green canopy. */
function buildOliveTreeTexture(snowy: boolean): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.46, h, 18, 36, 22101, {
    baseRgb: [86, 80, 72],
    ridgeTint: [18, 16, 12],
    ridgeFreq: 5.2,
    verticalScale: 2.6,
    contrast: 1.38,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.4) * 26 - 10,
    palette: OLIVE_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Gnarled spreading grey limbs
  ctx.lineCap = 'round';
  for (const [x1, y1, lw] of [
    [cx - 128, h * 0.36, 16],
    [cx + 132, h * 0.38, 16],
    [cx - 64, h * 0.25, 13],
    [cx + 70, h * 0.24, 13],
  ] as const) {
    ctx.strokeStyle = 'rgb(74,70,62)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(cx - 8, h * 0.56);
    ctx.quadraticCurveTo((cx + x1) * 0.5, y1 + 38, x1, y1);
    ctx.stroke();
  }

  const pads: Array<[number, number, number, number, number]> = [
    [0.50, 0.28, 0.34, 0.17, 108],
    [0.24, 0.36, 0.18, 0.13, 52],
    [0.76, 0.36, 0.18, 0.13, 52],
    [0.37, 0.19, 0.19, 0.11, 48],
    [0.64, 0.20, 0.19, 0.11, 48],
  ];
  for (let i = 0; i < pads.length; i++) {
    const [fx, fy, frx, fry, cnt] = pads[i];
    paintEllipticalCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      22140 + i * 67,
      (roll, ny) => {
        if (snowy && ny < 0.45 && roll > 0.45) return 'rgb(172,180,190)';
        const shade = roll - ny * 0.22;
        if (shade > 0.78) return 'rgb(154,160,134)';
        if (shade > 0.56) return 'rgb(112,124,90)';
        if (shade > 0.32) return 'rgb(70,84,56)';
        if (shade > 0.14) return 'rgb(52,64,42)';
        return 'rgb(36,46,30)';
      },
      15,
      9,
    );
  }
  return downscaleAlphaCut(hi, out, out, true, true, OLIVE_BARK_PALETTE, barkSnap, OLIVE_FOLIAGE_PALETTE);
}

/** Orange tree: neat short trunk + lush dense round dark-green crown speckled with bright oranges. */
function buildOrangeTreeTexture(snowy: boolean): THREE.CanvasTexture {
  const out = 120;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.54, h, 12, 22, 22201, {
    baseRgb: [64, 50, 36],
    ridgeTint: [10, 8, 6],
    ridgeFreq: 4.0,
    verticalScale: 2.0,
    contrast: 1.18,
    palette: CITRUS_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Round dense citrus dome
  paintEllipticalCluster(
    ctx,
    cx,
    h * 0.42,
    w * 0.38,
    h * 0.34,
    240,
    22241,
    (roll, ny) => {
      if (snowy && ny < 0.42 && roll > 0.48) return 'rgb(176,186,196)';
      const shade = roll - ny * 0.24;
      if (shade > 0.72) return 'rgb(84,122,48)';
      if (shade > 0.42) return 'rgb(46,80,30)';
      if (shade > 0.20) return 'rgb(32,58,22)';
      return 'rgb(20,38,16)';
    },
    18,
    14,
  );

  // Bright ripe PS1 oranges nestled in the crown (two-tone highlight + shaded bottom arc)
  const oranges = 36;
  for (let i = 0; i < oranges; i++) {
    const a = hash1D(i * 43, 22277) * Math.PI * 2;
    const d = Math.pow(hash1D(i * 61, 22291), 0.52) * 0.86;
    const ox = cx + Math.cos(a) * d * w * 0.35;
    const oy = h * 0.42 + Math.sin(a) * d * h * 0.29;
    const r = 8.2 + hash1D(i * 19, 22303) * 5.2;
    const bright = hash1D(i * 11, 22319);
    // Shaded underside
    ctx.fillStyle = bright > 0.35 ? 'rgb(184,98,24)' : 'rgb(154,78,18)';
    ctx.beginPath();
    ctx.arc(ox, oy, r, 0, Math.PI * 2);
    ctx.fill();
    // Main ripe orange body
    ctx.fillStyle = bright > 0.62 ? 'rgb(234,152,48)' : 'rgb(218,128,32)';
    ctx.beginPath();
    ctx.arc(ox - r * 0.14, oy - r * 0.16, r * 0.78, 0, Math.PI * 2);
    ctx.fill();
    // Crisp sunlit glint
    ctx.fillStyle = 'rgb(246,184,82)';
    ctx.beginPath();
    ctx.arc(ox - r * 0.28, oy - r * 0.30, r * 0.32, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, true, CITRUS_BARK_PALETTE, barkSnap, ORANGE_FOLIAGE_PALETTE);
}

/** Shared helper painting a curved palm trunk with vertical fibrous shading and subtle chevron frond scars. */
function paintPalmTrunk(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  topY: number,
  curveAmp: number,
  halfWTop: number,
  halfWBot: number,
  seed: number,
): number {
  const cx = w * 0.5;
  const centerXAt = (t: number) => cx + Math.sin((1 - t) * Math.PI * 0.65) * curveAmp;
  const segs = 36;
  ctx.lineCap = 'round';
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const y0 = topY + (h - topY) * t0;
    const y1 = topY + (h - topY) * t1;
    const x0 = centerXAt(t0);
    const x1 = centerXAt(t1);
    const hw = halfWTop + (halfWBot - halfWTop) * t0;
    const hw1 = halfWTop + (halfWBot - halfWTop) * t1;
    // Smooth cylindrical horizontal lighting (eliminates zebra stripes!)
    const g = ctx.createLinearGradient(x0 - hw, 0, x0 + hw, 0);
    g.addColorStop(0.0, 'rgb(44,32,22)');
    g.addColorStop(0.32, 'rgb(94,70,46)');
    g.addColorStop(0.62, 'rgb(118,90,60)');
    g.addColorStop(0.88, 'rgb(68,50,34)');
    g.addColorStop(1.0, 'rgb(44,32,22)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x0 - hw, y0);
    ctx.lineTo(x0 + hw, y0);
    ctx.lineTo(x1 + hw1, y1 + 3);
    ctx.lineTo(x1 - hw1, y1 + 3);
    ctx.closePath();
    ctx.fill();

    // Subtle organic diagonal frond-scar notches instead of solid horizontal bars
    const jitter = hash1D(i * 19, seed);
    const scarY = y0 + (y1 - y0) * (0.4 + jitter * 0.3);
    ctx.strokeStyle = jitter > 0.45 ? 'rgba(44,32,22,0.58)' : 'rgba(68,50,34,0.48)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(x0 - hw * 0.92, scarY + 3);
    ctx.lineTo(x0 + (jitter - 0.5) * hw * 0.3, scarY - 2);
    ctx.lineTo(x0 + hw * 0.92, scarY + 3);
    ctx.stroke();
  }
  // Fine vertical fibrous bark streaks along the full trunk
  ctx.strokeStyle = 'rgba(44,32,22,0.34)';
  ctx.lineWidth = 3;
  for (let f = -2; f <= 2; f++) {
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const yy = topY + (h - topY) * t;
      const xx = centerXAt(t);
      const hw = halfWTop + (halfWBot - halfWTop) * t;
      const px = xx + f * hw * 0.32;
      if (i === 0) ctx.moveTo(px, yy);
      else ctx.lineTo(px, yy);
    }
    ctx.stroke();
  }
  return centerXAt(0);
}

/** Date palm: tall ringed gently curving trunk + dry straw skirt fronds + lush sage-olive arching crown + date bunches (orange in autumn). */
function buildDatePalmTexture(snowy: boolean, isJungle = false, autumnDates = false): THREE.CanvasTexture {
  const outW = 144;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const crownY = h * 0.27;
  const curveAmp = isJungle ? 18 : 26;

  const crownX = paintPalmTrunk(
    ctx,
    w,
    h,
    crownY - 8,
    curveAmp,
    isJungle ? 16 : 19,
    isJungle ? 26 : 32,
    isJungle ? 22801 : 22301,
  );
  const barkSnap = snapshotBarkLayer(hi);

  // Sturdy fibrous crown-heart & leaf-base collar binding every frond directly onto the trunk top
  ctx.fillStyle = 'rgb(68,50,34)';
  ctx.beginPath();
  ctx.ellipse(crownX, crownY + 12, isJungle ? 22 : 26, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = isJungle ? 'rgb(44,82,36)' : 'rgb(58,82,40)';
  ctx.beginPath();
  ctx.ellipse(crownX, crownY + 2, isJungle ? 20 : 24, 18, 0, 0, Math.PI * 2);
  ctx.fill();

  // Drooping dry golden-tan skirt fronds hanging tightly beneath the living crown (iconic oasis silhouette!)
  if (!isJungle) {
    const dryAngles = [-2.55, -2.05, -1.62, -1.18, -0.72, -0.25, 0.22, 0.55, 2.58, 2.92];
    for (let di = 0; di < dryAngles.length; di++) {
      const a = dryAngles[di];
      const side = Math.cos(a) >= 0 ? 1 : -1;
      const spread = 66 + hash1D(di * 29, 22321) * 58;
      const dropY = crownY + 128 + hash1D(di * 47, 22337) * 86;
      const ex = crownX + Math.cos(a) * spread * 0.78 + side * 12;
      const cx0 = crownX + side * spread * 0.62;
      const cy0 = crownY + 34 + (di % 3) * 10;
      const roll = hash1D(di * 17, 22349);
      ctx.strokeStyle = roll > 0.45 ? 'rgb(158,136,92)' : 'rgb(122,100,62)';
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.moveTo(crownX, crownY + 18);
      ctx.quadraticCurveTo(cx0, cy0, ex, dropY);
      ctx.stroke();

      for (let li = 2; li <= 9; li++) {
        const t = li / 9;
        const omt = 1 - t;
        const px = omt * omt * crownX + 2 * omt * t * cx0 + t * t * ex;
        const py = omt * omt * (crownY + 18) + 2 * omt * t * cy0 + t * t * dropY;
        const lLen = 22 + (1 - Math.abs(t - 0.5)) * 18;
        ctx.strokeStyle = hash1D(di * 31 + li * 13, 22355) > 0.5 ? 'rgb(158,136,92)' : 'rgb(122,100,62)';
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + side * (8 + t * 10), py + lLen);
        ctx.stroke();
      }
    }
    // Hanging date bunches nestled inside the dry skirt (vibrant orange clusters in autumn)
    if (autumnDates) {
      const clusters: ReadonlyArray<readonly [number, number, number, number]> = [
        [-40, 62, 18, 34],
        [-14, 72, 17, 32],
        [14, 70, 18, 35],
        [38, 60, 17, 33],
        [0, 56, 16, 28],
      ];
      for (const [dx, dy, rx, ry] of clusters) {
        ctx.fillStyle = 'rgb(228,118,28)';
        ctx.beginPath();
        ctx.ellipse(crownX + dx, crownY + dy, rx, ry, dx * 0.008, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgb(244,158,48)';
        ctx.beginPath();
        ctx.ellipse(crownX + dx - 3, crownY + dy - 6, rx * 0.56, ry * 0.52, dx * 0.008, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      for (const dx of [-28, 26, -8, 12]) {
        ctx.fillStyle = 'rgb(146,112,42)';
        ctx.beginPath();
        ctx.ellipse(crownX + dx, crownY + 66, 15, 28, dx * 0.008, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Dense multi-ring arching feathery palm fronds (back upright ring + sweeping outer ring)
  const frondAngles = isJungle
    ? [-2.95, -2.62, -2.28, -1.94, -1.62, -1.30, -0.98, -0.66, -0.34, -0.02, 0.30, 0.54, 2.66, 2.98]
    : [-3.06, -2.76, -2.44, -2.12, -1.80, -1.52, -1.24, -0.94, -0.62, -0.28, 0.06, 0.38, 2.74, 2.42];
  for (let fi = 0; fi < frondAngles.length; fi++) {
    const baseAng = frondAngles[fi];
    const len = (isJungle ? 212 : 228) + hash1D(fi * 37, 22357) * 58;
    const isOuter = Math.abs(Math.cos(baseAng)) > 0.55;
    const droop = isOuter ? 78 + Math.abs(Math.cos(baseAng)) * 112 : 34 + Math.abs(Math.cos(baseAng)) * 48;
    const endX = crownX + Math.cos(baseAng) * len;
    const endY = crownY + Math.sin(baseAng) * len * 0.68 + droop;
    const ctrlX = crownX + Math.cos(baseAng) * len * 0.54;
    const ctrlY = crownY + Math.sin(baseAng) * len * 0.62 - 32;

    ctx.strokeStyle = isJungle ? 'rgb(44,82,36)' : 'rgb(78,102,50)';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(crownX, crownY);
    ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
    ctx.stroke();

    // Rich tapered leaflets along rachis
    const leaflets = 20;
    for (let li = 2; li <= leaflets; li++) {
      const t = li / leaflets;
      const omt = 1 - t;
      const px = omt * omt * crownX + 2 * omt * t * ctrlX + t * t * endX;
      const py = omt * omt * crownY + 2 * omt * t * ctrlY + t * t * endY;
      const tx = 2 * omt * (ctrlX - crownX) + 2 * t * (endX - ctrlX);
      const ty = 2 * omt * (ctrlY - crownY) + 2 * t * (endY - ctrlY);
      const ang = Math.atan2(ty, tx);
      const leafLen = (isJungle ? 36 : 32) + Math.sin(t * Math.PI) * 34;
      const roll = hash1D(fi * 53 + li * 17, 22381);
      ctx.strokeStyle =
        snowy && t < 0.72 && roll > 0.55
          ? 'rgb(172,182,192)'
          : isJungle
            ? roll > 0.72 ? 'rgb(96,134,64)' : roll > 0.44 ? 'rgb(58,102,44)' : roll > 0.20 ? 'rgb(32,62,28)' : 'rgb(22,44,20)'
            : roll > 0.78 ? 'rgb(124,134,92)' : roll > 0.54 ? 'rgb(98,114,72)' : roll > 0.28 ? 'rgb(58,82,40)' : 'rgb(40,60,28)';
      ctx.lineWidth = isJungle ? 11 : 8;
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(
          px + Math.cos(ang + side * 1.12) * leafLen,
          py + Math.sin(ang + side * 1.12) * leafLen + 13,
        );
        ctx.stroke();
      }
    }
  }
  return downscaleAlphaCut(
    hi,
    outW,
    outH,
    true,
    true,
    PALM_BARK_PALETTE,
    barkSnap,
    isJungle ? RAINFOREST_FOLIAGE_PALETTE : PALM_FOLIAGE_PALETTE,
  );
}

/** Fan palm / bushy oasis palm: stout fibrous trunk + dry golden beard + dense radiating olive-sage crown. */
function buildFanPalmTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 152;
  const outH = 208;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const crownY = h * 0.34;

  const crownX = paintPalmTrunk(ctx, w, h, crownY - 8, 12, 22, 38, 22401);
  const barkSnap = snapshotBarkLayer(hi);

  // Sturdy fibrous bark collar & leaf-heart hub joining trunk directly into skirt & fan petioles
  ctx.fillStyle = 'rgb(68,50,34)';
  ctx.beginPath();
  ctx.ellipse(crownX, crownY + 12, 30, 26, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgb(58,82,40)';
  ctx.beginPath();
  ctx.ellipse(crownX, crownY, 26, 22, 0, 0, Math.PI * 2);
  ctx.fill();

  // Warm dry straw petticoat fronds hugging below the green crown (matches young & mature Skoura oasis palms!)
  const skirtAngles = [0.65, 1.05, 1.48, 1.88, 2.25, 2.52];
  for (let si = 0; si < skirtAngles.length; si++) {
    const sa = skirtAngles[si];
    const ex = crownX + Math.cos(sa) * 112;
    const ey = crownY + 120 + Math.sin(sa) * 124;
    ctx.strokeStyle = si % 2 === 0 ? 'rgb(158,136,92)' : 'rgb(122,100,62)';
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.moveTo(crownX, crownY + 14);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    for (let b = -3; b <= 3; b++) {
      const ba = sa + b * 0.14;
      const bl = 62 - Math.abs(b) * 6;
      ctx.fillStyle = (si + b) % 2 === 0 ? 'rgb(158,136,92)' : 'rgb(122,100,62)';
      ctx.beginPath();
      ctx.moveTo(ex, ey - 16);
      ctx.lineTo(ex + Math.cos(ba - 0.13) * bl, ey + Math.sin(ba - 0.13) * bl);
      ctx.lineTo(ex + Math.cos(ba + 0.13) * bl, ey + Math.sin(ba + 0.13) * bl);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Dense radiating starburst wheel of dusty sage-olive pleated fan fronds
  const fans: Array<[number, number]> = [
    [-2.85, 168], [-2.42, 182], [-1.98, 192], [-1.57, 188],
    [-1.16, 192], [-0.72, 182], [-0.28, 168], [0.16, 162],
    [0.52, 154], [2.98, 162], [2.62, 154],
  ];
  for (let i = 0; i < fans.length; i++) {
    const [ang, dist] = fans[i];
    const fx = crownX + Math.cos(ang) * dist;
    const fy = crownY + Math.sin(ang) * dist * 0.86;
    ctx.strokeStyle = 'rgb(78,102,50)';
    ctx.lineWidth = 16;
    ctx.beginPath();
    ctx.moveTo(crownX, crownY);
    ctx.lineTo(fx, fy);
    ctx.stroke();

    // Starburst wedge blades
    for (let b = -4; b <= 4; b++) {
      const ba = ang + b * 0.18;
      const bl = 82 - Math.abs(b) * 6;
      const roll = hash1D(i * 41 + b * 19 + 99, 22447);
      ctx.fillStyle =
        snowy && fy < crownY && roll > 0.55
          ? 'rgb(172,182,192)'
          : roll > 0.76 ? 'rgb(124,134,92)' : roll > 0.50 ? 'rgb(98,114,72)' : roll > 0.24 ? 'rgb(58,82,40)' : 'rgb(26,40,18)';
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + Math.cos(ba - 0.13) * bl, fy + Math.sin(ba - 0.13) * bl);
      ctx.lineTo(fx + Math.cos(ba + 0.13) * bl, fy + Math.sin(ba + 0.13) * bl);
      ctx.closePath();
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, PALM_BARK_PALETTE, barkSnap, PALM_FOLIAGE_PALETTE);
}

/** Umbrella acacia: slender dark curved trunk, delicate forked savanna limbs & crisp flat airy layered pads. */
function buildAcaciaTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 176;
  const outH = 144;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintOrganicBarkTrunk(ctx, cx, h * 0.46, h, 8, 16, 22501, {
    baseRgb: [56, 44, 34],
    ridgeTint: [10, 8, 6],
    ridgeFreq: 5.4,
    verticalScale: 2.8,
    contrast: 1.18,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.15) * 18,
    palette: CITRUS_BARK_PALETTE,
  });
  const barkSnap = snapshotBarkLayer(hi);

  // Characteristic wide graceful V-forked umbrella limbs & secondary forks
  ctx.lineCap = 'round';
  const mainLimbs: ReadonlyArray<[number, number, number, number]> = [
    [cx - 265, h * 0.28, cx - 125, h * 0.44],
    [cx - 148, h * 0.22, cx - 72, h * 0.42],
    [cx + 150, h * 0.23, cx + 70, h * 0.43],
    [cx + 268, h * 0.29, cx + 128, h * 0.45],
    [cx - 46, h * 0.19, cx - 18, h * 0.40],
    [cx + 52, h * 0.20, cx + 22, h * 0.40],
  ];
  for (const [x1, y1, mx, my] of mainLimbs) {
    ctx.strokeStyle = 'rgb(44,34,24)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(cx + (x1 > cx ? 3 : -3), h * 0.64);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();

    // Subtle sunlit upper bark highlight edge
    ctx.strokeStyle = 'rgb(76,60,44)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx + (x1 > cx ? 2 : -4), h * 0.62);
    ctx.quadraticCurveTo(mx - 2, my - 2, x1, y1 - 2);
    ctx.stroke();

    // Delicate fork twig near canopy underside
    ctx.strokeStyle = 'rgb(48,38,28)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo((mx + x1) * 0.52, (my + y1) * 0.52);
    ctx.lineTo(x1 + (x1 > cx ? -46 : 46), y1 - 14);
    ctx.stroke();
  }

  // Iconic flat-topped airy layered acacia canopy pads with sky gaps
  const pads: Array<[number, number, number, number, number]> = [
    [0.50, 0.19, 0.43, 0.068, 128],
    [0.19, 0.27, 0.18, 0.056, 56],
    [0.81, 0.28, 0.18, 0.056, 56],
    [0.34, 0.13, 0.16, 0.045, 44],
    [0.66, 0.13, 0.16, 0.045, 44],
    [0.50, 0.24, 0.22, 0.042, 42],
  ];
  for (let i = 0; i < pads.length; i++) {
    const [fx, fy, frx, fry, cnt] = pads[i];
    paintEllipticalCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      22540 + i * 59,
      (roll, ny) => {
        if (snowy && ny < 0.42 && roll > 0.48) return 'rgb(176,184,192)';
        const shade = roll - ny * 0.30;
        if (shade > 0.78) return 'rgb(148,134,68)';
        if (shade > 0.56) return 'rgb(122,122,60)';
        if (shade > 0.36) return 'rgb(76,84,38)';
        return 'rgb(38,42,20)';
      },
      13,
      6,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, CITRUS_BARK_PALETTE, barkSnap, SAVANNA_FOLIAGE_PALETTE);
}

/** Baobab: massive swollen bottle-shaped trunk + sparse stubby crown branches & leaf puffs. */
function buildBaobabTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 152;
  const outH = 192;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Massive swollen bottle trunk with natural rounded bark shading (no flat vertical fence stripes)
  const grad = ctx.createLinearGradient(cx - 138, 0, cx + 138, 0);
  grad.addColorStop(0.0, 'rgb(74,60,48)');
  grad.addColorStop(0.24, 'rgb(112,92,76)');
  grad.addColorStop(0.46, 'rgb(142,120,100)');
  grad.addColorStop(0.72, 'rgb(118,98,82)');
  grad.addColorStop(1.0, 'rgb(58,46,38)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(cx - 126, h);
  ctx.quadraticCurveTo(cx - 148, h * 0.68, cx - 94, h * 0.36);
  ctx.lineTo(cx + 94, h * 0.36);
  ctx.quadraticCurveTo(cx + 148, h * 0.68, cx + 126, h);
  ctx.closePath();
  ctx.fill();

  // Organic fibrous horizontal creases & dappled elephant-skin bark texture
  ctx.save();
  ctx.clip();
  for (let i = 0; i < 64; i++) {
    const bx = cx + (hash1D(i * 23, 22601) - 0.5) * 260;
    const by = h * (0.37 + hash1D(i * 41, 22619) * 0.62);
    const rx = 10 + hash1D(i * 59, 22637) * 26;
    const ry = 4 + hash1D(i * 71, 22653) * 14;
    const roll = hash1D(i * 89, 22671);
    ctx.fillStyle =
      roll > 0.62 ? 'rgba(154,132,112,0.38)' :
      roll > 0.30 ? 'rgba(92,74,60,0.32)' : 'rgba(58,46,36,0.30)';
    ctx.beginPath();
    ctx.ellipse(bx, by, rx, ry, (roll - 0.5) * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
  // Subtle curving vertical seam lines tucked lightly inside the bottle silhouette
  ctx.strokeStyle = 'rgba(62,48,38,0.22)';
  ctx.lineWidth = 4;
  for (let i = -3; i <= 3; i++) {
    const sway = (hash1D(i + 19, 22689) - 0.5) * 18;
    ctx.beginPath();
    ctx.moveTo(cx + i * 32, h);
    ctx.quadraticCurveTo(cx + i * 36 + sway, h * 0.68, cx + i * 24, h * 0.38);
    ctx.stroke();
  }
  ctx.restore();
  const barkSnap = snapshotBarkLayer(hi);

  // Stubby "upside-down root" limbs
  ctx.strokeStyle = 'rgb(110,90,76)';
  ctx.lineCap = 'round';
  for (const [dx, dy, lw] of [
    [-195, -135, 22], [-115, -185, 20], [-25, -210, 18],
    [72, -192, 20], [168, -148, 22], [220, -90, 16],
  ] as const) {
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(cx + dx * 0.32, h * 0.38);
    ctx.quadraticCurveTo(cx + dx * 0.68, h * 0.34 + dy * 0.45, cx + dx, h * 0.38 + dy);
    ctx.stroke();
  }

  // Sparse rounded leaf tufts along limb tips
  const puffs: Array<[number, number, number]> = [
    [0.19, 0.21, 36], [0.33, 0.14, 34], [0.47, 0.12, 34], [0.61, 0.14, 36], [0.76, 0.19, 36], [0.85, 0.27, 28],
  ];
  for (let i = 0; i < puffs.length; i++) {
    const [fx, fy, cnt] = puffs[i];
    paintEllipticalCluster(
      ctx,
      fx * w,
      fy * h,
      w * 0.12,
      h * 0.068,
      cnt,
      22630 + i * 47,
      (roll, ny) => {
        if (snowy && ny < 0.45 && roll > 0.48) return 'rgb(176,184,192)';
        return roll > 0.65 ? 'rgb(122,122,60)' : roll > 0.32 ? 'rgb(76,84,38)' : 'rgb(56,62,28)';
      },
      14,
      9,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, BAOBAB_BARK_PALETTE, barkSnap, SAVANNA_FOLIAGE_PALETTE);
}

/** Tropical rainforest canopy tree: slender mossy vertical-fissured trunk, sculpted buttress ribs, climbing lianas & layered lush canopy. */
function buildRainforestCanopyTexture(snowy: boolean): THREE.CanvasTexture {
  const outW = 148;
  const outH = 224;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Slender mossy gnarled trunk (avoids giant blocky pillars in close-up!)
  paintOrganicBarkTrunk(ctx, cx, h * 0.28, h, 8, 17, 22701, {
    baseRgb: [48, 46, 36],
    ridgeTint: [8, 12, 6],
    ridgeFreq: 6.2,
    verticalScale: 3.8,
    contrast: 1.12,
    centerOffsetAt: (t) => Math.sin(t * Math.PI * 1.3) * 10,
    palette: RAINFOREST_BARK_PALETTE,
  });

  // Sculpted multi-rib buttress roots with sunlit/shaded facets
  const ribs: ReadonlyArray<[number, number, string, string]> = [
    [-58, h * 0.80, 'rgb(52,50,38)', 'rgb(24,22,18)'],
    [-30, h * 0.84, 'rgb(66,62,46)', 'rgb(38,36,28)'],
    [28, h * 0.83, 'rgb(52,50,38)', 'rgb(24,22,18)'],
    [56, h * 0.81, 'rgb(38,36,28)', 'rgb(24,22,18)'],
  ];
  for (const [endX, topY, lightCol, darkCol] of ribs) {
    const g = ctx.createLinearGradient(cx + endX * 0.2, 0, cx + endX, 0);
    g.addColorStop(0, lightCol);
    g.addColorStop(1, darkCol);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx + endX * 0.22, topY);
    ctx.quadraticCurveTo(cx + endX * 0.65, (topY + h) * 0.54, cx + endX, h);
    ctx.lineTo(cx + endX * 0.45, h);
    ctx.closePath();
    ctx.fill();
  }

  // Mossy vertical bark flecks & hanging liana vines hugging the trunk
  ctx.lineCap = 'round';
  for (let m = 0; m < 28; m++) {
    const t = hash1D(m * 29, 22719);
    const side = (hash1D(m * 41, 22723) - 0.5) * 26;
    ctx.fillStyle = m % 2 === 0 ? 'rgba(46,72,36,0.72)' : 'rgba(58,92,42,0.58)';
    ctx.beginPath();
    ctx.ellipse(cx + side, h * (0.34 + t * 0.58), 5 + hash1D(m * 11, 22731) * 6, 12 + hash1D(m * 17, 22737) * 14, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const [ox, amp] of [[-12, 16], [10, -14]] as const) {
    ctx.strokeStyle = 'rgb(44,68,32)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + ox, h * 0.26);
    ctx.bezierCurveTo(cx + ox + amp, h * 0.48, cx + ox - amp, h * 0.68, cx + ox + amp * 0.4, h * 0.94);
    ctx.stroke();
  }
  const barkSnap = snapshotBarkLayer(hi);

  // Forked upper emergent limbs supporting the wide canopy tiers
  ctx.strokeStyle = 'rgb(38,36,28)';
  for (const [lx, ly, lw] of [
    [cx - 135, h * 0.24, 11],
    [cx + 138, h * 0.25, 11],
    [cx - 88, h * 0.34, 9],
    [cx + 94, h * 0.34, 9],
    [cx - 56, h * 0.17, 9],
    [cx + 62, h * 0.18, 9],
  ] as const) {
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.46);
    ctx.quadraticCurveTo((cx + lx) * 0.5, ly + 42, lx, ly);
    ctx.stroke();
  }

  // Hanging leafy liana curtains draping from the upper limbs
  for (let v = 0; v < 5; v++) {
    const vx = w * (0.20 + v * 0.15);
    const topY = h * (0.28 + (v % 2) * 0.06);
    const endY = h * (0.56 + hash1D(v * 31, 22749) * 0.18);
    ctx.strokeStyle = 'rgb(32,52,24)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(vx, topY);
    ctx.quadraticCurveTo(vx + (v % 2 === 0 ? 12 : -12), (topY + endY) * 0.5, vx, endY);
    ctx.stroke();
  }

  // Layered multi-tier emergent jungle crown with rich 5-tone PS1 leaf clusters
  const tiers: Array<[number, number, number, number, number]> = [
    [0.50, 0.13, 0.43, 0.105, 140],
    [0.22, 0.23, 0.24, 0.092, 74],
    [0.78, 0.23, 0.24, 0.092, 74],
    [0.48, 0.29, 0.35, 0.095, 102],
    [0.29, 0.39, 0.21, 0.082, 58],
    [0.71, 0.39, 0.21, 0.082, 58],
  ];
  for (let i = 0; i < tiers.length; i++) {
    const [fx, fy, frx, fry, cnt] = tiers[i];
    paintEllipticalCluster(
      ctx,
      fx * w,
      fy * h,
      frx * w,
      fry * h,
      cnt,
      22740 + i * 61,
      (roll, ny) => {
        if (snowy && ny < 0.42 && roll > 0.50) return 'rgb(168,178,188)';
        const shade = roll - ny * 0.28;
        if (shade > 0.78) return 'rgb(96,134,64)';
        if (shade > 0.58) return 'rgb(78,122,54)';
        if (shade > 0.38) return 'rgb(44,82,36)';
        if (shade > 0.18) return 'rgb(22,44,20)';
        return 'rgb(14,28,14)';
      },
      16,
      11,
    );
  }
  return downscaleAlphaCut(hi, outW, outH, true, true, RAINFOREST_BARK_PALETTE, barkSnap, RAINFOREST_FOLIAGE_PALETTE);
}

/** Tall golden African savanna grass tuft. */
function buildGoldenGrassTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  for (let i = 0; i < 34; i++) {
    const bx = w * (0.14 + hash1D(i * 19, 23101) * 0.72);
    const lean = (hash1D(i * 31, 23117) - 0.5) * 105;
    const tipY = h * (0.06 + hash1D(i * 43, 23131) * 0.34);
    const r = hash1D(i * 59, 23143);
    ctx.strokeStyle =
      r > 0.68 ? 'rgb(176,152,76)' :
      r > 0.36 ? 'rgb(148,122,54)' : 'rgb(108,88,38)';
    ctx.lineWidth = 6 + r * 5;
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.quadraticCurveTo(bx + lean * 0.45, (h + tipY) * 0.52, bx + lean, tipY);
    ctx.stroke();
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Spiny dry savanna thorn bush. */
function buildThornBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 14; i++) {
    const f = (i / 13) * 2 - 1;
    const tx = cx + f * (96 + hash1D(i * 23, 23201) * 24);
    const ty = h * (0.28 + Math.abs(f) * 0.24 + hash1D(i * 37, 23213) * 0.14);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(74,58,40)' : 'rgb(52,40,28)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx + f * 18, h);
    ctx.quadraticCurveTo(cx + f * 62, h * 0.66, tx, ty);
    ctx.stroke();
    // Little pale thorn twigs
    ctx.strokeStyle = 'rgb(122,102,74)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo((cx + tx) * 0.5, (h + ty) * 0.52);
    ctx.lineTo((cx + tx) * 0.5 + f * 22, (h + ty) * 0.52 - 18);
    ctx.stroke();
  }
  paintEllipticalCluster(
    ctx,
    cx,
    h * 0.58,
    w * 0.38,
    h * 0.22,
    46,
    23241,
    (roll) => roll > 0.6 ? 'rgb(122,122,60)' : roll > 0.3 ? 'rgb(76,84,38)' : 'rgb(56,62,28)',
    11,
    7,
  );
  return downscaleAlphaCut(hi, out, out, true, false, CITRUS_BARK_PALETTE, null, SAVANNA_FOLIAGE_PALETTE);
}

/** Sculpted red-clay PS1 African savanna termite mound. */
function buildTermiteMoundTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  const grad = ctx.createLinearGradient(cx - 88, 0, cx + 88, 0);
  grad.addColorStop(0.0, 'rgb(96,52,32)');
  grad.addColorStop(0.36, 'rgb(148,84,50)');
  grad.addColorStop(0.68, 'rgb(166,98,60)');
  grad.addColorStop(1.0, 'rgb(88,46,28)');
  ctx.fillStyle = grad;

  // Main spire + two side buttress chimneys
  ctx.beginPath();
  ctx.moveTo(cx - 98, h);
  ctx.lineTo(cx - 66, h * 0.54);
  ctx.lineTo(cx - 34, h * 0.36);
  ctx.lineTo(cx - 10, h * 0.08);
  ctx.lineTo(cx + 12, h * 0.14);
  ctx.lineTo(cx + 38, h * 0.44);
  ctx.lineTo(cx + 76, h * 0.58);
  ctx.lineTo(cx + 102, h);
  ctx.closePath();
  ctx.fill();

  // Eroded vertical clay ribs & shadows
  ctx.strokeStyle = 'rgba(72,34,20,0.52)';
  ctx.lineWidth = 7;
  for (const ox of [-46, -18, 12, 42]) {
    ctx.beginPath();
    ctx.moveTo(cx + ox * 1.4, h);
    ctx.lineTo(cx + ox * 0.55, h * 0.38);
    ctx.stroke();
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Very sparse brittle dry hot-desert shrub. */
function buildDesertShrubTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const f = (i / 8) * 2 - 1;
    const tx = cx + f * (86 + hash1D(i * 19, 23401) * 20);
    const ty = h * (0.44 + Math.abs(f) * 0.18 + hash1D(i * 31, 23417) * 0.16);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(112,98,74)' : 'rgb(86,74,56)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx + f * 12, h);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.fillStyle = hash1D(i * 43, 23431) > 0.5 ? 'rgb(122,126,86)' : 'rgb(96,102,68)';
    ctx.beginPath();
    ctx.ellipse(tx, ty, 12, 7, f * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Lush broad dark-emerald tropical rainforest fern. */
function buildTropicalFernTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const fronds = 9;
  for (let i = 0; i < fronds; i++) {
    const f = (i / (fronds - 1)) * 2 - 1;
    const tx = cx + f * 116;
    const ty = h * (0.14 + Math.abs(f) * 0.34);
    ctx.strokeStyle = 'rgb(32,62,28)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx, h);
    ctx.quadraticCurveTo(cx + f * 48, h * 0.56, tx, ty);
    ctx.stroke();
    for (let s = 2; s <= 9; s++) {
      const t = s / 10;
      const px = (1 - t) * (1 - t) * cx + 2 * (1 - t) * t * (cx + f * 48) + t * t * tx;
      const py = (1 - t) * (1 - t) * h + 2 * (1 - t) * t * (h * 0.56) + t * t * ty;
      const roll = hash1D(i * 29 + s * 17, 23501);
      ctx.fillStyle = roll > 0.62 ? 'rgb(78,122,54)' : roll > 0.30 ? 'rgb(44,82,36)' : 'rgb(22,44,20)';
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.ellipse(px + side * 14, py, 16 * (1 - t * 0.4), 7, side * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return downscaleAlphaCut(hi, out, out, true, false, RAINFOREST_BARK_PALETTE, null, RAINFOREST_FOLIAGE_PALETTE);
}

/** Dense mossy rainforest liana/vine curtain anchored at ground level. */
function buildLianaTexture(): THREE.CanvasTexture {
  const outW = 64;
  const outH = 128;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const x0 = w * (0.18 + i * 0.13);
    const amp = 22 + hash1D(i * 19, 23601) * 20;
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(38,44,26)' : 'rgb(28,36,20)';
    ctx.lineWidth = 9 + hash1D(i * 11, 23609) * 5;
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.bezierCurveTo(x0 + amp, h * 0.33, x0 - amp, h * 0.66, x0 + amp * 0.35, h);
    ctx.stroke();
    // Mossy vine leaves along each hanging rope
    for (let s = 1; s < 14; s++) {
      const t = s / 14;
      const lx = x0 + Math.sin(t * Math.PI * 2.2 + i) * amp * 0.72;
      const ly = t * h;
      const roll = hash1D(i * 41 + s * 13, 23623);
      ctx.fillStyle = roll > 0.6 ? 'rgb(58,102,44)' : roll > 0.25 ? 'rgb(32,62,28)' : 'rgb(14,28,14)';
      ctx.beginPath();
      ctx.ellipse(lx + (roll - 0.5) * 24, ly, 12, 8, roll * 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH, true, false, RAINFOREST_BARK_PALETTE, null, RAINFOREST_FOLIAGE_PALETTE);
}

export interface WarmBiomeRawTextures {
  oliveTreeRaw: THREE.CanvasTexture;
  orangeTreeRaw: THREE.CanvasTexture;
  datePalmRaw: THREE.CanvasTexture;
  datePalmAutumnRaw: THREE.CanvasTexture;
  fanPalmRaw: THREE.CanvasTexture;
  acaciaRaw: THREE.CanvasTexture;
  baobabRaw: THREE.CanvasTexture;
  canopyTreeRaw: THREE.CanvasTexture;
  junglePalmRaw: THREE.CanvasTexture;
  oliveTreeSnowRaw: THREE.CanvasTexture;
  orangeTreeSnowRaw: THREE.CanvasTexture;
  datePalmSnowRaw: THREE.CanvasTexture;
  fanPalmSnowRaw: THREE.CanvasTexture;
  acaciaSnowRaw: THREE.CanvasTexture;
  baobabSnowRaw: THREE.CanvasTexture;
  canopyTreeSnowRaw: THREE.CanvasTexture;
  junglePalmSnowRaw: THREE.CanvasTexture;
  goldenGrass: THREE.CanvasTexture;
  thornBush: THREE.CanvasTexture;
  termiteMound: THREE.CanvasTexture;
  desertShrub: THREE.CanvasTexture;
  tropicalFern: THREE.CanvasTexture;
  liana: THREE.CanvasTexture;
}

export function createWarmBiomeFoliageRaw(): WarmBiomeRawTextures {
  return {
    oliveTreeRaw: buildOliveTreeTexture(false),
    orangeTreeRaw: buildOrangeTreeTexture(false),
    datePalmRaw: buildDatePalmTexture(false, false, false),
    datePalmAutumnRaw: buildDatePalmTexture(false, false, true),
    fanPalmRaw: buildFanPalmTexture(false),
    acaciaRaw: buildAcaciaTexture(false),
    baobabRaw: buildBaobabTexture(false),
    canopyTreeRaw: buildRainforestCanopyTexture(false),
    junglePalmRaw: buildDatePalmTexture(false, true),
    oliveTreeSnowRaw: buildOliveTreeTexture(true),
    orangeTreeSnowRaw: buildOrangeTreeTexture(true),
    datePalmSnowRaw: buildDatePalmTexture(true, false),
    fanPalmSnowRaw: buildFanPalmTexture(true),
    acaciaSnowRaw: buildAcaciaTexture(true),
    baobabSnowRaw: buildBaobabTexture(true),
    canopyTreeSnowRaw: buildRainforestCanopyTexture(true),
    junglePalmSnowRaw: buildDatePalmTexture(true, true),
    goldenGrass: buildGoldenGrassTexture(),
    thornBush: buildThornBushTexture(),
    termiteMound: buildTermiteMoundTexture(),
    desertShrub: buildDesertShrubTexture(),
    tropicalFern: buildTropicalFernTexture(),
    liana: buildLianaTexture(),
  };
}
