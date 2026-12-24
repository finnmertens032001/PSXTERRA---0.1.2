import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../config';
import { stepPlayer, type PlayerState } from '../player/collision';
import type { PlayerControls } from '../player/controls';
import { HeightSampler } from '../terrain/heightSampler';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_WATER,
  BANK_REEDS,
} from '../terrain/mapTypes';
import {
  BIOME_FLORA_TABLE,
  COLD_ONLY_FLORA,
  FLOWER_FLORA,
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_SUNNY_GLADE,
  getSeasonFromDayOfYear,
  MUSHROOM_FLORA,
  WARM_LOWLAND_ZONES,
  type GroundBiomeZone,
  type GroundFloraKey,
  type SeasonId,
} from '../world/biomeEcology';
import {
  fitFallenLogToTerrain,
  generateCellInstances,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_NONE,
  SPECIES_PINE,
  type ForestSample,
} from '../world/forestField';
import { buildCenteredLogGeometry, buildStumpGeometry } from '../world/vegetation';

function makeDummySampler(h = 10): HeightSampler {
  return {
    heightAt: () => h,
    normalAt: (_x: number, _z: number, out: { x: number; y: number; z: number }) => {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return true;
    },
  } as unknown as HeightSampler;
}

describe('fallen log terrain fitting & geometry', () => {
  it('ensures zero points hover above flat, sloped, and gently undulating terrain', () => {
    const terrains: Array<{ name: string; fn: (x: number, z: number) => number }> = [
      { name: 'flat', fn: () => 100 },
      { name: 'sloped hillside', fn: (x, z) => 100 + x * 0.14 - z * 0.08 },
      { name: 'gentle convex hump', fn: (x, z) => 50 + Math.cos(x * 0.25) * 0.12 + Math.sin(z * 0.22) * 0.09 },
    ];

    for (const terr of terrains) {
      for (let yawIdx = 0; yawIdx < 8; yawIdx++) {
        const yaw = (yawIdx / 8) * Math.PI * 2;
        const fit = fitFallenLogToTerrain({
          cx: 4,
          cz: -2,
          yaw,
          lengthM: 5.2,
          radiusM: 0.26,
          heightAt: terr.fn,
          sampleCount: 7,
        });
        expect(fit, `${terr.name} yaw=${yaw.toFixed(2)}`).not.toBeNull();
        if (!fit) continue;
        expect(fit.maxHoverM).toBeLessThanOrEqual(0);

        // Verify at 21 evenly spaced points along the log centerline that underside never hovers
        for (let i = 0; i <= 20; i++) {
          const t = i / 20;
          const x = fit.ax + (fit.bx - fit.ax) * t;
          const z = fit.az + (fit.bz - fit.az) * t;
          const centerY = fit.ay + (fit.by - fit.ay) * t;
          const bottomY = centerY - fit.radiusM;
          const groundY = terr.fn(x, z);
          expect(bottomY, `${terr.name} t=${t}`).toBeLessThanOrEqual(groundY + 0.005);
        }
      }
    }
  });

  it('rejects logs spanning ditches, steep slopes, cross-slopes, missing heights, or overlapping trunks', () => {
    // Deep concave ditch under the middle of the log
    expect(
      fitFallenLogToTerrain({
        cx: 0,
        cz: 0,
        yaw: 0,
        lengthM: 6,
        radiusM: 0.25,
        heightAt: (_x, z) => (Math.abs(z) < 1.5 ? 9.0 : 10.0),
      }),
    ).toBeNull();

    // Steep lengthwise slope (> 20 deg)
    expect(
      fitFallenLogToTerrain({
        cx: 0,
        cz: 0,
        yaw: 0,
        lengthM: 5,
        radiusM: 0.22,
        heightAt: (_x, z) => z * 0.55,
      }),
    ).toBeNull();

    // Steep sideways cross-slope (> 24 deg)
    expect(
      fitFallenLogToTerrain({
        cx: 0,
        cz: 0,
        yaw: 0,
        lengthM: 5,
        radiusM: 0.22,
        heightAt: (x) => x * 0.7,
      }),
    ).toBeNull();

    // Missing height sample at one end
    expect(
      fitFallenLogToTerrain({
        cx: 0,
        cz: 0,
        yaw: 0,
        lengthM: 5,
        radiusM: 0.22,
        heightAt: (_x, z) => (z > 2.0 ? null : 10),
      }),
    ).toBeNull();

    // Overlapping tree trunk near log segment
    expect(
      fitFallenLogToTerrain({
        cx: 0,
        cz: 0,
        yaw: 0,
        lengthM: 5,
        radiusM: 0.25,
        heightAt: () => 10,
        obstacles: [{ x: 0.2, z: 1.0, radius: 0.35 }],
      }),
    ).toBeNull();
  });

  it('builds centered capped log & root-flared stump geometries with bark/heartwood vertex colors', () => {
    const logGeo = buildCenteredLogGeometry();
    logGeo.computeBoundingBox();
    const bb = logGeo.boundingBox!;
    expect(bb.min.z).toBeLessThan(-0.45);
    expect(bb.max.z).toBeGreaterThan(0.45);
    expect(Math.abs(bb.min.z + bb.max.z)).toBeLessThan(0.15);
    expect(logGeo.getAttribute('color')).toBeDefined();
    expect(logGeo.getAttribute('normal')).toBeDefined();
    logGeo.dispose();

    const stumpGeo = buildStumpGeometry();
    stumpGeo.computeBoundingBox();
    const sb = stumpGeo.boundingBox!;
    expect(sb.min.y).toBeCloseTo(0, 3);
    expect(sb.max.y).toBeGreaterThanOrEqual(0.95);
    expect(stumpGeo.getAttribute('color')).toBeDefined();

    // Verify outward triangle winding so FrontSide never culls the camera-facing side
    const assertOutward = (posArr: ArrayLike<number>, center: [number, number, number], label: string) => {
      for (let i = 0; i < posArr.length; i += 9) {
        const ax = posArr[i], ay = posArr[i + 1], az = posArr[i + 2];
        const bx = posArr[i + 3], by = posArr[i + 4], bz = posArr[i + 5];
        const cx = posArr[i + 6], cy = posArr[i + 7], cz = posArr[i + 8];
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const mx = (ax + bx + cx) / 3 - center[0];
        const my = (ay + by + cy) / 3 - center[1];
        const mz = (az + bz + cz) / 3 - center[2];
        expect(nx * mx + ny * my + nz * mz, `${label} tri ${i / 9}`).toBeGreaterThan(0);
      }
    };
    const logGeo2 = buildCenteredLogGeometry();
    assertOutward(logGeo2.getAttribute('position').array, [0, 0, 0], 'log');
    logGeo2.dispose();
    assertOutward(stumpGeo.getAttribute('position').array, [0, 0.35, 0], 'stump');
    stumpGeo.dispose();
  });

  it('collides player against a fitted fallen log capsule and allows jumping over it', () => {
    const fit = fitFallenLogToTerrain({
      cx: 0,
      cz: -3,
      yaw: Math.PI * 0.5, // runs along X axis at z=-3
      lengthM: 6,
      radiusM: 0.30,
      heightAt: () => 10,
    })!;
    expect(fit).not.toBeNull();

    const sampler = makeDummySampler(10);
    const controls = {
      yaw: 0,
      pitch: 0,
      flyMode: false,
      input: {
        forward: false,
        back: false,
        left: false,
        right: false,
        jump: false,
        run: false,
        crouch: false,
        swimSprint: false,
      },
    } as unknown as PlayerControls;
    const state: PlayerState = {
      x: 0,
      y: 10 + DEFAULT_CONFIG.PLAYER_EYE_HEIGHT_M,
      z: -2.85, // overlapping the log capsule at z=-3
      vy: 0,
      grounded: true,
      waitingForTerrain: false,
      slopeDeg: 0,
    };

    stepPlayer(state, controls, sampler, DEFAULT_CONFIG, 0.016, 10, {
      collectLogs: (_px, _pz, _r, out) => {
        out.length = 0;
        out.push({
          ax: fit.ax,
          ay: fit.ay,
          az: fit.az,
          bx: fit.bx,
          by: fit.by,
          bz: fit.bz,
          radius: fit.radiusM,
        });
      },
    });

    // Player pushed cleanly outside log radius + PLAYER_RADIUS_M (0.42 + 0.30 = 0.72)
    expect(Math.abs(state.z - -3)).toBeGreaterThanOrEqual(0.70);

    // Jumping above the log top lets the player clear it without horizontal push-out
    const airState: PlayerState = {
      x: 0,
      y: 10 + DEFAULT_CONFIG.PLAYER_EYE_HEIGHT_M + 0.85,
      z: -2.85,
      vy: 0,
      grounded: false,
      waitingForTerrain: false,
      slopeDeg: 0,
    };
    stepPlayer(airState, controls, sampler, DEFAULT_CONFIG, 0.016, 10, {
      collectLogs: (_px, _pz, _r, out) => {
        out.length = 0;
        out.push({
          ax: fit.ax,
          ay: fit.ay,
          az: fit.az,
          bx: fit.bx,
          by: fit.by,
          bz: fit.bz,
          radius: fit.radiusM,
        });
      },
    });
    expect(airState.z).toBeCloseTo(-2.85, 2);
  });
});

describe('authoritative biome flora table & climate/season gating', () => {
  it('resolves meteorological seasons properly for northern and southern hemispheres', () => {
    expect(getSeasonFromDayOfYear(15, 48)).toBe('winter');
    expect(getSeasonFromDayOfYear(100, 48)).toBe('spring');
    expect(getSeasonFromDayOfYear(200, 48)).toBe('summer');
    expect(getSeasonFromDayOfYear(280, 48)).toBe('autumn');
    expect(getSeasonFromDayOfYear(15, -35)).toBe('summer');
    expect(getSeasonFromDayOfYear(200, -35)).toBe('winter');
  });

  it('never emits any species outside BIOME_FLORA_TABLE across all 12 zones & 4 seasons', () => {
    const cases: Array<{ zone: GroundBiomeZone; sample: ForestSample }> = [
      {
        zone: 'boreal',
        sample: {
          density: 0.78, species: SPECIES_CONIFER, heightM: 22, shrubDensity: 0.82,
          forestType: FOREST_TYPE_BOREAL, biomeCode: BIOME_FOREST, moisture: 0.62, altRatio: 0.55, slopeDeg: 8, waterDistM: 45, absLat: 62,
        },
      },
      {
        zone: 'pineHeath',
        sample: {
          density: 0.72, species: SPECIES_PINE, heightM: 20, shrubDensity: 0.74,
          forestType: FOREST_TYPE_PINE_HEATH, biomeCode: BIOME_FOREST, moisture: 0.45, altRatio: 0.30, slopeDeg: 6, waterDistM: 80, absLat: 48,
        },
      },
      {
        zone: 'mixed',
        sample: {
          density: 0.76, species: SPECIES_BROADLEAF, heightM: 21, shrubDensity: 0.80,
          forestType: FOREST_TYPE_MIXED, biomeCode: BIOME_FOREST, moisture: 0.60, altRatio: 0.38, slopeDeg: 7, waterDistM: 50, absLat: 47,
        },
      },
      {
        zone: 'broadleaf',
        sample: {
          density: 0.80, species: SPECIES_BROADLEAF, heightM: 24, shrubDensity: 0.85,
          forestType: FOREST_TYPE_BROADLEAF, biomeCode: BIOME_FOREST, moisture: 0.64, altRatio: 0.22, slopeDeg: 5, waterDistM: 40, absLat: 38, tempNorm: 0.76,
        },
      },
      {
        zone: 'subalpine',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.65,
          biomeCode: BIOME_GRASS, moisture: 0.52, altRatio: 0.90, slopeDeg: 14, waterDistM: 90, absLat: 46,
        },
      },
      {
        zone: 'alpine',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.55,
          biomeCode: BIOME_GRASS, moisture: 0.46, altRatio: 1.08, slopeDeg: 16, waterDistM: 120, absLat: 46,
        },
      },
      {
        zone: 'riparian',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.3,
          biomeCode: BIOME_GRASS, bankCode: BANK_REEDS, bankWeight: 0.9, moisture: 0.88, altRatio: 0.2, slopeDeg: 2, waterDistM: 3,
        },
      },
      {
        zone: 'meadow',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.2,
          biomeCode: BIOME_GRASS, moisture: 0.55, altRatio: 0.2, slopeDeg: 4, waterDistM: 70, absLat: 35, tempNorm: 0.78,
        },
      },
      {
        zone: 'sunnyGlade',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.65,
          forestType: FOREST_TYPE_SUNNY_GLADE, biomeCode: BIOME_GRASS, moisture: 0.58, altRatio: 0.25, slopeDeg: 3, waterDistM: 60, absLat: 40,
        },
      },
      {
        zone: 'rock',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.1,
          biomeCode: BIOME_ROCK, moisture: 0.22, altRatio: 0.3, slopeDeg: 22, waterDistM: 80, absLat: 32, tempNorm: 0.82,
        },
      },
      {
        zone: 'sand',
        sample: {
          density: 0.0, species: SPECIES_NONE, heightM: 0, shrubDensity: 0.05,
          biomeCode: BIOME_SAND, moisture: 0.18, altRatio: 0.1, slopeDeg: 3, waterDistM: 12, absLat: 28, tempNorm: 0.88,
        },
      },
      {
        zone: 'snow',
        sample: {
          density: 0.55, species: SPECIES_CONIFER, heightM: 16, shrubDensity: 0.85,
          biomeCode: BIOME_FOREST, moisture: 0.55, altRatio: 0.96, slopeDeg: 10, waterDistM: 60, snowCoverage: 0.92, snowDeep: 0.85,
        },
      },
    ];

    const seasons: SeasonId[] = ['spring', 'summer', 'autumn', 'winter'];
    for (const c of cases) {
      const allowed = new Set<GroundFloraKey>(BIOME_FLORA_TABLE[c.zone]);
      for (const season of seasons) {
        const items = generateCellInstances({
          cellX: 1,
          cellZ: -1,
          cellSizeM: 64,
          band: 'near',
          densityScale: 1.25,
          maxInstances: 1600,
          seed: 31337,
          sampleAt: () => ({ ...c.sample, season }),
        });
        for (const inst of items) {
          if (!inst.isUndergrowth || !inst.groundKind) continue;
          const k = inst.groundKind as GroundFloraKey;
          expect(allowed.has(k), `zone=${c.zone} season=${season} leaked kind=${k}`).toBe(true);
          if (c.zone === 'snow') {
            expect(FLOWER_FLORA.has(k), `flower ${k} leaked into snow`).toBe(false);
            expect(MUSHROOM_FLORA.has(k), `mushroom ${k} leaked into snow`).toBe(false);
            expect(k === 'fern' || k === 'fernShade' || k === 'reed' || k === 'sedge').toBe(false);
          }
          if (WARM_LOWLAND_ZONES.has(c.zone)) {
            expect(COLD_ONLY_FLORA.has(k), `cold plant ${k} leaked into warm zone ${c.zone}`).toBe(false);
          }
          if (season === 'winter') {
            expect(FLOWER_FLORA.has(k), `flower ${k} leaked into winter`).toBe(false);
            expect(MUSHROOM_FLORA.has(k) && k !== 'mushroomShelf', `ground mushroom ${k} leaked into winter`).toBe(false);
          }
          if (MUSHROOM_FLORA.has(k)) {
            expect(inst.widthM / Math.max(0.01, inst.heightM), `mushroom ${k} stretched horizontally`).toBeLessThanOrEqual(1.25);
          }
        }
      }
    }
  });

  it('blocks mushrooms on dry or unshaded ground and emits zero flora on excluded roads, buildings, water, or cliffs', () => {
    const dryForest = generateCellInstances({
      cellX: 0,
      cellZ: 0,
      cellSizeM: 64,
      band: 'near',
      densityScale: 1.2,
      maxInstances: 1400,
      seed: 55,
      sampleAt: () => ({
        density: 0.78,
        species: SPECIES_PINE,
        heightM: 20,
        shrubDensity: 0.8,
        forestType: FOREST_TYPE_PINE_HEATH,
        biomeCode: BIOME_FOREST,
        moisture: 0.22,
        altRatio: 0.3,
        slopeDeg: 6,
        waterDistM: 80,
      }),
    });
    for (const inst of dryForest) {
      if (inst.groundKind) {
        expect(MUSHROOM_FLORA.has(inst.groundKind as GroundFloraKey)).toBe(false);
      }
    }

    const excluded = generateCellInstances({
      cellX: 0,
      cellZ: 0,
      cellSizeM: 64,
      band: 'near',
      densityScale: 1.2,
      maxInstances: 1400,
      seed: 55,
      sampleAt: () => ({
        density: 0.8,
        species: SPECIES_BROADLEAF,
        heightM: 20,
        shrubDensity: 0.8,
        biomeCode: BIOME_FOREST,
        isExcluded: true,
      }),
    });
    expect(excluded.length).toBe(0);

    const cliff = generateCellInstances({
      cellX: 0,
      cellZ: 0,
      cellSizeM: 64,
      band: 'near',
      densityScale: 1.2,
      maxInstances: 1400,
      seed: 55,
      sampleAt: () => ({
        density: 0.0,
        species: SPECIES_NONE,
        heightM: 0,
        shrubDensity: 0.6,
        biomeCode: BIOME_ROCK,
        slopeDeg: 45,
        waterDistM: 50,
      }),
    });
    expect(cliff.length).toBe(0);

    const water = generateCellInstances({
      cellX: 0,
      cellZ: 0,
      cellSizeM: 64,
      band: 'near',
      densityScale: 1.2,
      maxInstances: 1400,
      seed: 55,
      sampleAt: () => ({
        density: 0.0,
        species: SPECIES_NONE,
        heightM: 0,
        shrubDensity: 0.6,
        biomeCode: BIOME_WATER,
        waterDistM: -3,
      }),
    });
    expect(water.length).toBe(0);
  });
});
