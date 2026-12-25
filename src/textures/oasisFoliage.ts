/**
 * Procedural PS1/PS2-style alpha-cut X-plane textures for the Desert Oasis biome:
 *  - pomegranate  — compact knotted oasis shrub-tree with glossy olive leaves & bright crimson fruit
 *  - fig          — broad multi-stemmed lush oasis fig tree with smooth grey bark & lobed green leaves
 *  - oleander     — lush dark-green lance-leaf shrub blooming with vivid pink flower clusters
 *  - tamarisk     — feathery wispy silver-sage desert-margin shrub-tree on reddish-brown twigs
 *  - saltbush     — low crusty silvery-blue-grey shrub for cracked salt-crust clay margins
 *  - camelThorn   — low sprawling spiny yellow-olive undergrowth with pale desert thorns
 *  - fallenFrond  — ground-hugging bundle of dry straw/tan fallen palm fronds
 *
 * Painted at 4x resolution, nearest-downscaled, alpha strictly 0 or 255.
 */

import * as THREE from 'three';
import { hash1D } from '../core/noise';
import { makeCanvas } from './texUtils';
import { downscaleAlphaCut } from './foliage';

function paintCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  count: number,
  seed: number,
  colorFn: (roll: number, ny: number) => string,
  dotRx = 14,
  dotRy = 10,
): void {
  for (let i = 0; i < count; i++) {
    const a = hash1D(i * 37, seed) * Math.PI * 2;
    const d = Math.sqrt(hash1D(i * 53, seed + 19));
    const px = cx + Math.cos(a) * rx * d;
    const py = cy + Math.sin(a) * ry * d;
    const ny = Math.max(0, Math.min(1, (py - (cy - ry)) / Math.max(1, ry * 2)));
    const roll = hash1D(i * 71, seed + 41);
    ctx.fillStyle = colorFn(roll, ny);
    ctx.beginPath();
    ctx.ellipse(px, py, dotRx * (0.7 + roll * 0.6), dotRy * (0.7 + roll * 0.55), a * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Pomegranate shrub-tree: gnarled branching base, dense glossy olive foliage, bright crimson-red fruits. */
function buildPomegranateTexture(): THREE.CanvasTexture {
  const out = 80;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (const [tx, ty, lw] of [
    [cx - 48, h * 0.54, 14],
    [cx + 46, h * 0.52, 13],
    [cx - 8, h * 0.44, 15],
  ] as const) {
    ctx.strokeStyle = 'rgb(76,58,42)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(cx + (tx - cx) * 0.16, h);
    ctx.quadraticCurveTo((cx + tx) * 0.5, h * 0.72, tx, ty);
    ctx.stroke();
  }
  paintCluster(
    ctx,
    cx,
    h * 0.44,
    w * 0.36,
    h * 0.28,
    135,
    31101,
    (roll, ny) => {
      const s = roll - ny * 0.24;
      if (s > 0.70) return 'rgb(96,126,48)';
      if (s > 0.40) return 'rgb(62,92,34)';
      if (s > 0.18) return 'rgb(40,66,24)';
      return 'rgb(26,44,18)';
    },
    14,
    10,
  );
  // Bright ripe crimson-ruby pomegranates nestled in the canopy
  for (let i = 0; i < 16; i++) {
    const a = hash1D(i * 41, 31153) * Math.PI * 2;
    const d = Math.pow(hash1D(i * 59, 31177), 0.55) * 0.78;
    const fx = cx + Math.cos(a) * d * w * 0.31;
    const fy = h * 0.44 + Math.sin(a) * d * h * 0.24;
    const r = 7.5 + hash1D(i * 19, 31193) * 4.2;
    ctx.fillStyle = 'rgb(142,26,28)';
    ctx.beginPath();
    ctx.arc(fx, fy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(198,48,40)';
    ctx.beginPath();
    ctx.arc(fx - r * 0.16, fy - r * 0.18, r * 0.76, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(232,110,74)';
    ctx.beginPath();
    ctx.arc(fx - r * 0.28, fy - r * 0.30, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Fig tree: smooth pale-grey multi-stem trunk + wide lush lobed emerald-olive dome. */
function buildFigTexture(): THREE.CanvasTexture {
  const out = 96;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (const [bx, tx, ty, lw] of [
    [cx - 10, cx - 72, h * 0.48, 18],
    [cx + 12, cx + 76, h * 0.46, 17],
    [cx, cx - 12, h * 0.38, 22],
  ] as const) {
    ctx.strokeStyle = 'rgb(112,102,88)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(bx, h);
    ctx.quadraticCurveTo((bx + tx) * 0.5, h * 0.70, tx, ty);
    ctx.stroke();
    ctx.strokeStyle = 'rgb(142,130,114)';
    ctx.lineWidth = lw * 0.4;
    ctx.beginPath();
    ctx.moveTo(bx - lw * 0.18, h);
    ctx.quadraticCurveTo((bx + tx) * 0.5 - 4, h * 0.70, tx - 3, ty);
    ctx.stroke();
  }
  paintCluster(
    ctx,
    cx,
    h * 0.40,
    w * 0.42,
    h * 0.30,
    180,
    31241,
    (roll, ny) => {
      const s = roll - ny * 0.25;
      if (s > 0.74) return 'rgb(92,130,52)';
      if (s > 0.44) return 'rgb(58,94,38)';
      if (s > 0.20) return 'rgb(36,64,26)';
      return 'rgb(22,42,18)';
    },
    18,
    13,
  );
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Oleander: dense dark-green lance-leaf oasis bush bursting with vivid pink flower clusters. */
function buildOleanderTexture(): THREE.CanvasTexture {
  const out = 72;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 16; i++) {
    const f = (i / 15) * 2 - 1;
    const tx = cx + f * (96 + hash1D(i * 19, 31301) * 28);
    const ty = h * (0.20 + Math.abs(f) * 0.26 + hash1D(i * 31, 31319) * 0.14);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(44,72,36)' : 'rgb(30,54,26)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(cx + f * 18, h);
    ctx.quadraticCurveTo(cx + f * 52, h * 0.62, tx, ty);
    ctx.stroke();
  }
  paintCluster(
    ctx,
    cx,
    h * 0.52,
    w * 0.40,
    h * 0.30,
    118,
    31341,
    (roll, ny) => {
      const s = roll - ny * 0.20;
      if (s > 0.68) return 'rgb(74,106,52)';
      if (s > 0.34) return 'rgb(46,74,34)';
      return 'rgb(26,48,24)';
    },
    14,
    8,
  );
  // Bright pink oleander flower clusters crowning the bush
  for (let i = 0; i < 20; i++) {
    const a = hash1D(i * 37, 31377) * Math.PI * 2;
    const d = Math.pow(hash1D(i * 53, 31391), 0.58) * 0.82;
    const fx = cx + Math.cos(a) * d * w * 0.36;
    const fy = h * 0.44 + Math.sin(a) * d * h * 0.24;
    const r = 7 + hash1D(i * 17, 31399) * 5;
    ctx.fillStyle = i % 3 === 0 ? 'rgb(238,118,162)' : i % 3 === 1 ? 'rgb(220,76,128)' : 'rgb(248,164,196)';
    ctx.beginPath();
    ctx.arc(fx, fy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Tamarisk: feathery wispy dusty silver-sage desert-margin shrub-tree on twisted reddish-brown twigs. */
function buildTamariskTexture(): THREE.CanvasTexture {
  const out = 80;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const f = (i / 11) * 2 - 1;
    const tx = cx + f * (104 + hash1D(i * 29, 31401) * 28);
    const ty = h * (0.16 + Math.abs(f) * 0.26 + hash1D(i * 41, 31419) * 0.14);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(96,60,42)' : 'rgb(70,44,32)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(cx + f * 12, h);
    ctx.quadraticCurveTo(cx + f * 48, h * 0.62, tx, ty);
    ctx.stroke();

    // Wispy feathery plumes along upper branch tips
    for (let p = 0; p < 8; p++) {
      const t = 0.35 + (p / 8) * 0.65;
      const px = cx + f * 12 + (tx - (cx + f * 12)) * t + (hash1D(i * 19 + p, 31451) - 0.5) * 22;
      const py = h + (ty - h) * t + (hash1D(i * 23 + p, 31469) - 0.5) * 18;
      const r = hash1D(i * 31 + p, 31481);
      ctx.fillStyle = r > 0.62 ? 'rgb(142,154,116)' : r > 0.30 ? 'rgb(104,122,82)' : 'rgb(72,88,58)';
      ctx.beginPath();
      ctx.ellipse(px, py, 16, 7, f * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Saltbush: low compact silvery-blue-grey crusty shrub thriving on pale salt-crust clay margins. */
function buildSaltbushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  paintCluster(
    ctx,
    w * 0.5,
    h * 0.66,
    w * 0.42,
    h * 0.26,
    92,
    31541,
    (roll, ny) => {
      const s = roll - ny * 0.22;
      if (s > 0.72) return 'rgb(174,182,164)';
      if (s > 0.42) return 'rgb(132,144,126)';
      if (s > 0.18) return 'rgb(96,108,92)';
      return 'rgb(66,76,66)';
    },
    13,
    9,
  );
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Camel thorn: low sprawling spiny yellow-olive shrub with pale desert thorns. */
function buildCamelThornTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const f = (i / 11) * 2 - 1;
    const tx = cx + f * (96 + hash1D(i * 17, 31601) * 24);
    const ty = h * (0.48 + Math.abs(f) * 0.22 + hash1D(i * 29, 31617) * 0.12);
    ctx.strokeStyle = 'rgb(112,96,68)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx + f * 10, h);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    // Pale straw spines
    ctx.strokeStyle = 'rgb(186,170,126)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo((cx + tx) * 0.55, (h + ty) * 0.56);
    ctx.lineTo((cx + tx) * 0.55 + f * 20, (h + ty) * 0.56 - 16);
    ctx.stroke();
    ctx.fillStyle = hash1D(i * 41, 31633) > 0.45 ? 'rgb(118,122,62)' : 'rgb(88,96,48)';
    ctx.beginPath();
    ctx.ellipse(tx, ty, 12, 7, f * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

/** Fallen palm fronds: low dry golden-tan straw fronds resting on oasis earth. */
function buildFallenFrondTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  ctx.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    const x0 = w * (0.14 + i * 0.14);
    const x1 = w * (0.58 + i * 0.10);
    const y0 = h * (0.94 - (i % 2) * 0.08);
    const y1 = h * (0.64 + (i % 2) * 0.12);
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(154,126,76)' : 'rgb(118,94,54)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, y1 - 14, x1, y1);
    ctx.stroke();
    for (let s = 2; s <= 9; s++) {
      const t = s / 10;
      const px = x0 + (x1 - x0) * t;
      const py = y0 + (y1 - y0) * t - Math.sin(t * Math.PI) * 10;
      ctx.strokeStyle = (s + i) % 2 === 0 ? 'rgb(168,142,88)' : 'rgb(122,98,58)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + 12, py - 18 + (i % 2) * 10);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - 10, py + 14);
      ctx.stroke();
    }
  }
  return downscaleAlphaCut(hi, out, out, true, false);
}

export interface OasisFloraTextures {
  pomegranate: THREE.CanvasTexture;
  fig: THREE.CanvasTexture;
  oleander: THREE.CanvasTexture;
  tamarisk: THREE.CanvasTexture;
  saltbush: THREE.CanvasTexture;
  camelThorn: THREE.CanvasTexture;
  fallenFrond: THREE.CanvasTexture;
}

export function createOasisFloraTextures(): OasisFloraTextures {
  return {
    pomegranate: buildPomegranateTexture(),
    fig: buildFigTexture(),
    oleander: buildOleanderTexture(),
    tamarisk: buildTamariskTexture(),
    saltbush: buildSaltbushTexture(),
    camelThorn: buildCamelThornTexture(),
    fallenFrond: buildFallenFrondTexture(),
  };
}
