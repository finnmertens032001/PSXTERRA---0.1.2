import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BIOME_FOREST } from '../terrain/mapTypes';
import {
  BIOME_FLORA_TABLE,
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_PINE_HEATH,
  MUSHROOM_FLORA,
  type GroundFloraKey,
} from '../world/biomeEcology';
import {
  generateCellInstances,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_PINE,
  type ForestInstance,
  type ForestSample,
} from '../world/forestField';
import {
  buildBrokenBranchLogGeometry,
  buildCenteredLogGeometry,
  buildGroundMatGeometry,
  buildMossCushionGeometry,
  buildMossyDecayedLogGeometry,
  buildStumpGeometry,
  buildTallSnagStumpGeometry,
} from '../world/vegetation';

function generateGrid(cellSpan: number, seed: number, sample: ForestSample): ForestInstance[] {
  const all: ForestInstance[] = [];
  for (let cz = 0; cz < cellSpan; cz++) {
    for (let cx = 0; cx < cellSpan; cx++) {
      const cell = generateCellInstances({
        cellX: cx,
        cellZ: cz,
        cellSizeM: 64,
        band: 'near',
        densityScale: 1.0,
        maxInstances: 2200,
        seed,
        sampleAt: () => sample,
      });
      for (const inst of cell) all.push(inst);
    }
  }
  return all;
}

function countByKind(items: ForestInstance[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const inst of items) {
    if (!inst.isUndergrowth) continue;
    const k = inst.groundKind ?? 'bush';
    map.set(k, (map.get(k) ?? 0) + 1);
  }
  return map;
}

function assertValidNormalsAndColors(
  geo: ReturnType<typeof buildCenteredLogGeometry>,
  expectColor: boolean,
  label: string,
): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  expect(pos.count, `${label} positions`).toBeGreaterThan(0);
  expect(pos.count % 3, `${label} triangle multiple`).toBe(0);
  expect(norm.count, `${label} normals`).toBe(pos.count);
  expect(uv.count, `${label} uvs`).toBe(pos.count);
  for (let i = 0; i < norm.array.length; i++) {
    expect(Number.isFinite(norm.array[i]), `${label} finite normal`).toBe(true);
  }
  if (expectColor) {
    const col = geo.getAttribute('color');
    expect(col, `${label} color attr`).toBeDefined();
    expect(col.count, `${label} colors`).toBe(pos.count);
  }
}

describe('Forest floor visual restoration & visibility', () => {
  it('registers 10 distinct mushroom varieties including 3 new silhouettes with valid proportions', () => {
    expect(MUSHROOM_FLORA.size).toBe(10);
    for (const k of ['mushroomPale', 'mushroomFlat', 'mushroomHoney'] as const) {
      expect(MUSHROOM_FLORA.has(k), `missing ${k} in MUSHROOM_FLORA`).toBe(true);
    }

    const mixedDamp = generateGrid(4, 2026, {
      density: 0.78,
      species: SPECIES_BROADLEAF,
      heightM: 22,
      shrubDensity: 0.80,
      forestType: FOREST_TYPE_MIXED,
      biomeCode: BIOME_FOREST,
      moisture: 0.76,
      altRatio: 0.28,
      slopeDeg: 6,
      waterDistM: 32,
      season: 'autumn',
      nearRottingWood: true,
    });

    const counts = countByKind(mixedDamp);
    for (const mKey of MUSHROOM_FLORA) {
      expect(counts.get(mKey) ?? 0, `expected visible instances of ${mKey}`).toBeGreaterThan(0);
    }

    for (const inst of mixedDamp) {
      if (inst.groundKind && MUSHROOM_FLORA.has(inst.groundKind as GroundFloraKey)) {
        expect(inst.widthM / Math.max(0.01, inst.heightM)).toBeLessThanOrEqual(1.25);
      }
    }
  });

  it('produces visible moss, biome-appropriate litter, clover, and bark debris across woodland biomes', () => {
    const samples: Record<string, ForestSample> = {
      broadleaf: {
        density: 0.78,
        species: SPECIES_BROADLEAF,
        heightM: 24,
        shrubDensity: 0.82,
        forestType: FOREST_TYPE_BROADLEAF,
        biomeCode: BIOME_FOREST,
        moisture: 0.68,
        altRatio: 0.22,
        slopeDeg: 5,
        waterDistM: 40,
        season: 'autumn',
      },
      mixed: {
        density: 0.78,
        species: SPECIES_BROADLEAF,
        heightM: 22,
        shrubDensity: 0.80,
        forestType: FOREST_TYPE_MIXED,
        biomeCode: BIOME_FOREST,
        moisture: 0.66,
        altRatio: 0.30,
        slopeDeg: 6,
        waterDistM: 45,
        season: 'autumn',
      },
      boreal: {
        density: 0.78,
        species: SPECIES_CONIFER,
        heightM: 22,
        shrubDensity: 0.62,
        forestType: FOREST_TYPE_BOREAL,
        biomeCode: BIOME_FOREST,
        moisture: 0.64,
        altRatio: 0.52,
        slopeDeg: 8,
        waterDistM: 50,
        season: 'autumn',
      },
      pineHeath: {
        density: 0.68,
        species: SPECIES_PINE,
        heightM: 19,
        shrubDensity: 0.68,
        forestType: FOREST_TYPE_PINE_HEATH,
        biomeCode: BIOME_FOREST,
        moisture: 0.52,
        altRatio: 0.28,
        slopeDeg: 6,
        waterDistM: 65,
        season: 'autumn',
      },
    };

    const counts: Record<string, Map<string, number>> = {};
    for (const [biome, sample] of Object.entries(samples)) {
      const items = generateGrid(4, 1337, sample);
      const map = countByKind(items);
      counts[biome] = map;

      const allowed = new Set<GroundFloraKey>(BIOME_FLORA_TABLE[biome as keyof typeof BIOME_FLORA_TABLE]);
      for (const k of map.keys()) {
        expect(allowed.has(k as GroundFloraKey), `${biome} emitted disallowed flora ${k}`).toBe(true);
      }
      expect(map.get('woodlandMoss') ?? 0, `${biome} should have visible woodlandMoss`).toBeGreaterThan(20);
      expect(map.get('barkDebris') ?? 0, `${biome} should have visible barkDebris`).toBeGreaterThan(10);
      expect(map.get('deadBranch') ?? 0, `${biome} should have visible deadBranch`).toBeGreaterThan(10);
    }

    // Distinct deciduous vs conifer litter composition
    expect(counts.broadleaf.get('leafLitter') ?? 0).toBeGreaterThan(20);
    expect(counts.broadleaf.get('coniferLitter') ?? 0).toBe(0);
    expect(counts.broadleaf.get('woodlandClover') ?? 0).toBeGreaterThan(10);

    expect(counts.boreal.get('coniferLitter') ?? 0).toBeGreaterThan(20);
    expect(counts.boreal.get('leafLitter') ?? 0).toBe(0);
    expect(counts.boreal.get('woodlandClover') ?? 0).toBeGreaterThan(5);

    expect(counts.pineHeath.get('coniferLitter') ?? 0).toBeGreaterThan(20);
    expect(counts.pineHeath.get('leafLitter') ?? 0).toBe(0);

    // Mixed forest blends BOTH deciduous leaf litter and conifer needle litter
    expect(counts.mixed.get('leafLitter') ?? 0).toBeGreaterThan(15);
    expect(counts.mixed.get('coniferLitter') ?? 0).toBeGreaterThan(15);
  });

  it('builds varied low-poly deadwood and ground mat geometries with outward winding', () => {
    const matGeo = buildGroundMatGeometry();
    assertValidNormalsAndColors(matGeo, false, 'groundMat');
    const matN = matGeo.getAttribute('normal');
    for (let i = 0; i < matN.count; i++) {
      expect(matN.getY(i)).toBeGreaterThan(0.99);
    }
    matGeo.dispose();

    const mossGeo = buildMossCushionGeometry();
    assertValidNormalsAndColors(mossGeo, false, 'mossCushion');
    mossGeo.computeBoundingBox();
    expect(mossGeo.boundingBox!.max.y).toBeGreaterThan(0.12);
    expect(mossGeo.boundingBox!.min.y).toBeCloseTo(0, 3);
    const mossN = mossGeo.getAttribute('normal');
    for (let i = 0; i < mossN.count; i++) {
      expect(mossN.getY(i)).toBeGreaterThan(0.5);
    }
    mossGeo.dispose();

    const mossyLog = buildMossyDecayedLogGeometry();
    assertValidNormalsAndColors(mossyLog, true, 'mossyLog');
    mossyLog.computeBoundingBox();
    expect(mossyLog.boundingBox!.min.z).toBeLessThan(-0.45);
    expect(mossyLog.boundingBox!.max.z).toBeGreaterThan(0.45);
    mossyLog.dispose();

    const branchLog = buildBrokenBranchLogGeometry();
    assertValidNormalsAndColors(branchLog, true, 'branchLog');
    branchLog.computeBoundingBox();
    expect(branchLog.boundingBox!.max.y).toBeGreaterThan(1.0);
    branchLog.dispose();

    const snag = buildTallSnagStumpGeometry();
    assertValidNormalsAndColors(snag, true, 'tallSnag');
    snag.computeBoundingBox();
    expect(snag.boundingBox!.min.y).toBeCloseTo(0, 3);
    expect(snag.boundingBox!.max.y).toBeGreaterThan(1.1);
    snag.dispose();

    const stdLog = buildCenteredLogGeometry();
    const stdStump = buildStumpGeometry();
    expect(stdLog.getAttribute('position').count).toBeGreaterThan(0);
    expect(stdStump.getAttribute('position').count).toBeGreaterThan(0);
    stdLog.dispose();
    stdStump.dispose();
  });

  it('wires all new flora kinds, deadwood buckets, micro LOD radius, and nearRottingWood in VegetationSystem', () => {
    const vegSrc = readFileSync(resolve('src/world/vegetation.ts'), 'utf8');
    const shaderSrc = readFileSync(resolve('src/terrain/biomeTerrainShader.ts'), 'utf8');

    const microMatch = vegSrc.match(/const MICRO_RADIUS_M\s*=\s*(\d+)/);
    expect(microMatch).not.toBeNull();
    expect(Number(microMatch![1])).toBeGreaterThanOrEqual(60);

    expect(vegSrc).toContain('nearRottingWood?: boolean;');
    expect(vegSrc).toContain('if (ctx.nearRottingWood !== undefined) base.nearRottingWood = ctx.nearRottingWood;');
    expect(vegSrc).toContain('psx-veg-v7-');
    expect(shaderSrc).toContain('psx-biome-terrain-v22-');

    for (const bucket of [
      'nearLogsMossy',
      'nearLogsBranch',
      'nearStumpsSnag',
      'nearBarkDebris',
      'nearMushroomsPale',
      'nearMushroomsFlat',
      'nearMushroomsHoney',
      'nearWoodlandMosses',
      'nearLeafLitters',
      'nearConiferLitters',
      'nearWoodlandClovers',
    ]) {
      expect(vegSrc, `bucket ${bucket} missing from resetBucket`).toContain(`this.resetBucket(this.${bucket});`);
      expect(vegSrc, `bucket ${bucket} missing from appendBucket`).toContain(`this.appendBucket(this.${bucket},`);
      expect(vegSrc, `bucket ${bucket} missing from finalizeBucket`).toContain(`this.finalizeBucket(this.${bucket});`);
      expect(vegSrc, `bucket ${bucket} missing from disposeBucket`).toContain(`this.disposeBucket(this.${bucket});`);
    }
  });

  it('preserves authentic PS1 bark textures on stumps, fallen logs, and crossed-plane tree trunks', () => {
    const snag = buildTallSnagStumpGeometry();
    const snagNorm = snag.getAttribute('normal');
    const snagCol = snag.getAttribute('color');
    const sideCount = 6 * 2 * 3; // 6 segments * 2 tris * 3 verts before top cap
    for (let i = 0; i < sideCount; i++) {
      expect(snagNorm.getY(i), `snag side normal ${i} too upward-facing`).toBeLessThan(0.7);
      expect(snagCol.getX(i), `snag side vertex color ${i} should not be tinted green`).toBeGreaterThanOrEqual(snagCol.getY(i));
    }
    snag.dispose();

    const mossyLog = buildMossyDecayedLogGeometry();
    const logPos = mossyLog.getAttribute('position');
    const logCol = mossyLog.getAttribute('color');
    for (let i = 0; i < logPos.count; i++) {
      if (logPos.getY(i) <= 0.28) {
        expect(logCol.getX(i), `mossy log side/bottom vert ${i} should preserve warm bark`).toBeGreaterThanOrEqual(logCol.getY(i));
      }
    }
    mossyLog.dispose();

    const vegSrc = readFileSync(resolve('src/world/vegetation.ts'), 'utf8');
    expect(vegSrc).toContain('psx-veg-v5-${tag}');
    expect(vegSrc).toContain('smoothstep(0.70, 0.94, vLogUp)');

    const foliageSrc = readFileSync(resolve('src/textures/foliage.ts'), 'utf8');
    expect(foliageSrc).toContain('const BIRCH_BARK_PALETTE');
    expect(foliageSrc).toContain('function snapshotBarkLayer(');
    expect(foliageSrc).toContain('downscaleAlphaCut(hi, outW, outH, false, true, WOOD_PALETTE, barkSnap)');
    expect(foliageSrc).toContain('slender ? BIRCH_BARK_PALETTE : WOOD_PALETTE');
    expect(foliageSrc).toContain('downscaleAlphaCut(hi, outW, outH, true, true, PINE_BARK_PALETTE, barkSnap)');
    expect(foliageSrc).toContain('downscaleAlphaCut(hi, out, out, true, true, WILLOW_BARK_PALETTE, barkSnap)');
    expect((foliageSrc.match(/barkSnap\s*\)/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });
});
