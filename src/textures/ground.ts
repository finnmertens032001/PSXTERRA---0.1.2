/**
 * Procedural gritty ground textures & neutral tiling grime detail overlay.
 * Variants (grass, dirt, mud, gravel, snow, rock, sand) derive from shared noise
 * generators + palette tints so startup stays well under 1 second.
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import { EARTHY_TERRAIN_PALETTE, LIMESTONE_SHORE_PALETTE, STONE_PALETTE } from '../style/palettes';
import { fillGroundBiomeBuffer, GROUND_BIOME_PRESETS, type GroundBiomeId } from './groundData';
import { applyGrime, finalizePixelTexture, makeCanvas, makeNearestTexture } from './texUtils';

export interface GroundTextureSet {
  grimeOverlay: THREE.CanvasTexture;
  forestCanopy: THREE.CanvasTexture;
  forestFloor: THREE.CanvasTexture;
  grass: THREE.CanvasTexture;
  dirt: THREE.CanvasTexture;
  mud: THREE.CanvasTexture;
  gravel: THREE.CanvasTexture;
  snow: THREE.CanvasTexture;
  rock: THREE.CanvasTexture;
  sand: THREE.CanvasTexture;
  stoneFloor: THREE.CanvasTexture;
  dispose: () => void;
}

function buildGrimeOverlay(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const coarse = tileableNoise2D((x / size) * 6, (y / size) * 6, 6, 6, 201);
      const med = tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, 307);
      const fine = hash2D(x, y, 409);
      const crack = Math.abs(tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 511) - 0.5) < 0.03 ? -0.18 : 0;
      const lum = Math.max(0.56, Math.min(1.0, 0.8 + (coarse - 0.5) * 0.24 + (med - 0.5) * 0.2 + (fine - 0.5) * 0.14 + crack));
      d[idx] = Math.round(lum * 244);
      d[idx + 1] = Math.round(lum * 249);
      d[idx + 2] = Math.round(lum * 242);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true, { keepSize: true });
}

function buildBiomeGround(biome: GroundBiomeId, size = 128): THREE.CanvasTexture {
  const preset = GROUND_BIOME_PRESETS[biome];
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  fillGroundBiomeBuffer(img.data, size, biome);
  if (biome === 'snow' || biome === 'grass') {
    // Preserve crisp pixel-art grass waves / white blossom flecks and cool snow recesses directly
    ctx.putImageData(img, 0, 0);
    return makeNearestTexture(canvas, true, true, { keepSize: true });
  }
  const palette =
    biome === 'rock' || biome === 'gravel'
      ? LIMESTONE_SHORE_PALETTE
      : preset.useStonePalette
        ? STONE_PALETTE
        : EARTHY_TERRAIN_PALETTE;
  const grimeAmt = biome === 'rock' || biome === 'gravel' ? 0.18 : 0.3;
  applyGrime(img.data, size, size, preset.seed + 71, grimeAmt);
  ctx.putImageData(img, 0, 0);
  const ditherAmt = biome === 'rock' || biome === 'gravel' ? 0.28 : 0.45;
  return finalizePixelTexture(canvas, ctx, palette, ditherAmt, 42, true, true);
}

function buildStoneFloor(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const tile = 32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const gx = Math.floor(x / tile);
      const gy = Math.floor(y / tile);
      const lx = x % tile;
      const ly = y % tile;
      const edge = lx < 2 || ly < 2 || lx > tile - 2 || ly > tile - 2;
      const mossMask = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 601);
      const slabVar = (hash2D(gx, gy, 613) - 0.5) * 24;
      const grit = (tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, 619) - 0.5) * 32;
      const bevel = (lx < 4 || ly < 4) && !edge ? 16 : (lx > tile - 5 || ly > tile - 5) && !edge ? -18 : 0;
      const base = edge ? 30 : 78 + slabVar + grit + bevel;
      const moss = edge && mossMask > 0.48 ? 22 : mossMask > 0.72 ? 12 : 0;
      d[idx] = Math.max(0, Math.min(255, base - moss * 0.4));
      d[idx + 1] = Math.max(0, Math.min(255, base - 4 + moss));
      d[idx + 2] = Math.max(0, Math.min(255, base - 10 - moss * 0.5));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 631, 0.35);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, STONE_PALETTE, 0.5, 40, true, true);
}

function buildForestCanopyTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  // Deep self-shadowed canopy base
  ctx.fillStyle = 'rgb(20, 32, 16)';
  ctx.fillRect(0, 0, size, size);

  // Tileable overlapping tree crowns (3x3 wrapped stamps) with upper highlight & lower shadow relief
  const crownCount = 96;
  for (let i = 0; i < crownCount; i++) {
    const cx = hash2D(i, 1, 7411) * size;
    const cy = hash2D(i, 2, 7417) * size;
    const rad = 5 + hash2D(i, 3, 7433) * 7;
    const tint = hash2D(i, 4, 7451);
    const darkR = Math.round(20 + tint * 14);
    const darkG = Math.round(42 + tint * 24);
    const darkB = Math.round(18 + tint * 10);
    const litR = Math.round(38 + tint * 22);
    const litG = Math.round(74 + tint * 30);
    const litB = Math.round(28 + tint * 12);

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = cx + ox * size;
        const py = cy + oy * size;
        if (px < -rad * 2 || px > size + rad * 2 || py < -rad * 2 || py > size + rad * 2) continue;
        // Shadow drop underneath crown for vertical fake relief
        ctx.fillStyle = 'rgb(14, 22, 11)';
        ctx.beginPath();
        ctx.arc(px + 1.5, py + 2.5, rad * 1.05, 0, Math.PI * 2);
        ctx.fill();
        // Crown body
        ctx.fillStyle = `rgb(${darkR},${darkG},${darkB})`;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
        // Sunlit top-left tuft highlight
        ctx.fillStyle = `rgb(${litR},${litG},${litB})`;
        ctx.beginPath();
        ctx.arc(px - rad * 0.22, py - rad * 0.25, rad * 0.56, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const img = ctx.getImageData(0, 0, size, size);
  applyGrime(img.data, size, size, 7477, 0.28);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, EARTHY_TERRAIN_PALETTE, 0.35, 24, true, true);
}

function buildForestFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const humus = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 7507);
      const soilMed = tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 7511);
      const moss = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 7517);
      const mossEdge = tileableNoise2D((x / size) * 20, (y / size) * 20, 20, 20, 7521);
      const litter = tileableNoise2D((x / size) * 7, (y / size) * 7, 7, 7, 7529);
      const grain = hash2D(x, y, 7523);
      // Ordered 4x4 Bayer threshold for organic PS1 patch dithering right inside the tile
      const bx = x & 3;
      const by = y & 3;
      const bayer = (((bx ^ by) & 1) * 8 + (by & 1) * 4 + ((bx ^ by) & 2) + (by & 2) * 0.5) / 16;

      const mossScore = moss * 0.72 + mossEdge * 0.28;
      const leafScore = litter * 0.75 + soilMed * 0.25;
      const isMoss = mossScore > 0.36 + (bayer - 0.5) * 0.14;
      const isLeafBed = !isMoss && leafScore > 0.62 + (bayer - 0.5) * 0.14;
      const isDampHollow = !isMoss && !isLeafBed && humus < 0.38;

      let r: number;
      let g: number;
      let b: number;
      if (isMoss) {
        // Muted damp woodland moss harmonized with olive-sage meadow grass
        const mLit = mossEdge * 0.65 + grain * 0.35;
        r = 36 + mLit * 26 + humus * 8;
        g = 56 + mLit * 34 + humus * 10;
        b = 24 + mLit * 12;
      } else if (isLeafBed) {
        // Distinct warm russet-brown leaf & needle humus mat
        const lVar = soilMed * 0.6 + grain * 0.4;
        r = 68 + lVar * 34 + litter * 12;
        g = 52 + lVar * 24 + humus * 6;
        b = 24 + lVar * 12;
      } else if (isDampHollow) {
        // Deep dark damp peat / humus
        r = 32 + soilMed * 16 + grain * 8;
        g = 30 + soilMed * 14 + grain * 8;
        b = 18 + soilMed * 8 + grain * 6;
      } else {
        // Earthy mossy forest loam
        r = 46 + humus * 20 + soilMed * 12 + (grain - 0.5) * 10;
        g = 46 + humus * 18 + soilMed * 10 + (grain - 0.5) * 10;
        b = 24 + humus * 8 + soilMed * 6 + (grain - 0.5) * 6;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const drawWrapped = (cx: number, cy: number, pad: number, fn: (px: number, py: number) => void) => {
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = cx + ox * size;
        const py = cy + oy * size;
        if (px < -pad || px > size + pad || py < -pad || py > size + pad) continue;
        fn(px, py);
      }
    }
  };

  // Exposed gnarly surface roots weaving seamlessly across the floor
  ctx.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const rx = hash2D(i, 1, 7603) * size;
    const ry = hash2D(i, 2, 7607) * size;
    const ang = hash2D(i, 3, 7621) * Math.PI * 2;
    const len = 12 + hash2D(i, 4, 7639) * 18;
    const bend = (hash2D(i, 5, 7643) - 0.5) * 8;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;
    const nx = -Math.sin(ang) * bend;
    const ny = Math.cos(ang) * bend;
    drawWrapped(rx, ry, 24, (px, py) => {
      // Dark crevice shadow under root
      ctx.strokeStyle = 'rgb(28,20,14)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(px + 1, py + 1);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx + 1, py + dy * 0.5 + ny + 1, px + dx + 1, py + dy + 1);
      ctx.stroke();
      // Bark-toned root ridge
      ctx.strokeStyle = i % 2 === 0 ? 'rgb(86,62,38)' : 'rgb(70,52,32)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx, py + dy * 0.5 + ny, px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Scattered fallen broadleaf leaves (muted russet, ochre, chestnut, faded gold, olive)
  for (let i = 0; i < 230; i++) {
    const lx = hash2D(i, 1, 7541) * size;
    const ly = hash2D(i, 2, 7547) * size;
    const ang = hash2D(i, 3, 7559) * Math.PI * 2;
    const tone = hash2D(i, 4, 7561);
    const sz = 2.4 + hash2D(i, 5, 7573) * 2.4;
    const col =
      tone > 0.84
        ? 'rgb(138,104,44)' // faded ochre-yellow leaf
        : tone > 0.64
          ? 'rgb(122,74,38)' // muted russet leaf
          : tone > 0.42
            ? 'rgb(96,64,34)' // chestnut dead leaf
            : tone > 0.22
              ? 'rgb(74,56,30)' // dark decayed leaf
              : 'rgb(68,84,36)'; // damp olive leaf
    drawWrapped(lx, ly, 6, (px, py) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgb(30,22,14)';
      ctx.fillRect(-sz * 0.5 + 0.6, -sz * 0.28 + 0.6, sz, sz * 0.56);
      ctx.fillStyle = col;
      ctx.fillRect(-sz * 0.5, -sz * 0.28, sz, sz * 0.56);
      ctx.restore();
    });
  }

  // Criss-crossed fine conifer pine needles (warm dry copper-brown to grey-olive)
  for (let i = 0; i < 220; i++) {
    const nx = hash2D(i, 1, 7703) * size;
    const ny = hash2D(i, 2, 7717) * size;
    const ang = hash2D(i, 3, 7723) * Math.PI;
    const len = 3 + hash2D(i, 4, 7727) * 4.2;
    const tone = hash2D(i, 5, 7741);
    ctx.strokeStyle = tone > 0.68 ? 'rgb(112,80,44)' : tone > 0.30 ? 'rgb(84,62,34)' : 'rgb(58,56,30)';
    ctx.lineWidth = 1.05;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(nx, ny, 8, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Fallen twigs & small woody sticks
  for (let i = 0; i < 42; i++) {
    const tx = hash2D(i, 1, 7817) * size;
    const ty = hash2D(i, 2, 7823) * size;
    const ang = hash2D(i, 3, 7829) * Math.PI;
    const len = 5 + hash2D(i, 4, 7841) * 7;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(tx, ty, 10, (px, py) => {
      ctx.strokeStyle = 'rgb(28,22,16)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px - dx + 0.5, py - dy + 0.8);
      ctx.lineTo(px + dx + 0.5, py + dy + 0.8);
      ctx.stroke();
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(104,80,52)' : 'rgb(78,58,38)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Small rounded forest pebbles & grit flecks
  for (let i = 0; i < 58; i++) {
    const sx = hash2D(i, 1, 7901) * size;
    const sy = hash2D(i, 2, 7907) * size;
    const r = 1.0 + hash2D(i, 3, 7919) * 1.4;
    const tone = hash2D(i, 4, 7927);
    const col = tone > 0.6 ? 'rgb(112,106,92)' : tone > 0.25 ? 'rgb(86,82,70)' : 'rgb(64,62,54)';
    drawWrapped(sx, sy, 4, (px, py) => {
      ctx.fillStyle = 'rgb(26,22,18)';
      ctx.fillRect(px - r * 0.5 + 0.6, py - r * 0.4 + 0.6, r * 1.2, r);
      ctx.fillStyle = col;
      ctx.fillRect(px - r * 0.5, py - r * 0.4, r * 1.2, r);
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 7537, 0.20);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, EARTHY_TERRAIN_PALETTE, 0.24, 20, true, true);
}

function enableGroundMipmaps(tex: THREE.CanvasTexture): THREE.CanvasTexture {
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function createGroundTextures(): GroundTextureSet {
  const grimeOverlay = enableGroundMipmaps(buildGrimeOverlay(128));
  const forestCanopy = enableGroundMipmaps(buildForestCanopyTexture(128));
  const forestFloor = enableGroundMipmaps(buildForestFloorTexture(128));
  const grass = enableGroundMipmaps(buildBiomeGround('grass'));
  const dirt = enableGroundMipmaps(buildBiomeGround('dirt'));
  const mud = enableGroundMipmaps(buildBiomeGround('mud'));
  const gravel = enableGroundMipmaps(buildBiomeGround('gravel'));
  const snow = enableGroundMipmaps(buildBiomeGround('snow'));
  const rock = enableGroundMipmaps(buildBiomeGround('rock'));
  const sand = enableGroundMipmaps(buildBiomeGround('sand'));
  const stoneFloor = enableGroundMipmaps(buildStoneFloor(128));

  return {
    grimeOverlay,
    forestCanopy,
    forestFloor,
    grass,
    dirt,
    mud,
    gravel,
    snow,
    rock,
    sand,
    stoneFloor,
    dispose: () => {
      grimeOverlay.dispose();
      forestCanopy.dispose();
      forestFloor.dispose();
      grass.dispose();
      dirt.dispose();
      mud.dispose();
      gravel.dispose();
      snow.dispose();
      rock.dispose();
      sand.dispose();
      stoneFloor.dispose();
    },
  };
}
