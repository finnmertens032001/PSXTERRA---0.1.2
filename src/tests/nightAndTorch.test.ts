import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CelestialState } from '../world/celestial';
import { HOTBAR_SLOT_COUNT, HotbarState } from '../world/hotbarState';
import { computeNightLighting } from '../world/nightLighting';
import { computeCloudLighting } from '../world/sky/cloudLighting';

function makeNightCel(moonPhase: number, moonY: number): CelestialState {
  return {
    sunDir: { x: 0.2, y: -0.45, z: -0.87 },
    moonDir: { x: -0.4, y: moonY, z: 0.6 },
    sunElevationDeg: -26,
    sunAzimuthDeg: 20,
    moonPhase,
    nightFactor: 1,
    lampFactor: 1,
  };
}

describe('Realistic night lighting', () => {
  it('is near pitch black with zero moonlight during new moon or when moon is below horizon', () => {
    const newMoonHigh = computeNightLighting(makeNightCel(0.0, 0.7), 0.1);
    const fullMoonDown = computeNightLighting(makeNightCel(0.5, -0.25), 0.1);

    expect(newMoonHigh.effectiveMoonlight).toBe(0);
    expect(newMoonHigh.moonLightIntensity).toBe(0);
    expect(newMoonHigh.ambientIntensity).toBeLessThan(0.005);
    expect(newMoonHigh.moonGlow).toBe(0);

    expect(fullMoonDown.effectiveMoonlight).toBe(0);
    expect(fullMoonDown.moonLightIntensity).toBe(0);
    expect(fullMoonDown.ambientIntensity).toBeLessThan(0.005);
    expect(fullMoonDown.moonGlow).toBe(0);
  });

  it('provides dim silvery-blue visibility on clear full-moon nights and attenuates under clouds', () => {
    const quarter = computeNightLighting(makeNightCel(0.25, 0.65), 0.0);
    const fullClear = computeNightLighting(makeNightCel(0.5, 0.65), 0.0);
    const fullOvercast = computeNightLighting(makeNightCel(0.5, 0.65), 0.95);

    expect(fullClear.effectiveMoonlight).toBeGreaterThan(quarter.effectiveMoonlight);
    expect(fullClear.effectiveMoonlight).toBeGreaterThan(fullOvercast.effectiveMoonlight);
    expect(fullClear.ambientIntensity).toBeGreaterThan(quarter.ambientIntensity);
    expect(fullClear.moonLightIntensity).toBeGreaterThan(fullOvercast.moonLightIntensity);
    // Still genuinely dark even at full moon
    expect(fullClear.ambientIntensity).toBeLessThan(0.06);
    expect(fullClear.moonLightIntensity).toBeLessThan(0.12);
  });
});

describe('Night cloud brightness and moon reaction', () => {
  it('keeps clouds near-black with zero rim glow on new moon and moonless nights', () => {
    const newMoon = computeCloudLighting(makeNightCel(0.0, 0.7), 0x010104, 0, 0.4);
    const moonDown = computeCloudLighting(makeNightCel(0.5, -0.3), 0x010104, 0, 0.4);
    const fullMoon = computeCloudLighting(makeNightCel(0.5, 0.7), 0x0a1124, 0, 0.4);

    expect(newMoon.phase).toBe('night');
    expect(newMoon.lit.b).toBeLessThan(0.015);
    expect(newMoon.shadow.b).toBeLessThan(0.01);
    expect(newMoon.rimStrength).toBe(0);

    expect(moonDown.lit.b).toBeLessThan(0.015);
    expect(moonDown.rimStrength).toBe(0);

    expect(fullMoon.lit.b).toBeGreaterThan(newMoon.lit.b * 4);
    expect(fullMoon.lit.b).toBeLessThan(0.1); // never bright white/cyan at night
    expect(fullMoon.rimStrength).toBeGreaterThan(0.5);
    expect(fullMoon.rim.b).toBeGreaterThan(fullMoon.rim.r);
  });

  it('removes hard moon halo cutoff cliff and unlit night forest targets', () => {
    const domeSrc = readFileSync(resolve('src/world/sky/skyDome.ts'), 'utf8');
    expect(domeSrc).not.toContain('else if (mDot > 0.97');
    expect(domeSrc).toContain('moonIllum');

    const bakedSrc = readFileSync(resolve('src/world/bakedTreeRenderer.ts'), 'utf8');
    expect(bakedSrc).toContain('forestTarget *= mix(1.0, 0.025, clamp(uNightFactor, 0.0, 1.0))');

    const outerSrc = readFileSync(resolve('src/terrain/outerLandscapeRenderer.ts'), 'utf8');
    expect(outerSrc).toContain('forestTarget *= mix(1.0, 0.025, clamp(uNightFactor, 0.0, 1.0))');
  });
});

describe('Minecraft-style top hotbar (1-9) and Torch prototype wiring', () => {
  it('manages 9 slots with Torch in slot 1 and wraps cleanly on wheel cycle', () => {
    const hb = new HotbarState(1); // starts empty (slot 2)
    expect(hb.slots).toHaveLength(HOTBAR_SLOT_COUNT);
    expect(hb.slots[0].item).toBe('torch');
    expect(hb.isTorchEquipped()).toBe(false);

    expect(hb.selectSlot(0)).toBe(true);
    expect(hb.isTorchEquipped()).toBe(true);
    expect(hb.selectSlot(0)).toBe(false);

    expect(hb.cycle(-1)).toBe(true);
    expect(hb.selectedIndex).toBe(8);
    expect(hb.isTorchEquipped()).toBe(false);

    expect(hb.cycle(1)).toBe(true);
    expect(hb.selectedIndex).toBe(0);
    expect(hb.isTorchEquipped()).toBe(true);
  });

  it('places hotbar at top with PSX Bayer dithering, wires amber torch, simple blob shadows, and load-time torch light budget', () => {
    const hotbarSrc = readFileSync(resolve('src/ui/hotbar.ts'), 'utf8');
    expect(hotbarSrc).toContain('top-2.5');
    expect(hotbarSrc).toContain('bayerThreshold');
    expect(hotbarSrc).toContain('pixelated');
    expect(hotbarSrc).toContain('syncCount');

    const torchSrc = readFileSync(resolve('src/world/torch.ts'), 'utf8');
    expect(torchSrc).toContain('THREE.PointLight');
    expect(torchSrc).not.toContain('TorchSolidShadowRig');
    expect(torchSrc).not.toContain('TORCH_SHADOW_LAYER');
    expect(torchSrc).not.toContain('castShadow');
    expect(torchSrc).toContain('this.light.position.copy(_worldFlame)');
    expect(torchSrc).toContain('renderViewmodel');
    expect(torchSrc).toContain('bayerThreshold');

    const mainSrc = readFileSync(resolve('src/main.ts'), 'utf8');
    expect(mainSrc).toContain('PlacedTorchManager');
    expect(mainSrc).toContain('SunShadowController');
    expect(mainSrc).not.toContain('torchShadowRig');
    expect(mainSrc).not.toContain('TorchSolidShadowRig');
    expect(mainSrc).toContain('renderer.compile(scene, camera)');
    expect(mainSrc).toContain('world.setTorchShadowState');
    expect(mainSrc).toContain('post.setTorchNightMix');
    expect(mainSrc).toContain('torch.renderViewmodel(renderer)');

    const placedSrc = readFileSync(resolve('src/world/placedTorches.ts'), 'utf8');
    expect(placedSrc).not.toContain('castShadow');
    expect(placedSrc).not.toContain('customDistanceMaterial');

    const optStoreSrc = readFileSync(resolve('src/storage/optionsStore.ts'), 'utf8');
    expect(optStoreSrc).not.toContain('torchShadows');
    expect(optStoreSrc).toContain('placedTorchLights: PlacedTorchLightOption;');
    expect(optStoreSrc).toContain('resolvePlacedTorchLightCount');

    const optPanelSrc = readFileSync(resolve('src/ui/optionsPanel.ts'), 'utf8');
    expect(optPanelSrc).not.toContain('torchShadows');
    expect(optPanelSrc).toContain("'Torch Lights'");

    const blobSrc = readFileSync(resolve('src/world/blobShadows.ts'), 'utf8');
    expect(blobSrc).toContain('updateTorchProps');

    const vegSrc = readFileSync(resolve('src/world/vegetation.ts'), 'utf8');
    expect(vegSrc).toContain('collectNearbyTorchPropCasters');
    expect(vegSrc).toContain('collectNearbyTorchStumps');
    expect(vegSrc).toContain('collectNearbyTorchRocks');
    expect(vegSrc).toContain('_plWrap');
    expect(vegSrc).toContain('customDepthMaterial');
    expect(vegSrc).not.toContain('customDistanceMaterial');

    const bakedSrc = readFileSync(resolve('src/world/bakedTreeRenderer.ts'), 'utf8');
    expect(bakedSrc).toContain('collectNearbyTorchTrees');
    expect(bakedSrc).toContain('_plWrap');
    expect(bakedSrc).toContain('customDepthMaterial');
    expect(bakedSrc).not.toContain('customDistanceMaterial');
  });

  it('keeps warm amber-orange torch light balanced and above pure black across forest, meadow, bark, and snow', () => {
    const srgbToLin = (c: number) => Math.pow(c, 2.2);
    const hexLin = (h: number) => [
      srgbToLin(((h >> 16) & 255) / 255),
      srgbToLin(((h >> 8) & 255) / 255),
      srgbToLin((h & 255) / 255),
    ];
    const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
    const smoothstep = (e0: number, e1: number, x: number) => {
      const t = clamp((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const atten = (d: number, cut: number, dec: number) => {
      let f = 1 / Math.max(Math.pow(d, dec), 0.01);
      if (cut > 0) {
        const x = clamp(1 - Math.pow(d / cut, 4), 0, 1);
        f *= x * x;
      }
      return f;
    };
    const postDisp = (lin: number[]) => {
      const rgb = lin.map((v) => Math.pow(clamp(Math.max(0, v) * 1.04, 0, 1), 0.4545 * 0.90));
      const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      const darkTail = 1 - smoothstep(0.02, 0.24, lum);
      const effSat = 1.24 + (1.0 - 1.24) * darkTail * 0.72;
      return rgb.map((v) => Math.round(clamp(lum + (v - lum) * effSat, 0, 1) * 255));
    };

    const torchSrc = readFileSync(resolve('src/world/torch.ts'), 'utf8');
    const baseHex = Number(torchSrc.match(/TORCH_COLOR_BASE\s*=\s*(0x[0-9a-fA-F]+)/)![1]);
    const intensity = Number(torchSrc.match(/TORCH_LIGHT_INTENSITY\s*=\s*([0-9.]+)/)![1]);
    const dist = Number(torchSrc.match(/TORCH_LIGHT_DISTANCE\s*=\s*([0-9.]+)/)![1]);
    const decay = Number(torchSrc.match(/TORCH_LIGHT_DECAY\s*=\s*([0-9.]+)/)![1]);

    const lc = hexLin(baseHex);
    const gOverR = ((baseHex >> 8) & 255) / ((baseHex >> 16) & 255);
    expect(gOverR).toBeGreaterThan(0.75);
    expect((baseHex & 255) / 255).toBeGreaterThan(0.5);

    const bounceSky = hexLin(0x5c5347).map((v, i) => v * 0.65 + hexLin(0x0e1424)[i] * 0.35);
    const bounceGnd = hexLin(0x3b3328).map((v, i) => v * 0.75 + hexLin(0x030407)[i] * 0.25);
    const hemiIrr = [0, 1, 2].map((i) => 0.085 * 0.5 * (bounceSky[i] + bounceGnd[i]));

    const mats = {
      forest: hexLin(0x5c4f33),
      grass: hexLin(0x4f7836),
      bark: hexLin(0x62462d),
      snow: hexLin(0xdce4ee),
    };

    const nearGrass = postDisp(mats.grass.map((a, i) => (a / Math.PI) * (intensity * atten(2.0, dist, decay) * 0.72 * lc[i] + hemiIrr[i])));
    expect(nearGrass[1]).toBeGreaterThan(nearGrass[0]);

    const nearSnow = postDisp(mats.snow.map((a, i) => (a / Math.PI) * (intensity * atten(2.0, dist, decay) * 0.72 * lc[i] + hemiIrr[i])));
    expect(nearSnow[1] / nearSnow[0]).toBeGreaterThan(0.75);
    expect(nearSnow[2]).toBeGreaterThan(95);

    // Surfaces facing away from the torch stay dim but never crushed to pure black
    for (const alb of Object.values(mats)) {
      const back = postDisp(alb.map((a, i) => (a / Math.PI) * hemiIrr[i]));
      expect(Math.max(back[0], back[1], back[2])).toBeGreaterThan(4);
    }
  });
});
