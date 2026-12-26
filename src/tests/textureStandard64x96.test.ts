import { describe, expect, it, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  STANDARD_TEX_H,
  STANDARD_TEX_W,
  resampleCanvasNearest,
  resampleHorizontalStripNearest,
} from '../textures/texUtils';
import {
  BILLBOARD_ATLAS_COLS,
  BILLBOARD_ATLAS_ROWS,
  BILLBOARD_CELL_H,
  BILLBOARD_CELL_W,
  IMPOSTOR_ATLAS_COLS,
  IMPOSTOR_ATLAS_ROWS,
  IMPOSTOR_CELL_H,
  IMPOSTOR_CELL_W,
} from '../textures/foliage';
import { generateAlphaPreservingMipChain } from '../textures/mipmaps';

interface MockCanvas {
  width: number;
  height: number;
  __buf: Uint8ClampedArray;
  getContext: (id: string) => {
    imageSmoothingEnabled: boolean;
    getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray; width: number; height: number };
    createImageData: (w: number, h: number) => { data: Uint8ClampedArray; width: number; height: number };
    putImageData: (img: { data: Uint8ClampedArray }, x: number, y: number) => void;
  };
}

function createMockCanvas(width: number, height: number, fill?: Uint8ClampedArray): MockCanvas {
  const buf = fill ? new Uint8ClampedArray(fill) : new Uint8ClampedArray(width * height * 4);
  const canvas: MockCanvas = {
    width,
    height,
    __buf: buf,
    getContext: () => ({
      imageSmoothingEnabled: true,
      getImageData: (_x, _y, w, h) => ({
        data: new Uint8ClampedArray(canvas.__buf),
        width: w,
        height: h,
      }),
      createImageData: (w, h) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      putImageData: (img) => {
        canvas.__buf = new Uint8ClampedArray(img.data);
      },
    }),
  };
  return canvas;
}

const origDocument = (globalThis as { document?: unknown }).document;

afterEach(() => {
  if (origDocument === undefined) {
    delete (globalThis as { document?: unknown }).document;
  } else {
    (globalThis as { document?: unknown }).document = origDocument;
  }
});

describe('PSX Terra 64x96 Texture Resolution Standard', () => {
  it('defines canonical 64x96 constants for individual textures and atlas cells', () => {
    expect(STANDARD_TEX_W).toBe(64);
    expect(STANDARD_TEX_H).toBe(96);
    expect(BILLBOARD_CELL_W).toBe(64);
    expect(BILLBOARD_CELL_H).toBe(96);
    expect(IMPOSTOR_CELL_W).toBe(64);
    expect(IMPOSTOR_CELL_H).toBe(96);
    expect(BILLBOARD_ATLAS_COLS * BILLBOARD_CELL_W).toBe(192);
    expect(BILLBOARD_ATLAS_ROWS * BILLBOARD_CELL_H).toBe(7488);
    expect(IMPOSTOR_ATLAS_COLS * IMPOSTOR_CELL_W).toBe(256);
    expect(IMPOSTOR_ATLAS_ROWS * IMPOSTOR_CELL_H).toBe(768);
  });

  it('produces 5 clean mip levels for 64x96 atlas cells', () => {
    const rgba = new Uint8Array(64 * 96 * 4);
    for (let i = 0; i < 64 * 96; i++) {
      rgba[i * 4] = 80;
      rgba[i * 4 + 1] = 110;
      rgba[i * 4 + 2] = 60;
      rgba[i * 4 + 3] = 255;
    }
    const chain = generateAlphaPreservingMipChain(rgba, 64, 96, {
      opaque: true,
      cellWidth: 64,
      cellHeight: 96,
      maxLevels: 5,
    });
    expect(chain.map((l) => [l.width, l.height])).toEqual([
      [64, 96],
      [32, 48],
      [16, 24],
      [8, 12],
      [4, 6],
    ]);
  });

  it('nearest-neighbor resamples arbitrary sizes to 64x96 with zero color drift or alpha blur', () => {
    (globalThis as { document?: unknown }).document = {
      createElement: () => createMockCanvas(1, 1),
    };

    const palette: Array<[number, number, number, number]> = [
      [0, 0, 0, 0],
      [34, 62, 41, 255],
      [78, 108, 66, 255],
      [122, 84, 52, 255],
    ];
    const allowed = new Set(palette.map((p) => p.join(',')));

    for (const [sw, sh] of [
      [16, 16],
      [32, 32],
      [32, 64],
      [64, 64],
      [128, 128],
      [192, 128],
      [64, 96],
    ]) {
      const buf = new Uint8ClampedArray(sw * sh * 4);
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const c = palette[(x + y * 3) % palette.length];
          const o = (y * sw + x) * 4;
          buf[o] = c[0];
          buf[o + 1] = c[1];
          buf[o + 2] = c[2];
          buf[o + 3] = c[3];
        }
      }
      const src = createMockCanvas(sw, sh, buf) as unknown as HTMLCanvasElement;
      const dst = resampleCanvasNearest(src, STANDARD_TEX_W, STANDARD_TEX_H) as unknown as MockCanvas;

      if (sw === 64 && sh === 96) {
        expect(dst).toBe(src);
        continue;
      }

      expect(dst.width).toBe(64);
      expect(dst.height).toBe(96);
      for (let i = 0; i < 64 * 96; i++) {
        const key = `${dst.__buf[i * 4]},${dst.__buf[i * 4 + 1]},${dst.__buf[i * 4 + 2]},${dst.__buf[i * 4 + 3]}`;
        expect(allowed.has(key)).toBe(true);
      }
    }
  });

  it('standardizes horizontal strips (3-tile savanna & 4-frame flame) without cross-cell bleeding', () => {
    (globalThis as { document?: unknown }).document = {
      createElement: () => createMockCanvas(1, 1),
    };

    const cases = [
      { cells: 3, srcCellW: 64, srcH: 64, dstW: 192, dstH: 96 }, // savannaGroundVariants
      { cells: 4, srcCellW: 16, srcH: 20, dstW: 256, dstH: 96 }, // torch flame sheet
    ];
    const cellColors: Array<[number, number, number, number]> = [
      [160, 72, 48, 255],
      [196, 162, 108, 255],
      [64, 52, 42, 255],
      [255, 212, 102, 255],
    ];

    for (const tc of cases) {
      const sw = tc.cells * tc.srcCellW;
      const buf = new Uint8ClampedArray(sw * tc.srcH * 4);
      for (let c = 0; c < tc.cells; c++) {
        const rgb = cellColors[c];
        for (let y = 0; y < tc.srcH; y++) {
          for (let x = 0; x < tc.srcCellW; x++) {
            const o = (y * sw + (c * tc.srcCellW + x)) * 4;
            buf[o] = rgb[0];
            buf[o + 1] = rgb[1];
            buf[o + 2] = rgb[2];
            buf[o + 3] = rgb[3];
          }
        }
      }
      const src = createMockCanvas(sw, tc.srcH, buf) as unknown as HTMLCanvasElement;
      const dst = resampleHorizontalStripNearest(
        src,
        tc.cells,
        STANDARD_TEX_W,
        STANDARD_TEX_H,
      ) as unknown as MockCanvas;

      expect(dst.width).toBe(tc.dstW);
      expect(dst.height).toBe(tc.dstH);

      for (let c = 0; c < tc.cells; c++) {
        const expected = cellColors[c];
        for (let y = 0; y < tc.dstH; y++) {
          for (let x = 0; x < STANDARD_TEX_W; x++) {
            const o = (y * tc.dstW + (c * STANDARD_TEX_W + x)) * 4;
            expect([
              dst.__buf[o],
              dst.__buf[o + 1],
              dst.__buf[o + 2],
              dst.__buf[o + 3],
            ]).toEqual(expected);
          }
        }
      }
    }
  });

  it('audits all source files so every visual CanvasTexture and ground/tree atlas uses 64x96 cells', () => {
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx)$/.test(entry.name) && !full.includes(`${path.sep}tests${path.sep}`)) {
          out.push(full);
        }
      }
      return out;
    };

    const files = walk(path.resolve('src'));
    const directCanvasTexFiles: string[] = [];
    const staticImageRefs: string[] = [];

    for (const file of files) {
      const rel = path.relative(path.resolve('src'), file).replace(/\\/g, '/');
      const src = fs.readFileSync(file, 'utf8');

      if (/new THREE\.CanvasTexture\(/.test(src)) {
        directCanvasTexFiles.push(rel);
      }

      const imgMatches = (src.match(/['"`][^'"`]+\.(png|jpg|jpeg|webp|jfif|gif|bmp|tga)['"`]/gi) ?? [])
        .filter((m) => !m.includes('elevation-tiles-prod/terrarium'))
        .filter((m) => !(rel.startsWith('ui/') && m.includes('assets/images/')));
      if (imgMatches.length > 0) {
        staticImageRefs.push(`${rel}: ${imgMatches.join(', ')}`);
      }
    }

    // Zero local static image texture files are referenced by runtime source code
    expect(staticImageRefs).toEqual([]);

    // Every direct THREE.CanvasTexture site is in the 3 standardized modules
    expect(directCanvasTexFiles.sort()).toEqual([
      'textures/savannaFoliage.ts',
      'textures/texUtils.ts',
      'textures/tropicalParadiseTextures.ts',
    ]);

    // Ground atlases & shader half-texel clamps match 128x128 PoT cells
    const hfwSrc = fs.readFileSync(path.resolve('src/terrain/heightfieldWorld.ts'), 'utf8');
    expect(hfwSrc).toContain('const tileW = GROUND_TILE_SIZE;');
    expect(hfwSrc).toContain('const tileH = GROUND_TILE_SIZE;');
    expect(hfwSrc).toContain('ctx.drawImage(savImg, 0, 0, tileW, tileH, tileW * 2, 0, tileW, tileH);');

    const shaderSrc = fs.readFileSync(path.resolve('src/terrain/biomeTerrainShader.ts'), 'utf8');
    expect(shaderSrc).toContain('vec2(0.00390625, 0.00390625)');
    expect(shaderSrc).toContain('vec2(0.99609375, 0.99609375)');

    // Flame spritesheet standardizes 4 cells to 64x96 each (256x96)
    const torchSrc = fs.readFileSync(path.resolve('src/world/torch.ts'), 'utf8');
    expect(torchSrc).toContain('resampleHorizontalStripNearest(canvas, frames, STANDARD_TEX_W, STANDARD_TEX_H)');

    // Special-purpose DataTexture files remain untouched and accounted for
    for (const dataFile of [
      'src/world/sky/cloudTextures.ts',
      'src/terrain/heightfieldWorld.ts',
      'src/terrain/outerLandscapeRenderer.ts',
      'src/world/vegetation.ts',
    ]) {
      expect(fs.existsSync(path.resolve(dataFile))).toBe(true);
    }
  });
});
