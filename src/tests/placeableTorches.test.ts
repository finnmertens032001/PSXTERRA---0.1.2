import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HotbarState, MAX_TORCH_STACK } from '../world/hotbarState';
import {
  castTorchPlacementRay,
  computeTorchPose,
  raycastPlacedTorch,
  stepTorchRotation,
  TORCH_GROUND_HANDLE_HEIGHT_M,
  TORCH_MAX_SLOPE_LEAN_RAD,
  TORCH_PLACED_LIGHT_POOL_SIZE,
  TORCH_REACH_M,
  TORCH_ROTATE_STEP_RAD,
  updateLightPoolSlots,
  type LightPoolSlotState,
  type RaycastWorldQuery,
} from '../world/torchPlacement';
import { sanitizePlacedTorches } from '../storage/mapStore';

function makeBaseQuery(overrides: Partial<RaycastWorldQuery> = {}): RaycastWorldQuery {
  return {
    heightAt: () => 0,
    normalAt: (_x, _z, out) => {
      out.x = 0; out.y = 1; out.z = 0;
      return true;
    },
    isWaterAt: () => false,
    isSnowAt: () => false,
    mapHalfM: 500,
    trees: [],
    logs: [],
    stumps: [],
    rocks: [],
    ...overrides,
  };
}

describe('Placeable torches stack & controls', () => {
  it('stacks up to 16 torches, consumes one at a time, caps refunds, and hides held state at 0', () => {
    const hb = new HotbarState(0); // torch slot selected
    expect(hb.getTorchCount()).toBe(MAX_TORCH_STACK);
    expect(hb.getTorchCount()).toBe(16);
    expect(hb.isTorchHeld()).toBe(true);

    for (let i = 0; i < 16; i++) {
      expect(hb.consumeTorch()).toBe(true);
    }
    expect(hb.getTorchCount()).toBe(0);
    expect(hb.consumeTorch()).toBe(false);
    expect(hb.isTorchEquipped()).toBe(true);
    expect(hb.isTorchHeld()).toBe(false);

    expect(hb.addTorch(1)).toBe(1);
    expect(hb.isTorchHeld()).toBe(true);
    expect(hb.addTorch(99)).toBe(15);
    expect(hb.getTorchCount()).toBe(16);
    expect(hb.addTorch(1)).toBe(0);
  });

  it('rotates preview in exact 45-degree steps wrapping modulo 360 degrees', () => {
    let r = 0;
    for (let i = 1; i <= 8; i++) {
      r = stepTorchRotation(r, 1);
      if (i < 8) {
        expect(r).toBeCloseTo(i * TORCH_ROTATE_STEP_RAD, 6);
      } else {
        expect(r).toBeCloseTo(0, 6);
      }
    }
  });
});

describe('Surface alignment & placement raycasting', () => {
  it('aligns upright on flat ground, clamps slopes to 30°, and tilts outward from vertical trunks/rock', () => {
    const flat = computeTorchPose('ground', 0, 1, 0, 0);
    expect(flat.isWallMounted).toBe(false);
    expect(flat.upX).toBeCloseTo(0, 5);
    expect(flat.upY).toBeCloseTo(1, 5);
    expect(flat.upZ).toBeCloseTo(0, 5);
    expect(flat.handleScaleY).toBe(1);

    // Steep 60° slope clamped to 30° max lean from vertical
    const sin60 = Math.sin((60 * Math.PI) / 180);
    const cos60 = Math.cos((60 * Math.PI) / 180);
    const slope = computeTorchPose('ground', sin60, cos60, 0, 0);
    expect(slope.isWallMounted).toBe(false);
    const leanRad = Math.acos(slope.upY);
    expect(leanRad).toBeCloseTo(TORCH_MAX_SLOPE_LEAN_RAD, 4);
    expect(slope.upX).toBeGreaterThan(0);

    // Vertical tree trunk angles outward toward hit normal
    const trunk = computeTorchPose('trunk', 0, 0, -1, 0);
    expect(trunk.isWallMounted).toBe(true);
    expect(trunk.upZ).toBeLessThan(-0.3);
    expect(trunk.upY).toBeGreaterThan(0.8);

    // Grass clearance handle height keeps flame safely above low grass
    expect(TORCH_GROUND_HANDLE_HEIGHT_M).toBeGreaterThanOrEqual(0.55);
  });

  it('hits baked instanced tree trunks (returning attachedTreeId), logs, stumps, rocks, ground, and snow', () => {
    const q = makeBaseQuery({
      trees: [{ id: 42, x: 0, baseY: 0, z: 0, heightM: 8, radiusM: 0.4 }],
      logs: [{ ax: 2, ay: 0.2, az: 0, bx: 2, by: 0.2, bz: 2, radius: 0.25 }],
      stumps: [{ x: -2, baseY: 0, z: 0, heightM: 0.8, radiusM: 0.35 }],
      rocks: [{ x: 0, y: 0, z: 2.2, radiusM: 0.6, heightM: 1.0 }],
      isSnowAt: (_x, _z, y) => y >= 10,
    });

    const treeHit = castTorchPlacementRay(0, 1.5, -2.0, 0, 0, 1, q, TORCH_REACH_M);
    expect(treeHit).not.toBeNull();
    expect(treeHit!.surface).toBe('trunk');
    expect(treeHit!.attachedTreeId).toBe(42);
    expect(treeHit!.nz).toBeCloseTo(-1, 2);

    const logHit = castTorchPlacementRay(2, 1.6, 1.0, 0, -1, 0, q, TORCH_REACH_M);
    expect(logHit).not.toBeNull();
    expect(logHit!.surface).toBe('log');

    const stumpHit = castTorchPlacementRay(-2, 1.8, 0, 0, -1, 0, q, TORCH_REACH_M);
    expect(stumpHit).not.toBeNull();
    expect(stumpHit!.surface).toBe('stump');

    const rockHit = castTorchPlacementRay(0, 0.5, 0.5, 0, 0, 1, q, TORCH_REACH_M);
    expect(rockHit).not.toBeNull();
    expect(rockHit!.surface).toBe('rock');

    const snowQ = makeBaseQuery({
      heightAt: () => 12,
      isSnowAt: (_x, _z, y) => y >= 10,
    });
    const snowHit = castTorchPlacementRay(0, 13.5, 0, 0, -1, 0, snowQ, TORCH_REACH_M);
    expect(snowHit).not.toBeNull();
    expect(snowHit!.surface).toBe('snow');
  });

  it('rejects water, underwater, beyond map border, and targets beyond 3 m reach', () => {
    const waterQ = makeBaseQuery({ isWaterAt: () => true });
    expect(castTorchPlacementRay(0, 1.5, 0, 0, -1, 0, waterQ, TORCH_REACH_M)).toBeNull();

    const borderQ = makeBaseQuery({ mapHalfM: 10 });
    expect(castTorchPlacementRay(9.9, 1.5, 0, 0, -1, 0, borderQ, TORCH_REACH_M)).toBeNull();

    const farQ = makeBaseQuery({ trees: [{ id: 7, x: 0, baseY: 0, z: 0, heightM: 6, radiusM: 0.35 }] });
    expect(castTorchPlacementRay(0, 1.5, -5.0, 0, 0, 1, farQ, TORCH_REACH_M)).toBeNull();
  });

  it('targets placed torches accurately within 3 m for break and E toggle', () => {
    const torches = [
      { id: 't_1', x: 0, y: 0, z: -2.0, nx: 0, ny: 1, nz: 0, lit: true },
      { id: 't_2', x: 0, y: 0, z: -5.0, nx: 0, ny: 1, nz: 0, lit: true },
    ];
    const hit = raycastPlacedTorch(0, 0.35, 0, 0, 0, -1, torches, TORCH_REACH_M);
    expect(hit).not.toBeNull();
    expect(hit!.torch.id).toBe('t_1');

    const miss = raycastPlacedTorch(0, 0.35, 0, 1, 0, 0, torches, TORCH_REACH_M);
    expect(miss).toBeNull();
  });
});

import { resolvePlacedTorchLightCount, loadOptions } from '../storage/optionsStore';

describe('Fixed 1/2/4-slot placed light pool & persistence sanitization', () => {
  it('assigns at most 1, 2, or 4 nearest lit torches depending on configured budget and fades smoothly', () => {
    expect(resolvePlacedTorchLightCount('low')).toBe(1);
    expect(resolvePlacedTorchLightCount('medium')).toBe(2);
    expect(resolvePlacedTorchLightCount('high')).toBe(4);

    for (const budget of [1, 2, 4] as const) {
      const slots: LightPoolSlotState[] = Array.from(
        { length: budget },
        () => ({ torchId: null, blend: 0 }),
      );
      const torches = [
        { id: 'a', x: 1, y: 0, z: 0, lit: true },
        { id: 'b', x: 2, y: 0, z: 0, lit: true },
        { id: 'c', x: 3, y: 0, z: 0, lit: true },
        { id: 'd', x: 4, y: 0, z: 0, lit: true },
        { id: 'e', x: 5, y: 0, z: 0, lit: true },
        { id: 'off', x: 0.5, y: 0, z: 0, lit: false },
      ];

      updateLightPoolSlots(0, 0, 0, torches, slots, 0.2);
      const activeIds = slots.map((s) => s.torchId).filter(Boolean);
      expect(activeIds).toHaveLength(budget);
      expect(activeIds).toContain('a');
      if (budget >= 2) expect(activeIds).toContain('b');
      if (budget >= 4) {
        expect(activeIds).toContain('c');
        expect(activeIds).toContain('d');
      }
      expect(activeIds).not.toContain('e');
      expect(activeIds).not.toContain('off');

      // Extinguish 'a' -> should fade down instead of instantly jumping to 0
      torches[0].lit = false;
      updateLightPoolSlots(0, 0, 0, torches, slots, 0.05);
      const slotA = slots.find((s) => s.torchId === 'a');
      expect(slotA).toBeDefined();
      expect(slotA!.blend).toBeLessThan(1);
      expect(slotA!.blend).toBeGreaterThan(0);
    }
    expect(TORCH_PLACED_LIGHT_POOL_SIZE).toBe(4);
  });

  it('loads legacy saved options with removed shadow fields cleanly and wires fast torch persistence & pooling', () => {
    const mockStore = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => mockStore.get(k) ?? null,
      setItem: (k: string, v: string) => { mockStore.set(k, v); },
      removeItem: (k: string) => { mockStore.delete(k); },
      clear: () => { mockStore.clear(); },
      key: () => null,
      length: 0,
    };
    mockStore.set(
      'rtw_psx_options_v3',
      JSON.stringify({
        preset: 'high',
        graphics: { shadows: 'real', torchShadows: true, clouds: 'medium', resolution: '640x360' },
      }),
    );
    const loaded = loadOptions();
    expect(loaded.graphics.shadows).toBe('medium');
    expect(loaded.graphics.placedTorchLights).toBe('medium');
    expect('torchShadows' in loaded.graphics).toBe(false);

    const clean = sanitizePlacedTorches([
      { id: 't_1', x: 1, y: 2, z: 3, nx: 0, ny: 2, nz: 0, yawOffset: Math.PI / 4, lit: false, attachedTreeId: 12 },
      { id: '', x: 0, y: 0, z: 0 }, // invalid
      null,
    ]);
    expect(clean).toHaveLength(1);
    expect(clean[0].ny).toBeCloseTo(1, 5);
    expect(clean[0].lit).toBe(false);
    expect(clean[0].attachedTreeId).toBe(12);
    expect(sanitizePlacedTorches(undefined)).toEqual([]);

    const controlsSrc = readFileSync(resolve('src/player/controls.ts'), 'utf8');
    expect(controlsSrc).toContain('contextmenu');
    expect(controlsSrc).toContain('lockGuardUntilMs');
    expect(controlsSrc).toContain("'KeyE'");
    expect(controlsSrc).toContain("'KeyR'");

    const mainSrc = readFileSync(resolve('src/main.ts'), 'utf8');
    expect(mainSrc).toContain('PlacedTorchManager');
    expect(mainSrc).toContain('setLightBudgetForLoad');
    expect(mainSrc).toContain('flushPendingTorchSave');
    expect(mainSrc).toContain('updateTorchSaveStateInDb');
    expect(mainSrc).toContain('removeAttachedToTreeIds');
    expect(mainSrc).not.toContain('TorchSolidShadowRig');

    const mapStoreSrc = readFileSync(resolve('src/storage/mapStore.ts'), 'utf8');
    expect(mapStoreSrc).toContain("TORCH_STORE = 'torches'");
    expect(mapStoreSrc).toContain('tx.objectStore(TORCH_STORE).put');
  });
});
