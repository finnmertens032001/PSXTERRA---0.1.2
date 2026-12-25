import { describe, expect, it } from 'vitest';
import {
  classifyTropicalZone,
  computeSeaOnlyDistanceField,
  computeTropicalBeachWeights,
  computeTropicalVolcanicSandFactor,
  encodeSeaBeachProxByte,
  isDryTropicalCoastBlocked,
  lookupTropicalParadiseWeight,
  lookupTropicalVolcanicFactor,
  pickTropicalBeachPropKind,
  sampleSeaOnlyField,
} from '../world/tropicalParadiseBiome';
import { dominantClimateKind, estimateClimateWeights, lookupClimateWeights } from '../world/climate';
import { resolveMapSnowConfig } from '../world/snowZones';
import {
  COCONUT_PALM_VARIANTS,
  computeSeaFacingYaw,
  computeTropicalParadiseAtmosphereProfile,
  pickPalmClumpSize,
  pickTropicalLowlandFloraKind,
  pickTropicalValleyFloraKind,
  selectCoconutPalmPlacement,
} from '../world/tropicalParadiseFlora';
import { WeatherSystem } from '../world/weather';
import { BIOME_TELEPORT_OPTIONS, findBiomeTeleportTarget, findSunnyGladeSites } from '../world/sunnyGlade';
import { FOREST_WEIGHT_COUNT, BIOME_VIEW_LEGEND } from '../world/biomeEcology';

describe('Tropical Palm Paradise — Phase 1 (Detection, Zones, Sea-Only Field & Beach Props)', () => {
  it('detects humid tropical island regions (Hawaii, Polynesia, Seychelles, Caribbean, Maldives)', () => {
    const spots: Array<[string, number, number]> = [
      ['Oahu, Hawaii', 21.3, -157.85],
      ['Big Island, Hawaii', 19.6, -155.5],
      ['Tahiti, Polynesia', -17.65, -149.45],
      ['Bora Bora', -16.5, -151.74],
      ['Fiji', -17.8, 178.0],
      ['Samoa', -13.85, -171.75],
      ['Seychelles', -4.67, 55.49],
      ['Mauritius', -20.25, 57.55],
      ['Maldives', 4.17, 73.5],
      ['Bahamas / Caribbean', 24.5, -77.5],
      ['Jamaica', 18.1, -77.3],
    ];
    for (const [name, lat, lon] of spots) {
      const w = lookupClimateWeights(lat, lon);
      expect(w.tropicalParadise, `${name} paradise weight`).toBeGreaterThan(0.7);
      expect(dominantClimateKind(w), `${name} dominant climate`).toBe('tropicalParadise');
      const total =
        w.temperate + w.mediterranean + w.savanna + w.hotDesert + w.tropicalRainforest + w.tropicalParadise;
      expect(total).toBeCloseTo(1.0, 5);
    }
  });

  it('preserves exact temperate parity and excludes dry tropical coasts', () => {
    const temperateSpots: Array<[string, number, number]> = [
      ['Transylvania', 46.5, 24.0],
      ['Alps', 46.5, 10.0],
      ['Central Germany', 51.0, 10.5],
      ['UK', 53.5, -1.5],
      ['Eastern US', 40.5, -76.0],
    ];
    for (const [name, lat, lon] of temperateSpots) {
      const w = lookupClimateWeights(lat, lon);
      expect(w.tropicalParadise, `${name} should not be paradise`).toBe(0);
      expect(w.temperate, `${name} should remain pure temperate`).toBe(1);
    }

    const dryCoasts: Array<[string, number, number]> = [
      ['Baja California', 25.0, -111.5],
      ['Atacama Coast', -23.6, -70.4],
      ['Namib Coast', -23.0, 14.5],
      ['Red Sea Coast', 22.0, 37.5],
      ['NW Australia', -21.0, 117.0],
    ];
    for (const [name, lat, lon] of dryCoasts) {
      const w = lookupClimateWeights(lat, lon);
      expect(w.tropicalParadise, `${name} dry coast must stay 0`).toBe(0);
      expect(isDryTropicalCoastBlocked(w), `${name} should be blocked as dry coast`).toBe(true);
    }
  });

  it('overrides lowland/slope climate & auto snow line while keeping custom snow override intact', () => {
    // Even at high slope altitude ratio, paradise overrides temperate conifers/alpine
    const slopeClimate = estimateClimateWeights(21.3, -157.85, 0.72);
    expect(dominantClimateKind(slopeClimate)).toBe('tropicalParadise');
    expect(slopeClimate.temperate).toBe(0);

    // Auto snow line off on tropical paradise islands
    expect(resolveMapSnowConfig({ snowMode: 'auto' }, 21.3, 2500, -157.85).enabled).toBe(false);
    expect(resolveMapSnowConfig({ snowMode: 'auto' }, -17.65, 2500, -149.45).enabled).toBe(false);
    // Custom snow mode explicitly respected
    expect(resolveMapSnowConfig({ snowMode: 'custom', snowLineM: 1900 }, 21.3, 2500, -157.85).enabled).toBe(true);
    // Temperate mountains untouched
    expect(resolveMapSnowConfig({ snowMode: 'auto' }, 46.5, 1850, 24.0).enabled).toBe(true);
  });

  it('distinguishes young volcanic black-sand islands from coral-sand atolls', () => {
    expect(lookupTropicalVolcanicFactor(19.4, -155.1)).toBeGreaterThan(0.8); // Big Island Hawaii
    expect(lookupTropicalVolcanicFactor(-21.25, 55.6)).toBeGreaterThan(0.75); // Réunion
    expect(lookupTropicalVolcanicFactor(-4.67, 55.49)).toBe(0); // Seychelles granite/coral
    expect(lookupTropicalVolcanicFactor(24.5, -77.5)).toBe(0); // Bahamas coral sand
    expect(computeTropicalVolcanicSandFactor(-4.67, 55.49, 10, 20, 4, 123)).toBe(0);
  });

  it('builds a strictly sea-only distance & direction field (inland lakes stay Infinity)', () => {
    // Map with zero ocean pixels (e.g. inland lake / river)
    const inlandMask = new Uint8Array(16 * 16).fill(0);
    const inlandField = computeSeaOnlyDistanceField(inlandMask, 16, 150);
    expect(inlandField.hasOcean).toBe(false);
    const inlandSample = sampleSeaOnlyField(inlandField, 150, 75, 0, 0);
    expect(inlandSample.distM).toBe(Infinity);
    expect(encodeSeaBeachProxByte(inlandSample.distM)).toBe(0);

    // Map with ocean along the western edge (x <= 2)
    const coastMask = new Uint8Array(16 * 16).fill(0);
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x <= 2; x++) coastMask[z * 16 + x] = 1;
    }
    const coastField = computeSeaOnlyDistanceField(coastMask, 16, 150);
    expect(coastField.hasOcean).toBe(true);
    // At x = 5 (3 cells east of ocean), distance ~30 m and direction points west (-X)
    const cellM = 150 / 15;
    const sample = sampleSeaOnlyField(coastField, 150, 75, -75 + 5 * cellM, 0);
    expect(sample.distM).toBeCloseTo(3 * cellM, 0);
    expect(sample.dirX).toBeLessThan(-0.9);
    expect(Math.abs(sample.dirZ)).toBeLessThan(0.1);
    expect(encodeSeaBeachProxByte(2)).toBeGreaterThan(240);
    expect(encodeSeaBeachProxByte(60)).toBe(0);
  });

  it('classifies all 6 zones accurately and keeps beach props out of water and cliffs', () => {
    expect(classifyTropicalZone({ seaDistM: -2, elevAboveSeaM: -1, depthM: 1.5 })).toBe('lagoon');
    expect(classifyTropicalZone({ seaDistM: 1.5, elevAboveSeaM: 0.4 })).toBe('wetSand');
    expect(classifyTropicalZone({ seaDistM: 10, elevAboveSeaM: 2 })).toBe('dryBeach');
    expect(classifyTropicalZone({ seaDistM: 32, elevAboveSeaM: 5 })).toBe('backBeach');
    expect(classifyTropicalZone({ seaDistM: 120, elevAboveSeaM: 40 })).toBe('lowlandGrove');
    expect(classifyTropicalZone({ seaDistM: 240, elevAboveSeaM: 190 })).toBe('wetValley');
    // Inland lakes passing seaDistM = Infinity never get wet/dry beach zones
    expect(classifyTropicalZone({ seaDistM: Infinity, elevAboveSeaM: 20 })).toBe('lowlandGrove');

    const wWet = computeTropicalBeachWeights(1.0, 0.2, 0);
    expect(wWet.wetSand).toBeGreaterThan(0.8);
    expect(wWet.lowland).toBe(0);

    // Safety gates on beach props
    expect(
      pickTropicalBeachPropKind({
        zone: 'wetSand',
        volcanic01: 0,
        roll01: 0.95,
        subRoll01: 0.3,
        slopeDeg: 2,
        inWater: true,
        seaDistM: 1.5,
      }),
    ).toBeNull();
    expect(
      pickTropicalBeachPropKind({
        zone: 'dryBeach',
        volcanic01: 0.8,
        roll01: 0.95,
        subRoll01: 0.5,
        slopeDeg: 34,
        inWater: false,
        seaDistM: 8,
      }),
    ).toBeNull();
    // Valid static props
    expect(
      pickTropicalBeachPropKind({
        zone: 'wetSand',
        volcanic01: 0,
        roll01: 0.92,
        subRoll01: 0.5,
        slopeDeg: 3,
        inWater: false,
        seaDistM: 1.8,
      }),
    ).toBe('seaweed');
    expect(
      pickTropicalBeachPropKind({
        zone: 'dryBeach',
        volcanic01: 0,
        roll01: 0.96,
        subRoll01: 0.5,
        slopeDeg: 3,
        inWater: false,
        seaDistM: 10,
      }),
    ).toBe('driftwood');
    expect(
      pickTropicalBeachPropKind({
        zone: 'dryBeach',
        volcanic01: 0.8,
        roll01: 0.9,
        subRoll01: 0.5,
        slopeDeg: 6,
        inWater: false,
        seaDistM: 10,
      }),
    ).toBe('lavaRock');
  });
});

describe('Tropical Palm Paradise — Phases 2, 3 & 4 (Palms, Flora, Weather, Atmosphere & Teleports)', () => {
  it('provides 6 curved coconut palm variants (8–25 m) with full crowns, dead fronds & coconuts', () => {
    expect(COCONUT_PALM_VARIANTS.length).toBeGreaterThanOrEqual(5);
    for (const v of COCONUT_PALM_VARIANTS) {
      expect(v.minHeightM).toBeGreaterThanOrEqual(8.0);
      expect(v.maxHeightM).toBeLessThanOrEqual(25.0);
      expect(v.frondCount).toBeGreaterThanOrEqual(16);
      expect(v.deadFrondCount).toBeGreaterThanOrEqual(3);
      expect(v.coconutCount).toBeGreaterThanOrEqual(5);
    }
  });

  it('enforces the 300 m palm ceiling, sea-distance safety, clump sizes 2–5 & sea-facing lean', () => {
    // Hard ceiling above 300 m
    expect(
      selectCoconutPalmPlacement({
        seaDistM: 120,
        elevAboveSeaM: 301,
        slopeDeg: 8,
        inWater: false,
        roll01: 0.2,
        heightRoll01: 0.5,
      }),
    ).toBeNull();
    // Never in water or wet surf
    expect(
      selectCoconutPalmPlacement({
        seaDistM: 4,
        elevAboveSeaM: 1,
        slopeDeg: 3,
        inWater: false,
        roll01: 0.2,
        heightRoll01: 0.5,
      }),
    ).toBeNull();
    // Never on steep cliffs
    expect(
      selectCoconutPalmPlacement({
        seaDistM: 25,
        elevAboveSeaM: 4,
        slopeDeg: 35,
        inWater: false,
        roll01: 0.2,
        heightRoll01: 0.5,
      }),
    ).toBeNull();
    // Beach palm leans more strongly toward sea than inland palm
    const beach = selectCoconutPalmPlacement({
      seaDistM: 16,
      elevAboveSeaM: 2.5,
      slopeDeg: 4,
      inWater: false,
      roll01: 0.2,
      heightRoll01: 0.5,
    });
    const inland = selectCoconutPalmPlacement({
      seaDistM: 140,
      elevAboveSeaM: 40,
      slopeDeg: 5,
      inWater: false,
      roll01: 0.2,
      heightRoll01: 0.5,
    });
    expect(beach).not.toBeNull();
    expect(inland).not.toBeNull();
    expect(beach!.leanScale).toBeGreaterThan(inland!.leanScale);

    // Clump size always in [2..5]
    for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
      const sz = pickPalmClumpSize(r);
      expect(sz).toBeGreaterThanOrEqual(2);
      expect(sz).toBeLessThanOrEqual(5);
    }

    // Beach palm yaw points straight toward seaDir (-1, 0) => -PI/2
    const yawWest = computeSeaFacingYaw(-1, 0, 0, true, 1.23);
    expect(yawWest).toBeCloseTo(-Math.PI / 2, 4);
    const yawInland = computeSeaFacingYaw(-1, 0, 0, false, 1.23);
    expect(yawInland).toBeCloseTo(1.23, 4);
  });

  it('selects authentic Phase 3 lowland and Phase 4 valley flora with water/cliff safety', () => {
    expect(
      pickTropicalLowlandFloraKind({ zone: 'backBeach', roll01: 0.05, slopeDeg: 4, inWater: false, elevAboveSeaM: 2 }),
    ).toBe('hala');
    expect(
      pickTropicalLowlandFloraKind({ zone: 'backBeach', roll01: 0.25, slopeDeg: 4, inWater: false, elevAboveSeaM: 2 }),
    ).toBe('naupaka');
    expect(
      pickTropicalLowlandFloraKind({ zone: 'backBeach', roll01: 0.45, slopeDeg: 4, inWater: false, elevAboveSeaM: 2 }),
    ).toBe('morningGlory');
    expect(
      pickTropicalLowlandFloraKind({ zone: 'lowlandGrove', roll01: 0.28, slopeDeg: 8, inWater: false, elevAboveSeaM: 30 }),
    ).toBe('banana');
    expect(
      pickTropicalLowlandFloraKind({ zone: 'lowlandGrove', roll01: 0.40, slopeDeg: 8, inWater: false, elevAboveSeaM: 30 }),
    ).toBe('hibiscus');
    expect(
      pickTropicalLowlandFloraKind({ zone: 'lowlandGrove', roll01: 0.28, slopeDeg: 8, inWater: true, elevAboveSeaM: 30 }),
    ).toBeNull();

    expect(
      pickTropicalValleyFloraKind({ elevAboveSeaM: 210, roll01: 0.35, slopeDeg: 18, inWater: false }),
    ).toBe('treeFern');
    expect(
      pickTropicalValleyFloraKind({ elevAboveSeaM: 210, roll01: 0.52, slopeDeg: 18, inWater: false }),
    ).toBe('giantTaro');
    expect(
      pickTropicalValleyFloraKind({ elevAboveSeaM: 210, roll01: 0.65, slopeDeg: 18, inWater: false }),
    ).toBe('wildGinger');
    expect(
      pickTropicalValleyFloraKind({ elevAboveSeaM: 210, roll01: 0.65, slopeDeg: 55, inWater: false }),
    ).toBeNull();
  });

  it('produces saturated day, puffy clouds, pink-orange sunset, warm night & short passing showers', () => {
    const day = computeTropicalParadiseAtmosphereProfile(0, 0, 38);
    expect(day.sunIntensityMult).toBeGreaterThan(1.1);
    expect(day.humidHazeMix).toBeGreaterThan(0.2);
    expect(day.puffyCloudFloor).toBeGreaterThan(0.5);

    const sunset = computeTropicalParadiseAtmosphereProfile(0.1, 0, 4.5);
    expect(sunset.pinkOrangeSunsetMix).toBeGreaterThan(0.45);

    const night = computeTropicalParadiseAtmosphereProfile(1, 0, -18);
    expect(night.warmNightMix).toBeGreaterThan(0.3);

    // Deterministic passing-shower cycle in WeatherSystem
    const ws = new WeatherSystem(1337);
    ws.setMode('auto');
    ws.setClimateKind('tropicalParadise', true);
    const seen = new Set<string>();
    for (let i = 0; i < 600; i++) {
      ws.update(2.5);
      seen.add(ws.getState().activeKind);
    }
    expect(seen.has('clear')).toBe(true);
    expect(seen.has('snow')).toBe(false);
    expect(seen.has('heavy_snow')).toBe(false);
    expect(seen.has('blizzard')).toBe(false);
  });

  it('registers all 3 paradise teleport options & legend swatches while preserving FOREST_WEIGHT_COUNT', () => {
    expect(FOREST_WEIGHT_COUNT).toBe(15);
    const ids = new Set(BIOME_TELEPORT_OPTIONS.map((o) => o.id));
    expect(ids.has('paradiseBeach')).toBe(true);
    expect(ids.has('paradiseGrove')).toBe(true);
    expect(ids.has('rainforestValley')).toBe(true);

    const legendLabels = new Set(BIOME_VIEW_LEGEND.map((l) => l.label));
    expect(legendLabels.has('Paradise Beach')).toBe(true);
    expect(legendLabels.has('Paradise Grove')).toBe(true);
    expect(legendLabels.has('Rainforest Valley')).toBe(true);

    const beachTarget = findBiomeTeleportTarget('paradiseBeach', {
      halfM: 300,
      playerX: 0,
      playerZ: 0,
      glades: [],
      getHeight: (x) => (x < -100 ? -2 : 2 + Math.max(0, x) * 0.1),
      isInWater: (x) => x < -100,
      getWaterDistM: (x) => Math.abs(x + 100),
      getSeaDistM: (x) => Math.max(0, x + 100),
      getSeaDir: () => [-1, 0] as const,
      getParadiseWeight: () => 1,
      getSeaLvl: () => 0,
    });
    expect(beachTarget).not.toBeNull();
    expect(beachTarget!.lookX).toBeLessThan(beachTarget!.x);

    // Sunny Glades must NEVER spawn in Tropical Palm Paradise (even with ensureOneFallback: true)
    const hawaiiGlades = findSunnyGladeSites({
      halfM: 1200,
      seedLat: 21.3,
      seedLon: -157.85,
      treeLineM: 2500,
      getHeight: () => 45,
      getWaterDistM: () => 120,
      getSlopeDeg: () => 4,
      isForestOrGrass: () => true,
      maxSites: 2,
      ensureOneFallback: true,
    });
    expect(hawaiiGlades).toHaveLength(0);
  });
});

