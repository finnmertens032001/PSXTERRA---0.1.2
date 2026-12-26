/**
 * Authentic late-1990s / early-2000s PS1/PS2 pixel-art crossed-plane tree textures
 * for regional ecological species (Max Payne / MU Online S2-S5 / MediEvil aesthetic).
 *
 * STRICT TEXTURE SIZE: Every species texture is authored directly at 32x32 pixels
 * with strict 1-bit alpha cutoff (0 or 255), zero detached floating islands,
 * and nearest-filtered crisp pixel silhouettes.
 *
 * Distinct silhouettes (not recolored copies):
 *  - Western hemlock   (Tsuga heterophylla)   : slender tapered pyramid, drooping/nodding top leader, lacy teal-green boughs
 *  - Douglas-fir       (Pseudotsuga menziesii): towering massive tiered cone over thick visible furrowed reddish-brown trunk
 *  - Sitka spruce      (Picea sitchensis)     : broad-based spiky tiered blue-green conifer with drooping lower skirts
 *  - Western redcedar  (Thuja plicata)        : flared fluted cinnamon buttress trunk + draping bronze-emerald curtains
 *  - Red alder         (Alnus rubra)          : pale grey-mottled slender trunk + airy rounded yellow-green broadleaf crown
 *  - Siberian spruce   (Picea obovata)        : ultra-narrow snow-shedding needle spire packed with steep drooping whorls
 */

import * as THREE from 'three';
import { hash2D } from '../core/noise';
import { makeCanvas } from './texUtils';

const TEX_SIZE = 32;

type RGBA = readonly [number, number, number];

function setPx(data: Uint8ClampedArray, x: number, y: number, rgb: RGBA): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= TEX_SIZE || iy < 0 || iy >= TEX_SIZE) return;
  const o = (iy * TEX_SIZE + ix) * 4;
  data[o] = rgb[0];
  data[o + 1] = rgb[1];
  data[o + 2] = rgb[2];
  data[o + 3] = 255;
}

function getAlpha(data: Uint8ClampedArray, x: number, y: number): number {
  if (x < 0 || x >= TEX_SIZE || y < 0 || y >= TEX_SIZE) return 0;
  return data[(y * TEX_SIZE + x) * 4 + 3];
}

/** Strips any isolated floating pixels so silhouettes read cohesively with zero noise specks. */
function cleanDetachedPixels(data: Uint8ClampedArray): void {
  const visited = new Uint8Array(TEX_SIZE * TEX_SIZE);
  // Flood-fill from all opaque pixels on the bottom two rows (grounded trunk base)
  const stack: number[] = [];
  for (let y = TEX_SIZE - 2; y < TEX_SIZE; y++) {
    for (let x = 0; x < TEX_SIZE; x++) {
      const i = y * TEX_SIZE + x;
      if (data[i * 4 + 3] >= 128) {
        visited[i] = 1;
        stack.push(i);
      }
    }
  }
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const cx = cur % TEX_SIZE;
    const cy = Math.floor(cur / TEX_SIZE);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= TEX_SIZE || ny < 0 || ny >= TEX_SIZE) continue;
        const ni = ny * TEX_SIZE + nx;
        if (!visited[ni] && getAlpha(data, nx, ny) >= 128) {
          visited[ni] = 1;
          stack.push(ni);
        }
      }
    }
  }
  for (let i = 0; i < TEX_SIZE * TEX_SIZE; i++) {
    if (!visited[i]) {
      data[i * 4] = 0;
      data[i * 4 + 1] = 0;
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 0;
    } else {
      data[i * 4 + 3] = 255;
    }
  }
}

function finalize32Texture(data: Uint8ClampedArray): THREE.CanvasTexture {
  cleanDetachedPixels(data);
  const { canvas, ctx } = makeCanvas(TEX_SIZE, TEX_SIZE);
  const img = ctx.createImageData(TEX_SIZE, TEX_SIZE);
  img.data.set(data);
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function shadePick(
  roll: number,
  palette: readonly RGBA[],
  snowy: boolean,
  snowChance: number,
): RGBA {
  if (snowy && roll > 1.0 - snowChance) {
    return roll > 1.0 - snowChance * 0.4 ? [196, 206, 214] : [148, 160, 170];
  }
  const idx = Math.max(0, Math.min(palette.length - 1, Math.floor(roll * palette.length)));
  return palette[idx];
}

/** Western hemlock: slender graceful pyramid with drooping/nodding top leader and feathery dark coastal green boughs. */
function buildWesternHemlock32(snowy: boolean): THREE.CanvasTexture {
  const data = new Uint8ClampedArray(TEX_SIZE * TEX_SIZE * 4);
  const trunk: readonly RGBA[] = [
    [38, 30, 26],
    [54, 42, 34],
    [70, 56, 46],
  ];
  const foliage: readonly RGBA[] = [
    [18, 34, 24],
    [26, 48, 33],
    [36, 62, 42],
    [46, 76, 48],
    [58, 88, 56],
  ];
  // Slim straight trunk with subtle base flare
  for (let y = 5; y < 32; y++) {
    const hw = y >= 28 ? 2 : y >= 24 ? 1 : 0;
    for (let dx = -hw; dx <= hw; dx++) {
      const r = hash2D(16 + dx, y, 4111);
      setPx(data, 16 + dx, y, trunk[Math.floor(r * trunk.length)]);
    }
  }
  // Nodding/drooping signature top leader bending gracefully right
  setPx(data, 16, 4, foliage[3]);
  setPx(data, 16, 3, foliage[4]);
  setPx(data, 17, 2, foliage[3]);
  setPx(data, 18, 2, snowy ? [188, 198, 206] : foliage[2]);
  setPx(data, 19, 3, snowy ? [172, 184, 194] : foliage[1]);

  // Feathery drooping layered whorls from y=5 down to y=27
  for (let y = 5; y <= 27; y++) {
    const t = (y - 5) / 22;
    const tierWave = Math.sin(t * Math.PI * 6.5) * 0.24 + 0.76;
    const halfW = Math.round((1.5 + t * 9.8) * tierWave);
    // Feathery slight droop at outer tips
    for (let dx = -halfW; dx <= halfW; dx++) {
      const dist = Math.abs(dx) / Math.max(1, halfW);
      const n = hash2D(16 + dx, y, 4127);
      if (dist > 0.72 && n < 0.28) continue; // airy lacy edge
      const droopY = dist > 0.65 ? y + 1 : y;
      const litBias = (1 - dist * 0.45) * 0.65 + (1 - t) * 0.25 + n * 0.35 - 0.15;
      const snowC = snowy ? (y % 3 === 0 || dist > 0.45 ? 0.34 : 0.14) : 0;
      setPx(
        data,
        16 + dx,
        Math.min(29, droopY),
        shadePick(Math.max(0, Math.min(0.999, litBias)), foliage, snowy, snowC),
      );
    }
  }
  return finalize32Texture(data);
}

/** Douglas-fir: towering massive tiered cone over thick visible furrowed reddish-brown trunk. */
function buildDouglasFir32(snowy: boolean): THREE.CanvasTexture {
  const data = new Uint8ClampedArray(TEX_SIZE * TEX_SIZE * 4);
  const bark: readonly RGBA[] = [
    [42, 24, 16],
    [66, 36, 22],
    [88, 48, 28],
    [106, 60, 34],
  ];
  const foliage: readonly RGBA[] = [
    [22, 36, 18],
    [32, 52, 24],
    [44, 68, 30],
    [56, 82, 36],
    [70, 96, 44],
  ];
  // Signature tall thick reddish-brown trunk exposed along lower 26%
  for (let y = 2; y < 32; y++) {
    const hw = y >= 28 ? 3 : y >= 20 ? 2 : 1;
    for (let dx = -hw; dx <= hw; dx++) {
      const furrow = (dx === 0 || Math.abs(dx) === 2) ? 0.25 : 0.72;
      const r = Math.min(0.99, furrow * 0.65 + hash2D(16 + dx, y, 4211) * 0.35);
      setPx(data, 16 + dx, y, bark[Math.floor(r * bark.length)]);
    }
  }
  // Distinct horizontal stout tiered boughs stopping cleanly around y=23
  for (let y = 1; y <= 23; y++) {
    const t = (y - 1) / 22;
    const isGapRow = y > 7 && (y % 4 === 0);
    const tierScale = isGapRow ? 0.62 : (y % 4 === 2 ? 1.06 : 0.90);
    const halfW = Math.round((1.2 + Math.pow(t, 0.78) * 10.6) * tierScale);
    for (let dx = -halfW; dx <= halfW; dx++) {
      const dist = Math.abs(dx) / Math.max(1, halfW);
      const n = hash2D(16 + dx, y, 4229);
      if (isGapRow && Math.abs(dx) <= 1 && y >= 15) continue; // reveal thick trunk in gaps
      if (dist > 0.78 && n < 0.22) continue;
      const lit = (1 - t * 0.35) * 0.5 + (1 - dist * 0.4) * 0.25 + n * 0.40 - 0.1;
      const snowC = snowy ? (y % 4 === 1 ? 0.42 : 0.18) : 0;
      setPx(data, 16 + dx, y, shadePick(Math.max(0, Math.min(0.999, lit)), foliage, snowy, snowC));
    }
  }
  return finalize32Texture(data);
}

/** Sitka spruce: broad-based bristly tiered blue-green conifer with sweeping drooping lower skirts. */
function buildSitkaSpruce32(snowy: boolean): THREE.CanvasTexture {
  const data = new Uint8ClampedArray(TEX_SIZE * TEX_SIZE * 4);
  const bark: readonly RGBA[] = [
    [40, 34, 30],
    [60, 50, 44],
    [78, 66, 56],
  ];
  // Distinctive glaucous blue-green Sitka needles
  const foliage: readonly RGBA[] = [
    [18, 38, 34],
    [28, 56, 48],
    [38, 72, 60],
    [52, 88, 72],
    [66, 102, 84],
  ];
  // Flared scaly trunk
  for (let y = 3; y < 32; y++) {
    const hw = y >= 29 ? 3 : y >= 25 ? 2 : 1;
    for (let dx = -hw; dx <= hw; dx++) {
      setPx(data, 16 + dx, y, bark[Math.floor(hash2D(16 + dx, y, 4313) * bark.length)]);
    }
  }
  // Pointed sharp crown rising to y=0, sweeping broad bristly skirts to y=28
  for (let y = 0; y <= 28; y++) {
    const t = y / 28;
    const bristle = (y % 3 === 0) ? 1.12 : (y % 3 === 1 ? 0.86 : 0.64);
    const halfW = Math.round((0.6 + Math.pow(t, 0.92) * 12.2) * bristle);
    for (let dx = -halfW; dx <= halfW; dx++) {
      const dist = Math.abs(dx) / Math.max(1, halfW);
      const n = hash2D(16 + dx, y, 4337);
      if (dist > 0.75 && n < 0.20) continue;
      // Outer lower boughs curl gently upward at tips like Sitka spruce skirts
      const skirtY = t > 0.5 && dist > 0.65 ? Math.max(0, y - 1) : y;
      const lit = (1 - t * 0.28) * 0.48 + (dist > 0.55 ? 0.22 : 0.1) + n * 0.40 - 0.08;
      const snowC = snowy ? (y % 3 === 0 ? 0.40 : 0.16) : 0;
      setPx(data, 16 + dx, skirtY, shadePick(Math.max(0, Math.min(0.999, lit)), foliage, snowy, snowC));
    }
  }
  return finalize32Texture(data);
}

/** Western redcedar: flared fluted cinnamon buttress trunk + draping vertical scale-leaf curtains. */
function buildWesternRedcedar32(snowy: boolean): THREE.CanvasTexture {
  const data = new Uint8ClampedArray(TEX_SIZE * TEX_SIZE * 4);
  const bark: readonly RGBA[] = [
    [54, 28, 18],
    [82, 42, 24],
    [110, 58, 32],
    [128, 72, 40],
  ];
  const foliage: readonly RGBA[] = [
    [24, 38, 19],
    [36, 56, 26],
    [50, 74, 34],
    [66, 90, 42],
    [82, 98, 48], // warm bronze-emerald tips
  ];
  // Prominent flared fluted reddish-cinnamon buttress base
  for (let y = 5; y < 32; y++) {
    const hw = y >= 29 ? 4 : y >= 26 ? 3 : y >= 22 ? 2 : 1;
    for (let dx = -hw; dx <= hw; dx++) {
      const flute = Math.abs(dx) % 2 === 0 ? 0.72 : 0.28;
      const r = Math.min(0.99, flute * 0.7 + hash2D(16 + dx, y, 4417) * 0.3);
      setPx(data, 16 + dx, y, bark[Math.floor(r * bark.length)]);
    }
  }
  // Rounded-conical top curving down into draping vertical curtains
  for (let y = 2; y <= 25; y++) {
    const t = (y - 2) / 23;
    const widthCurve = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.74);
    const halfW = Math.round(2.0 + widthCurve * 10.6);
    for (let dx = -halfW; dx <= halfW; dx++) {
      const dist = Math.abs(dx) / Math.max(1, halfW);
      const n = hash2D(16 + dx, y, 4441);
      // Draping vertical curtain gaps near bottom of each scalloped layer
      const curtainWave = Math.sin((16 + dx) * 1.15) * 0.5 + 0.5;
      if (t > 0.65 && curtainWave < 0.32 && y > 22) continue;
      if (dist > 0.80 && n < 0.24) continue;
      const lit = (1 - dist * 0.35) * 0.52 + (y < 10 ? 0.16 : 0) + n * 0.42 - 0.08;
      const snowC = snowy ? (curtainWave > 0.6 ? 0.34 : 0.14) : 0;
      setPx(data, 16 + dx, y, shadePick(Math.max(0, Math.min(0.999, lit)), foliage, snowy, snowC));
      // Hang short vertical tassel pixels beneath draping fronds
      if (t > 0.45 && y < 24 && curtainWave > 0.68 && dist > 0.35 && n > 0.45) {
        setPx(data, 16 + dx, y + 1, snowy && n > 0.82 ? [176, 188, 198] : foliage[1]);
      }
    }
  }
  return finalize32Texture(data);
}

/** Red alder: pale grey-silver mottled smooth slender trunk + airy rounded yellow-green broadleaf crown. */
function buildRedAlder32(bare: boolean): THREE.CanvasTexture {
  const data = new Uint8ClampedArray(TEX_SIZE * TEX_SIZE * 4);
  const bark: readonly RGBA[] = [
    [94, 92, 86],
    [122, 120, 112],
    [146, 142, 134],
    [76, 74, 68],
  ];
  const leaves: readonly RGBA[] = [
    [40, 68, 28],
    [56, 90, 36],
    [74, 114, 46],
    [96, 136, 56],
    [118, 154, 68],
  ];
  // Pale slender slightly curving trunk splitting into a gentle V fork
  for (let y = 10; y < 32; y++) {
    const sway = Math.round(Math.sin((32 - y) * 0.14) * 0.8);
    const hw = y >= 29 ? 2 : 1;
    for (let dx = -hw; dx <= hw; dx++) {
      const mottle = hash2D(16 + dx + sway, y, 4519);
      setPx(data, 16 + dx + sway, y, bark[Math.floor(mottle * bark.length)]);
    }
  }
  // Forked pale limbs visible in both summer gaps and bare winter state
  const branches: ReadonlyArray<readonly [number, number]> = [
    [15, 13], [14, 12], [13, 11], [12, 10], [11, 9], [10, 8],
    [17, 13], [18, 12], [19, 10], [20, 9], [21, 7],
    [16, 10], [16, 8], [15, 6], [17, 6],
    [12, 14], [10, 13], [9, 12],
    [20, 14], [22, 13], [23, 12],
  ];
  for (const [bx, by] of branches) {
    setPx(data, bx, by, bare && hash2D(bx, by, 4549) > 0.68 ? [188, 198, 208] : bark[1]);
  }
  if (bare) {
    // Delicate sparse frosted twigs for winter
    const twigs: ReadonlyArray<readonly [number, number]> = [
      [11, 7], [13, 8], [19, 7], [22, 9], [14, 5], [18, 5], [9, 10], [24, 11],
    ];
    for (const [tx, ty] of twigs) {
      setPx(data, tx, ty, hash2D(tx, ty, 4561) > 0.55 ? [178, 190, 200] : bark[0]);
    }
    return finalize32Texture(data);
  }
  // Airy oval-rounded light green broadleaf crown with visible internal sky gaps
  const lobes: ReadonlyArray<readonly [number, number, number, number]> = [
    [16, 9, 8.2, 6.2],
    [11, 13, 6.0, 5.2],
    [21, 12, 6.2, 5.4],
    [16, 15, 7.6, 5.0],
  ];
  for (let y = 1; y <= 21; y++) {
    for (let x = 3; x <= 29; x++) {
      let inside = false;
      for (const [cx, cy, rx, ry] of lobes) {
        const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (d <= 1.0) {
          inside = true;
          break;
        }
      }
      if (!inside) continue;
      const n = hash2D(x, y, 4591);
      // Natural airy dappled holes inside the alder crown
      if (n < 0.16 && y > 4 && y < 19) continue;
      const lit = (1 - y / 24) * 0.58 + n * 0.48 - 0.12;
      setPx(data, x, y, shadePick(Math.max(0, Math.min(0.999, lit)), leaves, false, 0));
    }
  }
  return finalize32Texture(data);
}

/** Siberian spruce (Picea obovata): ultra-narrow snow-shedding boreal needle spire with steep drooping whorls. */
function buildSiberianSpruce32(snowy: boolean): THREE.CanvasTexture {
  const data = new Uint8ClampedArray(TEX_SIZE * TEX_SIZE * 4);
  const bark: readonly RGBA[] = [
    [32, 26, 22],
    [48, 38, 32],
    [62, 50, 42],
  ];
  const foliage: readonly RGBA[] = [
    [14, 30, 26],
    [22, 46, 40],
    [30, 62, 52],
    [40, 76, 62],
    [52, 90, 72],
  ];
  // Slim dark straight central mast
  for (let y = 1; y < 32; y++) {
    const hw = y >= 28 ? 1 : 0;
    for (let dx = -hw; dx <= hw; dx++) {
      setPx(data, 16 + dx, y, bark[Math.floor(hash2D(16 + dx, y, 4621) * bark.length)]);
    }
  }
  // Very steep narrow candle-like column (max half-width only 5..6 px!)
  for (let y = 0; y <= 28; y++) {
    const t = y / 28;
    const whorl = (y % 2 === 0) ? 1.15 : 0.72;
    const halfW = Math.round((0.4 + Math.pow(t, 0.75) * 5.2) * whorl);
    for (let dx = -halfW; dx <= halfW; dx++) {
      const dist = Math.abs(dx) / Math.max(1, halfW);
      const n = hash2D(16 + dx, y, 4643);
      if (dist > 0.8 && n < 0.22) continue;
      const droopY = dist > 0.55 ? Math.min(30, y + 1) : y;
      const lit = (1 - t * 0.25) * 0.45 + (1 - dist * 0.35) * 0.20 + n * 0.40;
      const snowC = snowy ? (y % 2 === 0 ? 0.52 : 0.26) : 0;
      setPx(data, 16 + dx, droopY, shadePick(Math.max(0, Math.min(0.999, lit)), foliage, snowy, snowC));
    }
  }
  return finalize32Texture(data);
}

export interface RegionalFoliageRawSet {
  westernHemlockRaw: THREE.CanvasTexture;
  douglasFirRaw: THREE.CanvasTexture;
  sitkaSpruceRaw: THREE.CanvasTexture;
  westernRedcedarRaw: THREE.CanvasTexture;
  redAlderRaw: THREE.CanvasTexture;
  siberianSpruceRaw: THREE.CanvasTexture;
  westernHemlockSnowRaw: THREE.CanvasTexture;
  douglasFirSnowRaw: THREE.CanvasTexture;
  sitkaSpruceSnowRaw: THREE.CanvasTexture;
  westernRedcedarSnowRaw: THREE.CanvasTexture;
  redAlderBareRaw: THREE.CanvasTexture;
  siberianSpruceSnowRaw: THREE.CanvasTexture;
}

export function createRegionalFoliageRaw(): RegionalFoliageRawSet {
  return {
    westernHemlockRaw: buildWesternHemlock32(false),
    douglasFirRaw: buildDouglasFir32(false),
    sitkaSpruceRaw: buildSitkaSpruce32(false),
    westernRedcedarRaw: buildWesternRedcedar32(false),
    redAlderRaw: buildRedAlder32(false),
    siberianSpruceRaw: buildSiberianSpruce32(false),
    westernHemlockSnowRaw: buildWesternHemlock32(true),
    douglasFirSnowRaw: buildDouglasFir32(true),
    sitkaSpruceSnowRaw: buildSitkaSpruce32(true),
    westernRedcedarSnowRaw: buildWesternRedcedar32(true),
    redAlderBareRaw: buildRedAlder32(true),
    siberianSpruceSnowRaw: buildSiberianSpruce32(true),
  };
}
