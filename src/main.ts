/**
 * Bootstrapper for Real Terrain Walker PSX:
 * - Main Menu, Map Generator, Load Map (IndexedDB), Pause Menu (Esc), and unified tabbed Options
 * - Clean in-game viewport with zero HUD clutter (optional FPS counter, off by default)
 * - Bounded 4m heightfield worlds with deterministic baked trees, swimming, sky, weather & audio
 * - Full memory disposal when quitting maps
 */

import * as THREE from 'three';
import './index.css';
import { AmbienceAudio, type FootstepSurface } from './audio/ambience';
import { CONFIG } from './config';
import { createWorldOrigin } from './core/geo';
import { clamp, lerp, smoothstep } from './core/math';
import { fbm2D, hash1D } from './core/noise';
import { PostProcessPass } from './style/postProcess';
import { createPsxSharedUniforms } from './style/psxShaderChunks';
import { LowResTarget } from './style/renderTarget';
import { createTexturePack } from './textures/pack';
import { computeMapTreeSeed } from './terrain/bakedTrees';
import { HeightSampler } from './terrain/heightSampler';
import { HeightfieldWorld } from './terrain/heightfieldWorld';
import { OuterLandscapeRenderer } from './terrain/outerLandscapeRenderer';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  type BiomeCode,
  type GeneratedMapData,
  type SavedMapMeta,
} from './terrain/mapTypes';
import { saveMapToDb } from './storage/mapStore';
import {
  cloneOptions,
  FOG_START_RATIO,
  loadOptions,
  resolvePlacedTorchLightCount,
  resolveResolutionSize,
  saveOptions,
  type GameOptions,
} from './storage/optionsStore';
import { computeLocalTreeLineM } from './world/alpineZones';
import {
  computeOasisAtmosphereProfile,
  isOasisDateFruitingSeason,
} from './world/oasisBiome';
import {
  computeSavannaAtmosphereProfile,
  computeSavannaWetSeasonFactor,
} from './world/savannaBiome';
import {
  computeBiomeScaleFactor,
  computeBiomeSeed,
  domainWarpedFbm,
  estimateTemperatureAndMoisture,
  estimateTreeLineM,
  FOREST_TYPE_NONE,
  getSeasonFromDayOfYear,
  type ForestTypeCode,
} from './world/biomeEcology';
import { evaluateSnowAt, resolveMapSnowConfig } from './world/snowZones';
import {
  BIOME_TELEPORT_OPTIONS,
  findBiomeTeleportTarget,
  findGoldenHourHour,
  findSunnyGladeSites,
  MAX_ACTIVE_GLADES,
  type BiomeSearchEnv,
  type BiomeTeleportId,
  type SunnyGladeSite,
} from './world/sunnyGlade';
import { dominantClimateKind, estimateClimateWeights, lookupClimateWeights } from './world/climate';
import {
  isDryTropicalCoastBlocked,
  lookupTropicalParadiseWeight,
  lookupTropicalVolcanicFactor,
} from './world/tropicalParadiseBiome';
import { computeTropicalParadiseAtmosphereProfile } from './world/tropicalParadiseFlora';
import { UnderwaterFx } from './world/underwaterFx';
import { computeLocalSnowBlend, isWarmLowlandClimate } from './world/weather';
import { WeatherFxSystem } from './world/weatherFx';
import { WorldBorder } from './world/worldBorder';
import { WorldManager } from './world/worldManager';
import { PlayerControls } from './player/controls';
import { stepPlayer, type ForestCollisionEnv, type PlayerState } from './player/collision';
import { CLOUD_CAMERA_FAR_M, resolveCloudCameraNearFar } from './world/sky/cloudSystem';
import { BiomeTeleportPanel } from './ui/biomeTeleportPanel';
import { WeatherPanel } from './ui/weatherPanel';
import { HotbarUI } from './ui/hotbar';
import { MainMenu } from './ui/mainMenu';
import { OptionsPanel, type OptionsChangeMeta } from './ui/optionsPanel';
import { LoadMapPanel } from './ui/loadMapPanel';
import { PauseMenu } from './ui/pauseMenu';
import { MapGeneratorScreen } from './ui/mapGenerator';
import { initUiTheme } from './ui/theme';
import { updateTorchSaveStateInDb } from './storage/mapStore';
import { computeNightLighting, lerpHex } from './world/nightLighting';
import { PlacedTorchManager, type AimEvaluation } from './world/placedTorches';
import { SunShadowController, type SunShadowQuality } from './world/sunShadows';
import { TorchSystem } from './world/torch';
import type {
  RaycastWorldQuery,
  TorchRockCollider,
  TorchStumpCollider,
  TorchTreeCollider,
} from './world/torchPlacement';
import type { LogCollider } from './world/vegetation';

type AppScreen = 'menu' | 'generator' | 'game';
type OverlayReturnTarget = 'menu' | 'pause';

interface SaveSnapshot {
  x: number;
  y: number;
  z: number;
  flyMode: boolean;
  timeHour: number;
  removedCount: number;
  torchCount: number;
  placedTorchSig: string;
}

const isSoftwareGl = (() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '').trim();
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
})();

initUiTheme();

const canvasRoot = document.getElementById('canvas-root')!;
const hudRoot = document.getElementById('hud-root')!;

// Minimal corner FPS readout (hidden unless Graphics → Show FPS is enabled)
const fpsReadout = document.createElement('div');
fpsReadout.className =
  'hidden aq-hud-chip pointer-events-none fixed right-3 top-2.5 z-20 px-2 py-0.5 text-[11px] font-bold';
fpsReadout.textContent = '60 FPS';
hudRoot.appendChild(fpsReadout);

const hotbar = new HotbarUI(hudRoot, {}, 1);

// Minimalist "E" hint displayed ONLY while aiming directly at a placed torch within 3 m
const torchHintEl = document.createElement('div');
torchHintEl.className =
  'hidden aq-hud-chip pointer-events-none fixed left-1/2 top-[53%] z-20 -translate-x-1/2 px-2 py-0.5 text-[11px] font-bold leading-none text-[#e8f9ff]';
torchHintEl.textContent = 'E';
hudRoot.appendChild(torchHintEl);

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
canvasRoot.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const fog = new THREE.Fog(CONFIG.FOG_COLOR, CONFIG.FOG_START_M, CONFIG.FOG_END_M);
scene.background = new THREE.Color(CONFIG.FOG_COLOR);
scene.fog = fog;

const camera = new THREE.PerspectiveCamera(68, CONFIG.INTERNAL_W / CONFIG.INTERNAL_H, 0.55, CLOUD_CAMERA_FAR_M);
camera.rotation.order = 'YXZ';
let lastCamNear = camera.near;

const hemi = new THREE.HemisphereLight(0x9ab8e0, 0x6a6a4a, 0.84);
const sun = new THREE.DirectionalLight(0xffe2b0, 1.62);
scene.add(hemi, sun, sun.target);
const sunShadows = new SunShadowController(renderer, sun);

const supportsHalfFloatTarget =
  renderer.capabilities.isWebGL2 &&
  (renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float'));
const lowRes = new LowResTarget(CONFIG.INTERNAL_W, CONFIG.INTERNAL_H, supportsHalfFloatTarget);
const post = new PostProcessPass(lowRes, CONFIG);
const sharedUniforms = createPsxSharedUniforms(
  CONFIG.INTERNAL_W,
  CONFIG.INTERNAL_H,
  CONFIG.FOG_COLOR,
  CONFIG.FOG_START_M,
  CONFIG.FOG_END_M,
  CONFIG.ENABLE_VERTEX_SNAP,
  CONFIG.ENABLE_AFFINE_WARP,
);

const tex = createTexturePack();
const sampler = new HeightSampler();
const heightfieldWorld = new HeightfieldWorld(
  scene,
  sampler,
  tex.ground,
  tex.cliff,
  tex.water,
  sharedUniforms,
  tex.foliage,
);
heightfieldWorld.setVisible(false);

const BORDER_PAD_M = 0.8;
const outerLandscape = new OuterLandscapeRenderer(scene, sharedUniforms, tex.foliage);
outerLandscape.setVisible(false);
const worldBorder = new WorldBorder(scene);

const world = new WorldManager(scene, sampler, tex, CONFIG);
sharedUniforms.uCloudShadowTex.value = world.sky.getCloudShadowTex();
sharedUniforms.uCloudShadowScale.value = world.sky.getCloudShadowScale();
world.bakedTrees.setWaterDistProvider((x, z) => heightfieldWorld.getWaterSignedDistance(x, z));
sharedUniforms.uTreeLineM.value = estimateTreeLineM(CONFIG.DEFAULT_LAT);
sharedUniforms.uForestMidRadiusM.value = CONFIG.FOREST_MID_RADIUS_M;
world.sky.setCloudDetailLevel(CONFIG.CLOUD_DETAIL_LEVEL);

let userOptions: GameOptions = loadOptions();
const _moonLightColor = new THREE.Color(0x88a4dc);
const _nightAmbientSky = new THREE.Color(0x0e1424);
const _nightAmbientGround = new THREE.Color(0x030407);
const _activeLightDir = new THREE.Vector3(0.4, 0.7, 0.3);
const underwaterFx = new UnderwaterFx(scene);
const weatherFx = new WeatherFxSystem(scene, sampler);
const torch = new TorchSystem(scene);
const placedTorches = new PlacedTorchManager(
  scene,
  torch,
  resolvePlacedTorchLightCount(userOptions.graphics.placedTorchLights),
);
let prevTorchYaw = 0;
let prevTorchPitch = 0;
const _emptyAimEval: AimEvaluation = { aimedTorchId: null, aimedTorchLit: false, placementHit: null };
let lastAimEval: AimEvaluation = _emptyAimEval;

const audio = new AmbienceAudio(CONFIG.ENABLE_AUDIO, CONFIG.AUDIO_VOLUME);
const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('keydown', unlockAudio, { passive: true });
let appScreen: AppScreen = 'menu';
let paused = false;
let needsPausedRender = false;
let ignoreNextUnlockPause = false;
let optionsReturnTo: OverlayReturnTarget = 'menu';
let loadReturnTo: OverlayReturnTarget = 'menu';

let currentMapData: GeneratedMapData | null = null;
let currentMapMeta: SavedMapMeta | null = null;
let savedSnapshot: SaveSnapshot | null = null;

let origin = createWorldOrigin(CONFIG.DEFAULT_LAT, CONFIG.DEFAULT_LON, CONFIG.CHUNK_ZOOM);
const player: PlayerState = {
  x: 0,
  y: 1200,
  z: 0,
  vy: 0,
  grounded: false,
  waitingForTerrain: true,
  slopeDeg: 0,
  crouchOffset: 0,
};
const _playerVec = new THREE.Vector3();
let camUnderwater = false;
let camWaterSurfaceY = 0;

let lastGoldenHourFactor = 0;
let lastSunElevDeg = 0;
let lastActiveGladeId = -1;

const controls = new PlayerControls(renderer.domElement, (locked) => {
  if (!locked && appScreen === 'game' && !paused) {
    if (ignoreNextUnlockPause) {
      ignoreNextUnlockPause = false;
      return;
    }
    if (!optionsPanel.isOpen() && !loadMapPanel.isOpen() && !biomePanel.isOpen() && !weatherPanel.isOpen()) {
      openPauseMenu();
    }
  }
});

function releasePointerLockSilently(): void {
  if (document.pointerLockElement) {
    ignoreNextUnlockPause = true;
    document.exitPointerLock?.();
  }
}

function resetPlayerWaterState(): void {
  player.swimming = false;
  player.wading = false;
  player.waterDepth = 0;
  player.waterSurfaceY = undefined;
  player.swimVx = 0;
  player.swimVz = 0;
  player.wasInWater = false;
  player.splashEvent = 0;
  player.strokeEvent = false;
  player.crouchOffset = 0;
}

function resetUnderwaterVisuals(): void {
  camUnderwater = false;
  camWaterSurfaceY = 0;
  sharedUniforms.uUnderwater.value = 0;
  sharedUniforms.uWaterSurfaceY.value = 0;
  sharedUniforms.uUnderwaterNight.value = 0;
  post.setUnderwater(0, 0, 0, CONFIG);
  post.setCloudWhiteout(0, 0.9, 0.93, 0.96);
  underwaterFx.reset();
  audio.setUnderwater(false, 0);
}

function syncGladeUniforms(sites: ReadonlyArray<SunnyGladeSite>): void {
  const capped = sites.slice(0, MAX_ACTIVE_GLADES);
  world.setSunnyGlades(capped);
  sharedUniforms.uGladeCount.value = capped.length;
  const arr = sharedUniforms.uGladeCenters.value;
  for (let i = 0; i < MAX_ACTIVE_GLADES; i++) {
    if (i < capped.length) {
      const s = capped[i];
      arr[i].set(s.cx, s.cz, s.radiusM * s.aspect * 0.92, 1.0);
    } else {
      arr[i].set(0, 0, 1, 0);
    }
  }
}

function computeTerrainSlopeDeg(x: number, z: number): number {
  const e = 8;
  const hW = sampler.heightAt(x - e, z);
  const hE = sampler.heightAt(x + e, z);
  const hN = sampler.heightAt(x, z - e);
  const hS = sampler.heightAt(x, z + e);
  if (hW === null || hE === null || hN === null || hS === null) return 99;
  const gx = (hE - hW) / (2 * e);
  const gz = (hS - hN) / (2 * e);
  return (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
}

function getDefaultSaveName(): string {
  if (currentMapMeta?.name) return currentMapMeta.name;
  if (currentMapData) {
    return `Map ${currentMapData.params.lat.toFixed(3)}, ${currentMapData.params.lon.toFixed(3)}`;
  }
  return 'Saved Map';
}

function placedTorchSignature(): string {
  const recs = placedTorches.getRecords();
  if (recs.length === 0) return '';
  return recs.map((r) => `${r.id}:${r.lit ? 1 : 0}:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.z.toFixed(1)}`).join('|');
}

function captureSnapshot(): SaveSnapshot {
  const clock = world.clock.getState();
  return {
    x: player.x,
    y: player.y,
    z: player.z,
    flyMode: controls.flyMode,
    timeHour: clock.hour,
    removedCount: world.getRemovedTreeIds().length,
    torchCount: hotbar.state.getTorchCount(),
    placedTorchSig: placedTorchSignature(),
  };
}

function isGameDirty(): boolean {
  if (!currentMapData) return false;
  if (!savedSnapshot) return true;
  const moved = Math.hypot(
    player.x - savedSnapshot.x,
    player.y - savedSnapshot.y,
    player.z - savedSnapshot.z,
  );
  if (moved > 1.0) return true;
  if (controls.flyMode !== savedSnapshot.flyMode) return true;
  if (world.getRemovedTreeIds().length !== savedSnapshot.removedCount) return true;
  if (hotbar.state.getTorchCount() !== savedSnapshot.torchCount) return true;
  if (placedTorchSignature() !== savedSnapshot.placedTorchSig) return true;
  const curHour = world.clock.getState().hour;
  let hourDiff = Math.abs(curHour - savedSnapshot.timeHour);
  if (hourDiff > 12) hourDiff = 24 - hourDiff;
  if (hourDiff > 0.03) return true;
  return false;
}

let torchSaveTimer: number | null = null;
let torchSaveDirty = false;

function flushPendingTorchSave(): void {
  if (torchSaveTimer !== null) {
    window.clearTimeout(torchSaveTimer);
    torchSaveTimer = null;
  }
  if (!torchSaveDirty || !currentMapMeta?.id || !currentMapData) return;
  torchSaveDirty = false;
  const recs = currentMapData.placedTorches ?? placedTorches.getRecords();
  const cnt = currentMapData.torchCount ?? hotbar.state.getTorchCount();
  void updateTorchSaveStateInDb(currentMapMeta.id, recs, cnt);
}

function persistTorchState(): void {
  const recs = placedTorches.getRecords();
  const cnt = hotbar.state.getTorchCount();
  if (currentMapData) {
    currentMapData.placedTorches = recs;
    currentMapData.torchCount = cnt;
  }
  if (currentMapMeta?.id) {
    torchSaveDirty = true;
    if (torchSaveTimer !== null) window.clearTimeout(torchSaveTimer);
    torchSaveTimer = window.setTimeout(() => {
      torchSaveTimer = null;
      flushPendingTorchSave();
    }, 600);
  }
}

/** Removes a baked tree and automatically returns any torches attached to it to the hotbar. */
function removeWorldTreeById(treeId: number): number[] {
  const removedIds = world.removeTreeById(treeId);
  const refunded = placedTorches.removeAttachedToTreeIds(new Set([treeId]), appScreen === 'game');
  if (refunded.length > 0) {
    hotbar.state.addTorch(refunded.length);
    hotbar.syncCount();
    if (appScreen === 'game') audio.playTorchBreak();
    persistTorchState();
  }
  return removedIds;
}
void removeWorldTreeById;

async function saveCurrentGame(
  nameOverride?: string,
): Promise<{ ok: boolean; message: string; needsName?: boolean }> {
  if (!currentMapData) {
    return { ok: false, message: 'No active map to save.' };
  }
  flushPendingTorchSave();
  const existingId = currentMapMeta?.id;
  if (!existingId && !nameOverride) {
    return { ok: false, message: '', needsName: true };
  }
  const name = (nameOverride ?? currentMapMeta?.name ?? getDefaultSaveName()).trim() || getDefaultSaveName();
  const clock = world.clock.getState();
  currentMapData.removedTreeIds = world.getRemovedTreeIds();
  currentMapData.placedTorches = placedTorches.getRecords();
  currentMapData.torchCount = hotbar.state.getTorchCount();
  currentMapData.playerState = {
    x: player.x,
    y: player.y,
    z: player.z,
    yaw: controls.yaw,
    pitch: controls.pitch,
    flyMode: controls.flyMode,
    timeHour: clock.hour,
    timeDateIso: clock.date.toISOString(),
  };
  try {
    const meta = await saveMapToDb(name, currentMapData, existingId);
    currentMapMeta = meta;
    savedSnapshot = captureSnapshot();
    return { ok: true, message: `Saved "${meta.name}".` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Failed to save game.',
    };
  }
}

function buildBiomeSearchEnv(): BiomeSearchEnv {
  const loaded = heightfieldWorld.loadedMap;
  const halfM = loaded ? loaded.halfM : 1200;
  return {
    halfM,
    playerX: player.x,
    playerZ: player.z,
    glades: world.getSunnyGlades(),
    getHeight: (x, z) => sampler.heightAt(x, z),
    isInWater: (x, z) => heightfieldWorld.getWaterAt(x, z) !== null,
    getWaterDistM: (x, z) => heightfieldWorld.getWaterSignedDistance(x, z),
    getBiomeCode: loaded
      ? (x, z) => {
          const gx = clamp(
            Math.round(((x + loaded.halfM) / loaded.sizeM) * (loaded.gridSize - 1)),
            0,
            loaded.gridSize - 1,
          );
          const gz = clamp(
            Math.round(((z + loaded.halfM) / loaded.sizeM) * (loaded.gridSize - 1)),
            0,
            loaded.gridSize - 1,
          );
          const eco = loaded.ecology;
          if (eco && eco.warpedBiomeMask.length === eco.size * eco.size) {
            const ex = clamp(
              Math.round(((x + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            const ez = clamp(
              Math.round(((z + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            return eco.warpedBiomeMask[ez * eco.size + ex] as BiomeCode;
          }
          return loaded.biomeMask[gz * loaded.gridSize + gx] as BiomeCode;
        }
      : undefined,
    getForestType: (x, z) =>
      (world.vegetation.sampleForestAt(x, z)?.forestType ?? FOREST_TYPE_NONE) as ForestTypeCode,
    getForestDensity: (x, z) => world.vegetation.sampleForestAt(x, z)?.density ?? 0,
    getSurfaceEcology:
      loaded?.ecology?.surfaceRgba && loaded.ecology.surfaceRgba.length === loaded.ecology.size * loaded.ecology.size * 4
        ? (x, z) => {
            const eco = loaded.ecology!;
            const surf = eco.surfaceRgba!;
            const ex = clamp(
              Math.round(((x + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            const ez = clamp(
              Math.round(((z + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            const o = (ez * eco.size + ex) * 4;
            return [surf[o] / 255, surf[o + 1] / 255, surf[o + 2] / 255, surf[o + 3] / 255] as const;
          }
        : undefined,
    getSeaDistM: (x, z) => heightfieldWorld.getSeaSignedDistanceAndDir(x, z).distM,
    getSeaDir: (x, z) => {
      const s = heightfieldWorld.getSeaSignedDistanceAndDir(x, z);
      return [s.dirX, s.dirZ] as const;
    },
    getParadiseWeight: () => heightfieldWorld.getTropicalParadiseWeight(),
    getSeaLvl: () => heightfieldWorld.getSeaLevelM(),
  };
}

function getActiveCoords(): { lat: number; lon: number } {
  if (heightfieldWorld.loadedMap) {
    return {
      lat: heightfieldWorld.loadedMap.params.lat,
      lon: heightfieldWorld.loadedMap.params.lon,
    };
  }
  return { lat: origin.lat, lon: origin.lon };
}

function refreshBiomePanelDistances(): void {
  const env = buildBiomeSearchEnv();
  const distances: Partial<Record<BiomeTeleportId, number | null>> = {};
  for (const opt of BIOME_TELEPORT_OPTIONS) {
    const target = findBiomeTeleportTarget(opt.id, env);
    distances[opt.id] = target ? target.distanceM : null;
  }
  const glades = world.getSunnyGlades();
  const organicGladeCount = glades.filter((g) => g.organic).length;
  biomePanel.syncState({
    sunElevationDeg: lastSunElevDeg,
    goldenHourFactor: lastGoldenHourFactor,
    activeGladeId: lastActiveGladeId,
    organicGladeCount,
    totalGladeCount: glades.length,
    distances,
  });
}

// Hidden biome teleport panel (toggled quietly with B; intentionally unlisted everywhere)
const biomePanel = new BiomeTeleportPanel(hudRoot, {
  onOpenChange: (open) => {
    if (open) {
      weatherPanel.setOpen(false);
      releasePointerLockSilently();
      controls.enabled = false;
      controls.clearInputs();
      refreshBiomePanelDistances();
    } else if (appScreen === 'game' && !paused && !optionsPanel.isOpen() && !loadMapPanel.isOpen() && !weatherPanel.isOpen()) {
      controls.enabled = true;
      prevMs = performance.now();
    }
  },
  onJumpGoldenHour: (preferEvening) => {
    const { lat, lon } = getActiveCoords();
    const hour = findGoldenHourHour(lat, lon, world.clock.getState().date, preferEvening, 9.0);
    world.clock.setTime(hour);
    sunShadows.markDirty();
    const label = preferEvening ? 'evening' : 'morning';
    biomePanel.setStatus(`Jumped to ${label} Golden Hour (${world.clock.getState().formattedTime}).`);
    refreshBiomePanelDistances();
  },
  onJumpNoon: () => {
    world.clock.setTime(12.5);
    sunShadows.markDirty();
    biomePanel.setStatus('Jumped to midday (12:30).');
    refreshBiomePanelDistances();
  },
  onTeleport: (id) => {
    const m = heightfieldWorld.loadedMap;
    if (!m) return;
    if (id === 'sunnyGlade' && world.getSunnyGlades().length === 0) {
      const { lat, lon } = getActiveCoords();
      const baseCw = estimateClimateWeights(lat, lon, 0.1);
      if (baseCw.tropicalParadise > 0.25) {
        biomePanel.setStatus('No Sunny Glade biome found on this map.', true);
        return;
      }
      const treeLineM = estimateTreeLineM(lat);
      const snowCfg = resolveMapSnowConfig(m.params, lat, treeLineM, lon);
      const gladeSeed = computeMapTreeSeed(m.params.lat, m.params.lon);
      const fallbackSites = findSunnyGladeSites({
        halfM: m.halfM,
        seedLat: m.params.lat,
        seedLon: m.params.lon,
        treeLineM,
        getHeight: (x, z) => sampler.heightAt(x, z),
        getWaterDistM: (x, z) => heightfieldWorld.getWaterSignedDistance(x, z),
        getSlopeDeg: computeTerrainSlopeDeg,
        isSnowy: (x, z) => {
          if (!snowCfg.enabled) return false;
          const h = sampler.heightAt(x, z);
          if (h === null || !Number.isFinite(h)) return false;
          return (
            evaluateSnowAt({
              wx: x,
              wz: z,
              elevM: h,
              slopeDeg: computeTerrainSlopeDeg(x, z),
              baseSnowLineM: snowCfg.baseSnowLineM,
              enabled: true,
              seed: gladeSeed,
            }).coverage > 0.04
          );
        },
        isForestOrGrass: (x, z) => {
          const gx = clamp(Math.round(((x + m.halfM) / m.sizeM) * (m.gridSize - 1)), 0, m.gridSize - 1);
          const gz = clamp(Math.round(((z + m.halfM) / m.sizeM) * (m.gridSize - 1)), 0, m.gridSize - 1);
          const b = m.biomeMask[gz * m.gridSize + gx];
          return b === BIOME_FOREST || b === BIOME_GRASS;
        },
        maxSites: 2,
        ensureOneFallback: true,
      });
      syncGladeUniforms(fallbackSites);
    }
    const target = findBiomeTeleportTarget(id, buildBiomeSearchEnv());
    if (!target) {
      const label = BIOME_TELEPORT_OPTIONS.find((o) => o.id === id)?.label ?? id;
      biomePanel.setStatus(`No ${label} biome found on this map.`, true);
      return;
    }

    const groundY = sampler.heightAt(target.x, target.z) ?? target.y;
    player.x = target.x;
    player.z = target.z;
    player.y = groundY + CONFIG.PLAYER_EYE_HEIGHT_M + 0.35;
    player.vy = 0;
    player.grounded = false;
    player.waitingForTerrain = false;
    controls.flyMode = false;
    resetPlayerWaterState();
    resetUnderwaterVisuals();
    if (target.lookX !== undefined && target.lookZ !== undefined) {
      controls.yaw = Math.atan2(-(target.lookX - target.x), -(target.lookZ - target.z));
      controls.pitch = 0.04;
    }
    world.bakedTrees.warmAround(player.x, player.z);
    outerLandscape.warmAround(player.x, player.z);
    sunShadows.markDirty();
    const distTag =
      target.distanceM < 1000 ? `${Math.round(target.distanceM)}m` : `${(target.distanceM / 1000).toFixed(1)}km`;
    biomePanel.setStatus(`Teleported to ${target.label} (${distTag})`);
    refreshBiomePanelDistances();
  },
});

function refreshWeatherPanelState(): void {
  const ws = world.weather.getState();
  weatherPanel.syncState({
    mode: ws.mode,
    activeKind: ws.activeKind,
    intensityTarget: ws.intensityTarget,
    precipAmount: ws.precipAmount,
    localSnowFactor: ws.localSnowFactor,
    windSpeed: ws.windSpeed,
    wetness: ws.wetness,
  });
}

// Hidden weather selector panel (toggled quietly with P; intentionally unlisted everywhere)
const weatherPanel = new WeatherPanel(hudRoot, {
  onOpenChange: (open) => {
    if (open) {
      biomePanel.setOpen(false);
      releasePointerLockSilently();
      controls.enabled = false;
      controls.clearInputs();
      refreshWeatherPanelState();
    } else if (appScreen === 'game' && !paused && !optionsPanel.isOpen() && !loadMapPanel.isOpen() && !biomePanel.isOpen()) {
      controls.enabled = true;
      prevMs = performance.now();
    }
  },
  onSelectMode: (mode) => {
    world.weather.setMode(mode);
    refreshWeatherPanelState();
  },
  onIntensityChange: (intensity01) => {
    world.weather.setIntensity(intensity01);
    refreshWeatherPanelState();
  },
  onTriggerThunder: () => {
    const ws = world.weather.getState();
    const distant = ws.activeKind === 'distant_thunder';
    world.weather.triggerLightning(distant ? true : undefined);
  },
});

function applyOptions(opts: GameOptions, meta?: OptionsChangeMeta): void {
  userOptions = cloneOptions(opts);
  saveOptions(userOptions);

  // Controls
  controls.sensitivity = userOptions.controls.mouseSensitivity;
  CONFIG.AUDIO_VOLUME = userOptions.controls.volume;
  audio.setVolume(userOptions.controls.volume);

  // Picture
  CONFIG.EXPOSURE_LIFT = userOptions.picture.exposure;
  CONFIG.SATURATION = userOptions.picture.saturation;
  CONFIG.FOG_DENSITY = userOptions.picture.fog;
  CONFIG.CLOUD_COVERAGE = userOptions.picture.clouds;
  const cloudOpt = userOptions.graphics.clouds;
  CONFIG.ENABLE_CLOUDS = userOptions.picture.clouds > 0.01 && cloudOpt !== 'off';
  CONFIG.CLOUD_DETAIL_LEVEL =
    !CONFIG.ENABLE_CLOUDS ? 0 : cloudOpt === 'low' ? 1 : 2;
  world.weather.setCoverageOverride(userOptions.picture.clouds);
  world.sky.setCloudQuality(cloudOpt);
  if (meta?.timeChanged) {
    world.clock.setTime(userOptions.picture.timeHour);
  }

  // Forest (never moves or removes individual baked trees)
  CONFIG.FOREST_DENSITY_SCALE = userOptions.forest.undergrowthDensity;
  CONFIG.FOREST_NEAR_RADIUS_M = userOptions.forest.fullTreeDistM;
  CONFIG.FOREST_MID_RADIUS_M = userOptions.forest.billboardDistM;
  sharedUniforms.uForestMidRadiusM.value = userOptions.forest.billboardDistM;
  world.bakedTrees.setTierDistances(
    userOptions.forest.fullTreeDistM,
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  outerLandscape.setTierDistances(
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  world.vegetation.setUndergrowthDensityScale(userOptions.forest.undergrowthDensity);

  // Graphics
  CONFIG.FOG_END_M = userOptions.graphics.viewDistanceM;
  CONFIG.FOG_START_M = Math.round(userOptions.graphics.viewDistanceM * FOG_START_RATIO);
  const shadowOpt = userOptions.graphics.shadows;
  const realSunShadowsOn = shadowOpt !== 'off';
  CONFIG.SHADOW_MODE = realSunShadowsOn ? 'REAL' : 'OFF';
  const sunShadowQuality: SunShadowQuality =
    shadowOpt === 'low' || shadowOpt === 'blob' ? 'low' : shadowOpt === 'high' ? 'high' : 'medium';
  sunShadows.setConfig(realSunShadowsOn, sunShadowQuality);
  if (meta?.timeChanged) {
    sunShadows.markDirty();
  }

  const resSize = resolveResolutionSize(
    userOptions.graphics.resolution,
    window.innerWidth,
    window.innerHeight,
  );
  CONFIG.INTERNAL_W = resSize.w;
  CONFIG.INTERNAL_H = resSize.h;
  lowRes.resize(resSize.w, resSize.h);
  sharedUniforms.uResolution.value.set(resSize.w, resSize.h);
  camera.aspect = lowRes.width / lowRes.height;
  camera.updateProjectionMatrix();
  torch.setAspect(camera.aspect);

  outerLandscape.setVisible(userOptions.graphics.outsideLandscape);
  fpsReadout.classList.toggle('hidden', !userOptions.graphics.showFps || appScreen !== 'game');

  // PS1 filter
  CONFIG.ENABLE_PS1_FILTER = userOptions.ps1.enabled;
  CONFIG.DITHER_STRENGTH = userOptions.ps1.ditherStrength;
  CONFIG.QUANTIZE_BITS = Math.round(clamp(userOptions.ps1.colorDepthBits, 4, 8));
  CONFIG.ENABLE_VERTEX_SNAP = userOptions.ps1.enabled && userOptions.ps1.vertexSnap;
  CONFIG.ENABLE_AFFINE_WARP = userOptions.ps1.enabled && userOptions.ps1.affineWarp;
  sharedUniforms.uSnapEnabled.value = CONFIG.ENABLE_VERTEX_SNAP ? 1.0 : 0.0;
  sharedUniforms.uAffineEnabled.value = CONFIG.ENABLE_AFFINE_WARP ? 1.0 : 0.0;

  post.updateConfig(CONFIG);
  if (paused) needsPausedRender = true;
}

const mainMenu = new MainMenu(document.body, {
  onNewMap: () => showScreen('generator'),
  onLoadMap: () => {
    loadReturnTo = 'menu';
    mainMenu.hide();
    loadMapPanel.show();
  },
  onOptions: () => {
    optionsReturnTo = 'menu';
    mainMenu.hide();
    optionsPanel.show(userOptions);
  },
});

const pauseMenu = new PauseMenu(document.body, {
  onResume: () => resumeGame(),
  onOptions: () => {
    optionsReturnTo = 'pause';
    pauseMenu.hide();
    optionsPanel.show(userOptions, world.clock.getState().hour);
  },
  onSave: (nameOverride) => saveCurrentGame(nameOverride),
  onLoad: () => {
    loadReturnTo = 'pause';
    pauseMenu.hide();
    loadMapPanel.show();
  },
  onQuitToMaps: () => {
    unloadActiveWorld();
    showScreen('menu');
    loadReturnTo = 'menu';
    mainMenu.hide();
    loadMapPanel.show();
  },
  onQuitToGenerator: () => {
    unloadActiveWorld();
    showScreen('generator');
  },
  isDirty: () => isGameDirty(),
  getDefaultSaveName: () => getDefaultSaveName(),
  hasSavedId: () => currentMapMeta !== null,
});

const optionsPanel = new OptionsPanel(document.body, userOptions, {
  onApply: (next, meta) => applyOptions(next, meta),
  onBack: () => {
    optionsPanel.hide();
    if (optionsReturnTo === 'pause' && appScreen === 'game') {
      pauseMenu.show(currentMapMeta?.name ?? getDefaultSaveName());
    } else {
      mainMenu.show();
    }
  },
});

const loadMapPanel = new LoadMapPanel(
  document.body,
  {
    onLoadMap: (data, meta) => {
      loadMapPanel.hide();
      unloadActiveWorld();
      startGeneratedMap(data, meta);
    },
    onBack: () => {
      loadMapPanel.hide();
      if (loadReturnTo === 'pause' && appScreen === 'game') {
        pauseMenu.show(currentMapMeta?.name ?? getDefaultSaveName());
      } else {
        mainMenu.show();
      }
    },
  },
  CONFIG.CHUNK_ZOOM,
);

const mapGenerator = new MapGeneratorScreen(
  document.body,
  CONFIG.DEFAULT_LAT,
  CONFIG.DEFAULT_LON,
  CONFIG.CHUNK_ZOOM,
  {
    onStartGame: (data) => {
      unloadActiveWorld();
      startGeneratedMap(data, null);
    },
    onBack: () => {
      mapGenerator.releaseWorker();
      showScreen('menu');
    },
  },
);

function openPauseMenu(): void {
  if (appScreen !== 'game' || paused) return;
  paused = true;
  controls.enabled = false;
  controls.clearInputs();
  biomePanel.setOpen(false);
  weatherPanel.setOpen(false);
  releasePointerLockSilently();
  pauseMenu.show(currentMapMeta?.name ?? getDefaultSaveName());
}

function resumeGame(): void {
  if (appScreen !== 'game') return;
  paused = false;
  pauseMenu.hide();
  optionsPanel.hide();
  loadMapPanel.hide();
  biomePanel.setOpen(false);
  weatherPanel.setOpen(false);
  controls.enabled = true;
  controls.suppressMouseActions(240);
  prevMs = performance.now();
  controls.requestLock();
}

function unloadActiveWorld(): void {
  flushPendingTorchSave();
  paused = false;
  needsPausedRender = false;
  pauseMenu.hide();
  biomePanel.setOpen(false);
  weatherPanel.setOpen(false);
  torchHintEl.classList.add('hidden');
  placedTorches.clear();
  lastAimEval = _emptyAimEval;
  releasePointerLockSilently();
  controls.enabled = false;
  controls.clearInputs();
  resetPlayerWaterState();
  resetUnderwaterVisuals();
  world.setBakedMap(null);
  world.bakedTrees.setSnowConfig(false, 1800, 0);
  world.vegetation.setSnowConfig(false, 1800);
  sharedUniforms.uSnowEnabled.value = 0;
  sharedUniforms.uTropicalParadise.value = 0;
  sharedUniforms.uTropicalVolcanic.value = 0;
  sharedUniforms.uSnowLineM.value = 1800;
  sharedUniforms.uSnowSeed.value = 0;
  world.resetForOrigin();
  syncGladeUniforms([]);
  heightfieldWorld.clear();
  heightfieldWorld.setVisible(false);
  outerLandscape.clear();
  outerLandscape.setVisible(false);
  worldBorder.clear();
  mapGenerator.releaseWorker();
  currentMapData = null;
  currentMapMeta = null;
  savedSnapshot = null;
  delete document.body.dataset.mode;
}

function showScreen(next: AppScreen): void {
  appScreen = next;
  document.body.dataset.screen = next;

  optionsPanel.hide();
  loadMapPanel.hide();
  pauseMenu.hide();
  if (next !== 'game') {
    paused = false;
    biomePanel.setOpen(false);
    weatherPanel.setOpen(false);
  }
  fpsReadout.classList.toggle('hidden', !userOptions.graphics.showFps || next !== 'game');
  hotbar.setVisible(next === 'game');

  if (next === 'menu') {
    releasePointerLockSilently();
    controls.enabled = false;
    controls.clearInputs();
    resetUnderwaterVisuals();
    canvasRoot.classList.add('hidden');
    mapGenerator.hide();
    mainMenu.show();
  } else if (next === 'generator') {
    releasePointerLockSilently();
    controls.enabled = false;
    controls.clearInputs();
    resetUnderwaterVisuals();
    canvasRoot.classList.add('hidden');
    mainMenu.hide();
    mapGenerator.show();
  } else {
    mainMenu.hide();
    mapGenerator.hide();
    canvasRoot.classList.remove('hidden');
    paused = false;
    controls.enabled = true;
    controls.suppressMouseActions(240);
    handleResize();
    prevMs = performance.now();
  }
}

function startGeneratedMap(data: GeneratedMapData, meta: SavedMapMeta | null): void {
  currentMapData = data;
  currentMapMeta = meta;
  origin = createWorldOrigin(data.params.lat, data.params.lon, CONFIG.CHUNK_ZOOM);

  world.resetForOrigin();
  world.setTerrainMode(true);
  world.vegetation.setVisible(true);

  const forestField = heightfieldWorld.loadMap(data, CONFIG);
  heightfieldWorld.setVisible(true);
  outerLandscape.load(data.outerLandscape, computeMapTreeSeed(data.params.lat, data.params.lon));
  outerLandscape.setTierDistances(
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  outerLandscape.setVisible(userOptions.graphics.outsideLandscape);
  worldBorder.build(data, BORDER_PAD_M);
  world.setWaterSampleProvider(() => heightfieldWorld.getWaterSamples());
  const treeLineM = estimateTreeLineM(data.params.lat);
  const mapSeed = computeBiomeSeed(data.params.lat, data.params.lon);
  const snowCfg = resolveMapSnowConfig(data.params, data.params.lat, treeLineM, data.params.lon);
  sharedUniforms.uSnowEnabled.value = snowCfg.enabled ? 1 : 0;
  sharedUniforms.uSnowLineM.value = snowCfg.baseSnowLineM;
  sharedUniforms.uSnowSeed.value = mapSeed;
  const loadClimate = lookupClimateWeights(data.params.lat, data.params.lon);
  const tpActive = isDryTropicalCoastBlocked(loadClimate)
    ? 0
    : lookupTropicalParadiseWeight(data.params.lat, data.params.lon);
  sharedUniforms.uTropicalParadise.value = tpActive;
  sharedUniforms.uTropicalVolcanic.value =
    tpActive > 0.01 ? lookupTropicalVolcanicFactor(data.params.lat, data.params.lon) : 0;
  world.vegetation.setSnowConfig(snowCfg.enabled, snowCfg.baseSnowLineM);
  const eco = data.ecology;
  const hasEcoMask = !!(eco && eco.warpedBiomeMask.length === eco.size * eco.size);
  const gridN = data.gridSize;
  const hasBankMask = data.bankMask && data.bankMask.length === gridN * gridN;
  const hasBankWeight = data.bankWeight && data.bankWeight.length === gridN * gridN;

  const ecoScale = computeBiomeScaleFactor(data.sizeM);
  const regionWaveM = lerp(520, 1380, hash1D(mapSeed, 5101)) * ecoScale;
  const subRegionWaveM = lerp(380, 760, hash1D(mapSeed, 5113)) * ecoScale;
  const regionFreq = 1.0 / Math.max(120, regionWaveM);
  const subRegionFreq = 1.0 / Math.max(100, subRegionWaveM);
  const regionWarpAmpM = lerp(110, 260, hash1D(mapSeed, 5129)) * ecoScale;
  const ecoSizeRef = eco?.size ?? Math.min(gridN, 128);
  const ecoCellM = data.sizeM / Math.max(1, ecoSizeRef - 1);
  const texSizeRef = Math.min(512, gridN);
  // Match heightfieldWorld.ts domain-warped biome mask upsampling so ground flora never forms square texel blocks
  const upsampleWarpM = eco && eco.size < texSizeRef ? Math.min(68, ecoCellM * 1.15) : 0;
  const biomeWarpFreq = 0.0095 * (55 / Math.max(16, ecoCellM));
  const biomeWarpSeed = ((Math.round(data.params.lat * 1000) * 73856093) ^ (Math.round(data.params.lon * 1000) * 19349663)) >>> 0;
  const valStep = Math.max(2, Math.min(4, Math.round(ecoSizeRef / 48)));
  const valDistM = Math.max(12, ecoCellM * valStep);
  const absLatConst = Math.abs(data.params.lat);
  let cachedSeasonDay = -1;
  let cachedRawSeason: ReturnType<typeof getSeasonFromDayOfYear> = 'summer';

  world.vegetation.setWaterExclusion((wx, wz) => heightfieldWorld.getWaterSignedDistance(wx, wz), 5);
  world.vegetation.setChunkField('hf', -data.halfM, -data.halfM, data.sizeM, forestField);
  world.vegetation.setGroundContext(mapSeed, (wx, wz, out) => {
    const u = clamp((wx + data.halfM) / data.sizeM, 0, 1);
    const v = clamp((wz + data.halfM) / data.sizeM, 0, 1);
    const bx = clamp(Math.round(u * (gridN - 1)), 0, gridN - 1);
    const bz = clamp(Math.round(v * (gridN - 1)), 0, gridN - 1);
    const bi = bz * gridN + bx;
    const bankCode = hasBankMask ? data.bankMask[bi] : 0;
    const bankWByte = hasBankWeight ? data.bankWeight[bi] : 0;
    out.bankCode = bankCode;
    out.bankWeight = bankWByte / 255;

    const wDist = heightfieldWorld.getWaterSignedDistance(wx, wz);
    out.waterDistM = wDist;

    if (hasEcoMask && eco) {
      let uBiome = u;
      let vBiome = v;
      if (upsampleWarpM > 0 && bankWByte <= 60 && wDist > 0.8) {
        const dxM = (fbm2D(wx * biomeWarpFreq, wz * biomeWarpFreq, 2, biomeWarpSeed + 131) - 0.5) * 2.0 * upsampleWarpM;
        const dzM = (fbm2D(wx * biomeWarpFreq + 17.3, wz * biomeWarpFreq - 11.7, 2, biomeWarpSeed + 277) - 0.5) * 2.0 * upsampleWarpM;
        uBiome = clamp(u + dxM / data.sizeM, 0, 1);
        vBiome = clamp(v + dzM / data.sizeM, 0, 1);
      }
      const ex = clamp(Math.round(uBiome * (eco.size - 1)), 0, eco.size - 1);
      const ez = clamp(Math.round(vBiome * (eco.size - 1)), 0, eco.size - 1);
      out.biomeCode = eco.warpedBiomeMask[ez * eco.size + ex];
    } else {
      out.biomeCode = data.biomeMask[bi];
    }

    const elev = sampler.heightAt(wx, wz) ?? data.minElev;
    // 4-tap macro aspect & valley concavity matching computeMapEcology
    const vhL = sampler.heightAt(wx - valDistM, wz) ?? elev;
    const vhR = sampler.heightAt(wx + valDistM, wz) ?? elev;
    const vhU = sampler.heightAt(wx, wz - valDistM) ?? elev;
    const vhD = sampler.heightAt(wx, wz + valDistM) ?? elev;
    const vdz = (vhD - vhU) / (2 * valDistM);
    const vdx = (vhR - vhL) / (2 * valDistM);
    const vnLen = Math.hypot(-vdx, 1, -vdz) || 1;
    const macroNorth = clamp(vdz / vnLen, -1, 1);
    const ringMean = (vhL + vhR + vhU + vhD) * 0.25;
    const valley = clamp((ringMean - elev) / Math.max(10, valDistM * 0.16), -0.5, 1.0);
    out.valley = valley;

    // Fine 8m slope lookup (falls back cleanly inside height bounds)
    const slope = computeTerrainSlopeDeg(wx, wz);
    out.slopeDeg = slope;
    const localTl = computeLocalTreeLineM(wx, wz, treeLineM, mapSeed);
    const altR = clamp(elev / Math.max(80, localTl), 0, 1.5);
    out.altRatio = altR;

    // Deterministic macro + sub-region noise matching computeMapEcology
    const macroNoise = domainWarpedFbm(wx, wz, regionFreq, regionWarpAmpM, mapSeed + 5119, 2);
    const subNoise = fbm2D(wx * subRegionFreq, wz * subRegionFreq, 2, mapSeed + 5237);
    const blendNoise = clamp(macroNoise * 0.72 + subNoise * 0.28, 0, 1);

    const climate = estimateTemperatureAndMoisture({
      absLat: absLatConst,
      altRatio: altR,
      northFacing: macroNorth,
      waterDistM: wDist,
      valley,
      slopeDeg: slope,
      noise: blendNoise,
    });
    out.moisture = climate.moistureNorm;
    out.tempNorm = climate.tempNorm;
    out.absLat = absLatConst;

    const doy = world.clock.getState().dayOfYear;
    if (doy !== cachedSeasonDay) {
      cachedSeasonDay = doy;
      cachedRawSeason = getSeasonFromDayOfYear(doy, data.params.lat);
    }
    const rawSeason = cachedRawSeason;

    if (snowCfg.enabled && elev > snowCfg.baseSnowLineM - 160) {
      const ridgeCurv = clamp(-((ringMean - elev) / valDistM) * 6.5, -1, 1);
      const s = evaluateSnowAt({
        wx,
        wz,
        elevM: elev,
        slopeDeg: slope,
        ridgeCurv,
        northFacing: macroNorth,
        baseSnowLineM: snowCfg.baseSnowLineM,
        enabled: true,
        seed: mapSeed,
      });
      out.snowCoverage = s.coverage;
      out.snowDeep = s.deep;
    } else {
      out.snowCoverage = 0;
      out.snowDeep = 0;
    }
    // World terrain & foliage stay green below the snowline regardless of real-world wall-clock date;
    // keep strict winter gating on snowy patches while letting snow-free forests grow autumn fungi/flora.
    out.season = rawSeason === 'winter' && out.snowCoverage <= 0.08 && out.snowDeep <= 0.05 ? 'autumn' : rawSeason;
  });

  const mapParadiseCw = lookupClimateWeights(data.params.lat, data.params.lon);
  const isParadiseMap =
    mapParadiseCw.tropicalParadise > 0.25 && !isDryTropicalCoastBlocked(mapParadiseCw);
  if (isParadiseMap) {
    syncGladeUniforms([]);
  } else if (data.sunnyGlades !== undefined) {
    syncGladeUniforms(data.sunnyGlades);
  } else {
    const organicGlades = findSunnyGladeSites({
      halfM: data.halfM,
      seedLat: data.params.lat,
      seedLon: data.params.lon,
      treeLineM,
      getHeight: (x, z) => sampler.heightAt(x, z),
      getWaterDistM: (x, z) => heightfieldWorld.getWaterSignedDistance(x, z),
      getSlopeDeg: computeTerrainSlopeDeg,
      isSnowy: (x, z) => {
        if (!snowCfg.enabled) return false;
        const h = sampler.heightAt(x, z);
        if (h === null || !Number.isFinite(h)) return false;
        return (
          evaluateSnowAt({
            wx: x,
            wz: z,
            elevM: h,
            slopeDeg: computeTerrainSlopeDeg(x, z),
            baseSnowLineM: snowCfg.baseSnowLineM,
            enabled: true,
            seed: mapSeed,
          }).coverage > 0.04
        );
      },
      isForestOrGrass: (x, z) => {
        const gx = clamp(Math.round(((x + data.halfM) / data.sizeM) * (data.gridSize - 1)), 0, data.gridSize - 1);
        const gz = clamp(Math.round(((z + data.halfM) / data.sizeM) * (data.gridSize - 1)), 0, data.gridSize - 1);
        const eco = data.ecology;
        if (eco && eco.warpedBiomeMask.length === eco.size * eco.size) {
          const ex = clamp(Math.round(((x + data.halfM) / data.sizeM) * (eco.size - 1)), 0, eco.size - 1);
          const ez = clamp(Math.round(((z + data.halfM) / data.sizeM) * (eco.size - 1)), 0, eco.size - 1);
          const b = eco.warpedBiomeMask[ez * eco.size + ex];
          return b === BIOME_FOREST || b === BIOME_GRASS;
        }
        const b = data.biomeMask[gz * data.gridSize + gx];
        return b === BIOME_FOREST || b === BIOME_GRASS;
      },
      maxSites: 2,
      ensureOneFallback: false,
    });
    syncGladeUniforms(organicGlades);
  }

  world.setBakedMap(
    data.bakedTrees ?? null,
    data.removedTreeIds ?? [],
    data.halfM,
    userOptions.forest.farForestDistM,
  );
  world.bakedTrees.setSnowConfig(snowCfg.enabled, snowCfg.baseSnowLineM, mapSeed);
  world.bakedTrees.setTierDistances(
    userOptions.forest.fullTreeDistM,
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  world.vegetation.setUndergrowthDensityScale(userOptions.forest.undergrowthDensity);

  // Restore saved player state when present, otherwise use safe spawn
  resetPlayerWaterState();
  resetUnderwaterVisuals();
  if (data.playerState) {
    const ps = data.playerState;
    player.x = ps.x;
    player.y = ps.y;
    player.z = ps.z;
    player.vy = 0;
    player.grounded = false;
    player.waitingForTerrain = false;
    controls.yaw = ps.yaw;
    controls.pitch = ps.pitch;
    controls.flyMode = ps.flyMode;
    world.clock.setTime(ps.timeHour);
    const parsedDate = new Date(ps.timeDateIso);
    if (!Number.isNaN(parsedDate.getTime())) world.clock.setDate(parsedDate);
  } else {
    const spawn = heightfieldWorld.getSafeSpawnPoint();
    const groundY = sampler.heightAt(spawn.x, spawn.z) ?? spawn.y ?? data.minElev;
    player.x = spawn.x;
    player.z = spawn.z;
    player.y = groundY + CONFIG.PLAYER_EYE_HEIGHT_M + 0.35;
    player.vy = 0;
    player.grounded = false;
    player.waitingForTerrain = false;
    controls.yaw = 0.25;
    controls.pitch = -0.06;
    controls.flyMode = false;
    world.clock.setTime(userOptions.picture.timeHour);
  }

  // Apply configured placed-torch light pool budget strictly on map load (never mid-play)
  placedTorches.setLightBudgetForLoad(resolvePlacedTorchLightCount(userOptions.graphics.placedTorchLights));
  _aimQuery.mapHalfM = data.halfM;

  // Restore saved torches & hotbar count (backward-safe defaults: [] and 16 torches)
  const loadedCount =
    typeof data.torchCount === 'number' && Number.isFinite(data.torchCount)
      ? data.torchCount
      : 16;
  hotbar.state.setTorchCount(loadedCount);
  placedTorches.loadRecords(data.placedTorches);
  if (data.removedTreeIds && data.removedTreeIds.length > 0) {
    const refunded = placedTorches.removeAttachedToTreeIds(new Set(data.removedTreeIds), false);
    if (refunded.length > 0) {
      hotbar.state.addTorch(refunded.length);
    }
  }
  hotbar.syncCount();

  world.bakedTrees.warmAround(player.x, player.z);
  outerLandscape.warmAround(player.x, player.z);
  // Loaded maps start clean; unsaved newly generated maps prompt before leaving
  savedSnapshot = meta ? captureSnapshot() : null;

  document.body.dataset.mode = 'generated';
  showScreen('game');
  // Pre-compile all active scene shaders & perform initial sun shadow bake during load
  // so shadow re-bakes and placing/selecting torches never stutter mid-play.
  sunShadows.markDirty();
  renderer.compile(scene, camera);
  renderWorldFrame(0);
}

// Approved hotkeys only: F (fly in controls), Esc (pause), plus hidden B (biomes) & P (weather)
controls.onToggle('pause', () => {
  if (appScreen !== 'game') return;
  if (optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || pauseMenu.isOpen()) return;
  openPauseMenu();
});

controls.onToggle('biomes', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen()) return;
  biomePanel.toggle();
});

controls.onToggle('weather', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen()) return;
  weatherPanel.toggle();
});

controls.onToggle('torchRotate', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) return;
  if (!hotbar.state.isTorchHeld()) return;
  placedTorches.rotatePreviewStep();
});

controls.onToggle('torchToggle', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) return;
  if (!controls.isLocked || camUnderwater) return;
  const id = lastAimEval.aimedTorchId;
  if (!id) return;
  const nowLit = placedTorches.toggleLit(id);
  if (nowLit === null) return;
  if (nowLit) audio.playTorchRelight();
  else audio.playTorchExtinguish();
  persistTorchState();
});

controls.onMouseAction('secondary', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) return;
  if (camUnderwater || !hotbar.state.isTorchHeld()) return;
  const hit = lastAimEval.placementHit;
  if (!hit) return;
  if (!hotbar.state.consumeTorch()) return;
  placedTorches.placeFromHit(hit);
  hotbar.syncCount();
  audio.playTorchPlace();
  persistTorchState();
});

controls.onMouseAction('primary', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) return;
  const id = lastAimEval.aimedTorchId;
  if (!id) return;
  const broken = placedTorches.breakTorch(id);
  if (!broken) return;
  hotbar.state.addTorch(1);
  hotbar.syncCount();
  audio.playTorchBreak();
  persistTorchState();
});

const handleHotbarKeyDown = (e: KeyboardEvent) => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) {
    return;
  }
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
    return;
  }
  if (e.code.startsWith('Digit') && e.code.length === 6) {
    const num = Number(e.code.charCodeAt(5) - 48);
    if (num >= 1 && num <= 9) hotbar.selectSlot(num - 1);
  } else if (e.code.startsWith('Numpad') && e.code.length === 7) {
    const num = Number(e.code.charCodeAt(6) - 48);
    if (num >= 1 && num <= 9) hotbar.selectSlot(num - 1);
  }
};
const handleHotbarWheel = (e: WheelEvent) => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) {
    return;
  }
  if (Math.abs(e.deltaY) < 4) return;
  hotbar.cycle(e.deltaY > 0 ? 1 : -1);
};
window.addEventListener('keydown', handleHotbarKeyDown);
window.addEventListener('wheel', handleHotbarWheel, { passive: true });

function handleResize(): void {
  renderer.setSize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight), true);
  if (userOptions.graphics.resolution === 'native') {
    const resSize = resolveResolutionSize('native', window.innerWidth, window.innerHeight);
    CONFIG.INTERNAL_W = resSize.w;
    CONFIG.INTERNAL_H = resSize.h;
    lowRes.resize(resSize.w, resSize.h);
    sharedUniforms.uResolution.value.set(resSize.w, resSize.h);
    post.updateConfig(CONFIG);
  }
  camera.aspect = lowRes.width / lowRes.height;
  camera.updateProjectionMatrix();
  torch.setAspect(camera.aspect);
  if (paused) needsPausedRender = true;
}
window.addEventListener('resize', handleResize);
handleResize();

applyOptions(userOptions);
showScreen('menu');

let rafId = 0;
let disposed = false;
let prevMs = performance.now();
let elapsed = 0;
let fpsAccum = 0;
let smoothedFps = 60;

function afterDraw(cb: () => void): void {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  const poll = () => {
    if (disposed) return;
    if (sync && gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) {
      rafId = window.setTimeout(poll, 5);
    } else {
      if (sync) gl.deleteSync(sync);
      rafId = window.setTimeout(cb, 80);
    }
  };
  rafId = window.setTimeout(poll, 5);
}

const _forestFogTint = new THREE.Color(0x283623);
const _gladeFogColor = new THREE.Color(0xf5d694);
const _gladeHemiSky = new THREE.Color(0xbfd9ff);
const _gladeHemiGround = new THREE.Color(0x9ea846);
const _gladeSunColor = new THREE.Color(0xffe49c);
const _oasisWhiteSunColor = new THREE.Color(0xfffdf5);
const _oasisDustFogColor = new THREE.Color(0xd9bd94);
const _oasisColdNightFogColor = new THREE.Color(0x162448);
const _oasisColdNightSky = new THREE.Color(0x284070);
const _savannaGoldenHazeColor = new THREE.Color(0xe6be78);
const _savannaDryDustColor = new THREE.Color(0xd99e62);
const _savannaOrangeSunsetColor = new THREE.Color(0xf27d32);
const _savannaWarmSunColor = new THREE.Color(0xffe19e);
const _tpHumidHazeColor = new THREE.Color(0xa6dce8);
const _tpPinkOrangeSunsetColor = new THREE.Color(0xff8e6b);
const _tpWarmSunColor = new THREE.Color(0xfff1cc);
const _tpWarmNightFogColor = new THREE.Color(0x1c2840);
const _tpWarmNightSkyColor = new THREE.Color(0x32466e);
const _uwFogColor = new THREE.Color(CONFIG.UNDERWATER_FOG_COLOR);
const _uwDeepColor = new THREE.Color(0x061b24);
const _uwNightColor = new THREE.Color(0x02080e);
const _cloudHorizonColor = new THREE.Color(CONFIG.FOG_COLOR);
const _torchBounceSky = new THREE.Color(0x5c5347);
const _torchBounceGround = new THREE.Color(0x3b3328);
const _stormFogRain = new THREE.Color(0x525d69);
const _stormFogSnow = new THREE.Color(0xa6b5c4);
const _stormFogDistant = new THREE.Color(0x4c5061);
const _stormAmbientTint = new THREE.Color(0x637180);
const _lightningFlashColor = new THREE.Color(0xdbe8ff);
const _distantFlashColor = new THREE.Color(0xb2bdd6);
const _stormBlendFog = new THREE.Color();
const _torchWorldPos = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _aimTreesScratch: TorchTreeCollider[] = [];
const _aimLogsScratch: LogCollider[] = [];
const _aimStumpsScratch: TorchStumpCollider[] = [];
const _aimRocksScratch: TorchRockCollider[] = [];
const _aimQuery: RaycastWorldQuery = {
  heightAt: (x, z) => sampler.heightAt(x, z),
  normalAt: (x, z, out) => sampler.normalAt(x, z, out),
  isWaterAt: (x, z, y) => {
    const w = heightfieldWorld.getWaterAt(x, z);
    return w !== null && y <= w.surfaceY + 0.06;
  },
  isSnowAt: (_x, _z, y) =>
    sharedUniforms.uSnowEnabled.value > 0.5 && y >= sharedUniforms.uSnowLineM.value,
  mapHalfM: 3500,
  trees: _aimTreesScratch,
  logs: _aimLogsScratch,
  stumps: _aimStumpsScratch,
  rocks: _aimRocksScratch,
};
const _waterQuery = (wx: number, wz: number) => heightfieldWorld.getWaterAt(wx, wz);
const _forestEnv: ForestCollisionEnv = {
  collectTrunks: (px, pz, rad, out) => {
    world.collectNearbyTrunks(px, pz, rad, out);
  },
  collectLogs: (px, pz, rad, out) => {
    world.collectNearbyLogs(px, pz, rad, out);
  },
  shrubDensityAt: (px, pz) => world.vegetation.sampleForestAt(px, pz)?.shrubDensity ?? 0,
};

function renderWorldFrame(dtSim: number): void {
  _playerVec.set(
    player.x,
    player.y - (player.crouchOffset ?? 0) + (player.bobOffsetY ?? 0),
    player.z,
  );
  camera.position.copy(_playerVec);
  camera.rotation.y = controls.yaw;
  camera.rotation.x = controls.pitch;

  // Waterline transition with ±3 cm hysteresis so bobbing at the surface never flickers
  const wasCamUnderwater = camUnderwater;
  const camWater = heightfieldWorld.getWaterAt(_playerVec.x, _playerVec.z);
  if (camUnderwater) {
    if (!camWater || _playerVec.y > camWater.surfaceY + 0.03) {
      camUnderwater = false;
    } else {
      camWaterSurfaceY = camWater.surfaceY;
    }
  } else if (camWater && _playerVec.y < camWater.surfaceY - 0.03) {
    camUnderwater = true;
    camWaterSurfaceY = camWater.surfaceY;
  }

  const baseElevM = heightfieldWorld.loadedMap?.minElev ?? 0;
  const groundAtPlayer = sampler.heightAt(player.x, player.z);
  const altAboveGround = Math.max(0, _playerVec.y - (groundAtPlayer ?? baseElevM));
  const nearFar = resolveCloudCameraNearFar(altAboveGround);
  if (Math.abs(nearFar.near - lastCamNear) > 0.05) {
    camera.near = nearFar.near;
    camera.far = nearFar.far;
    camera.updateProjectionMatrix();
    lastCamNear = nearFar.near;
  }

  sharedUniforms.uCameraPos.value.copy(_playerVec);
  const activeLat = heightfieldWorld.loadedMap?.params.lat ?? origin.lat;
  sharedUniforms.uTreeLineM.value = estimateTreeLineM(activeLat);
  sharedUniforms.uBaseElevation.value = baseElevM;
  sharedUniforms.uForestMidRadiusM.value = userOptions.forest.billboardDistM;

  const yawVel = dtSim > 0.001 ? clamp((controls.yaw - prevTorchYaw) / dtSim, -6, 6) : 0;
  const pitchVel = dtSim > 0.001 ? clamp((controls.pitch - prevTorchPitch) / dtSim, -6, 6) : 0;
  prevTorchYaw = controls.yaw;
  prevTorchPitch = controls.pitch;
  hotbar.tick(dtSim);

  torch.update({
    equipped: hotbar.state.isTorchHeld(),
    elapsed,
    dt: dtSim,
    camera,
    camPos: _playerVec,
    moveSpeed: player.moveSpeed ?? 0,
    sprinting: controls.input.run,
    crouching: controls.input.crouch,
    yawVel,
    pitchVel,
    underwater: camUnderwater,
    groundY: groundAtPlayer ?? undefined,
  });

  // Update placed torches (fixed 1/2/4-light pool, distant flame glows, pooled sparks)
  placedTorches.update(dtSim, elapsed, _playerVec);

  // Evaluate 3 m aim target for placement preview, break, and tiny "E" hint (zero per-frame allocations)
  const canAim = appScreen === 'game' && !paused && !camUnderwater && !optionsPanel.isOpen() && !loadMapPanel.isOpen() && !biomePanel.isOpen() && !weatherPanel.isOpen();
  if (canAim) {
    camera.getWorldDirection(_aimDir);
    world.collectNearbyTorchTrees(_playerVec.x, _playerVec.z, 5.5, _aimTreesScratch);
    _aimLogsScratch.length = 0;
    world.collectNearbyLogs(_playerVec.x, _playerVec.z, 6.5, _aimLogsScratch);
    world.collectNearbyTorchStumps(_playerVec.x, _playerVec.z, 5.0, _aimStumpsScratch);
    world.collectNearbyTorchRocks(_playerVec.x, _playerVec.z, 5.5, _aimRocksScratch);
    lastAimEval = placedTorches.evaluateAim(
      _playerVec.x, _playerVec.y, _playerVec.z,
      _aimDir.x, _aimDir.y, _aimDir.z,
      _aimQuery,
      hotbar.state.isTorchHeld(),
      elapsed,
    );
    torchHintEl.classList.toggle('hidden', lastAimEval.aimedTorchId === null);
  } else {
    placedTorches.hidePreview();
    lastAimEval = _emptyAimEval;
    torchHintEl.classList.add('hidden');
  }

  torch.getWorldPosition(_torchWorldPos);
  const torchGlow = torch.getGlow();
  world.setTorchShadowState(
    !camUnderwater && torchGlow > 0.02,
    _torchWorldPos.x,
    _torchWorldPos.z,
    22,
    torchGlow,
  );

  const activeLon = heightfieldWorld.loadedMap?.params.lon ?? origin.lon;
  const loadedMinElev = heightfieldWorld.loadedMap?.minElev ?? 0;
  const loadedMaxElev = heightfieldWorld.loadedMap?.maxElev ?? 1000;
  const playerAltRatio = clamp((_playerVec.y - loadedMinElev) / Math.max(100, loadedMaxElev - loadedMinElev), 0, 1);
  const playerClimate = dominantClimateKind(estimateClimateWeights(activeLat, activeLon, playerAltRatio));
  world.weather.setClimateKind(playerClimate, false);
  const warmLowland = isWarmLowlandClimate(playerClimate, _playerVec.y, sharedUniforms.uSnowLineM.value);

  const targetSnowBlend = computeLocalSnowBlend({
    elevM: _playerVec.y,
    baseSnowLineM: sharedUniforms.uSnowLineM.value,
    snowEnabled: sharedUniforms.uSnowEnabled.value > 0.5,
    latDeg: activeLat,
    snowModeBlend: world.weather.getState().snowModeBlend,
    wx: _playerVec.x,
    wz: _playerVec.z,
    seed: sharedUniforms.uSnowSeed.value,
    warmLowland,
  });
  world.weather.updateLocalColdness(targetSnowBlend, dtSim);

  const wf = world.updateFrame(dtSim, elapsed, camera, _playerVec, origin, true, baseElevM);
  const wState = wf.weather;
  const pal = wf.palette;
  const nf = wf.celestial.nightFactor;
  const localSnow = wState.localSnowFactor;
  // Strictly forbid rain inside snowy zones and snow in warm lowlands (auto mode).
  const rainPrecip = localSnow >= 0.72 ? 0 : wState.rainIntensity * (1 - smoothstep(0.18, 0.72, localSnow));
  const snowPrecip =
    warmLowland && wState.mode === 'auto'
      ? 0
      : wState.precipAmount * smoothstep(0.10, 0.78, localSnow);
  const stormAmt = wState.stormIntensity;
  const fogBoost = wState.fogBoost;
  const flash = wState.lightningFlash;
  const activeSeason = getSeasonFromDayOfYear(world.clock.getState().dayOfYear, activeLat);
  world.bakedTrees.setDateFruitingAutumn(isOasisDateFruitingSeason(activeSeason));
  const savWet = computeSavannaWetSeasonFactor(world.clock.getState().dayOfYear, activeLat);
  sharedUniforms.uSavannaWetness.value = savWet;
  world.vegetation.setSavannaWetSeason(savWet);

  const nightLight = computeNightLighting(wf.celestial, wState.cloudCoverage);
  const cloudLight = world.sky.getCloudLighting();
  const atmo = wf.skyAtmosphere;
  const effHorizonHex = lerpHex(lerpHex(pal.horizon, nightLight.skyHorizonHex, nf), atmo.horizonHex, atmo.twilightWeight);
  _cloudHorizonColor.setHex(effHorizonHex);
  heightfieldWorld.setWaterLighting(effHorizonHex, nf, rainPrecip, wState.windSpeed);
  sharedUniforms.uWetness.value = wState.wetness;
  sharedUniforms.uRainIntensity.value = rainPrecip;
  sharedUniforms.uWeatherTime.value = elapsed;
  sharedUniforms.uWindDir.value.set(wState.windDirX, wState.windDirZ);
  sharedUniforms.uWindStrength.value = wState.windSpeed;

  const fogScale = Math.max(0.25, CONFIG.FOG_DENSITY);
  lastGoldenHourFactor = wf.goldenHourFactor;
  lastSunElevDeg = wf.celestial.sunElevationDeg;
  lastActiveGladeId = wf.activeGladeId;
  sharedUniforms.uGladeGolden.value = wf.goldenHourFactor * (1 - clamp(stormAmt * 0.85, 0, 1));

  const canopyHeightFade =
    groundAtPlayer !== null ? clamp(1 - (player.y - groundAtPlayer - 10) / 22, 0, 1) : 0;
  const canopyDim = CONFIG.ENABLE_DENSE_FOREST
    ? clamp((wf.forestCover - 0.30) / 0.60, 0, 1) * canopyHeightFade
    : 0;

  fog.color.copy(_cloudHorizonColor).lerp(_forestFogTint, canopyDim * 0.30 * (1 - nf * 0.92));
  const baseFogNear = CONFIG.FOG_START_M / fogScale;
  const baseFogFar = CONFIG.FOG_END_M / fogScale;
  fog.near = baseFogNear * (1 - canopyDim * 0.44);
  fog.far = baseFogFar * (1 - canopyDim * 0.32);

  // Weather atmospheric haze: cool slate for rain/storm, icy pale blue-grey for snow, moody indigo for dry distant thunder
  if (stormAmt > 0.01 || snowPrecip > 0.01 || fogBoost > 0.01) {
    const snowHazeMix = clamp(localSnow * (0.4 + snowPrecip * 0.6), 0, 1);
    const isDryThunder = wState.activeKind === 'distant_thunder';
    _stormBlendFog.copy(isDryThunder ? _stormFogDistant : _stormFogRain).lerp(_stormFogSnow, snowHazeMix);
    const dayKeep = 1 - nf * 0.78;
    const fogTintMix = clamp((stormAmt * 0.68 + snowPrecip * 0.45) * dayKeep, 0, 0.84);
    fog.color.lerp(_stormBlendFog, fogTintMix);
    fog.near *= 1 - fogBoost * 0.56;
    fog.far *= 1 - fogBoost * (0.42 + snowPrecip * 0.14);
    fog.far = Math.max(fog.near + 45, fog.far);
  }

  _nightAmbientSky.setHex(nightLight.ambientSkyHex);
  _nightAmbientGround.setHex(nightLight.ambientGroundHex);
  hemi.color.setHex(lerpHex(pal.ambientSky, atmo.ambientSkyHex, atmo.twilightWeight * 0.85)).lerp(_nightAmbientSky, nf * (1 - atmo.twilightWeight * 0.65));
  hemi.groundColor.setHex(lerpHex(pal.ambientGround, atmo.ambientGroundHex, atmo.twilightWeight * 0.85)).lerp(_nightAmbientGround, nf * (1 - atmo.twilightWeight * 0.65));
  const effAmbientInt = lerp(pal.ambientIntensity, nightLight.ambientIntensity, nf);
  hemi.intensity = effAmbientInt * userOptions.picture.ambient * (1 - canopyDim * 0.22);
  if (stormAmt > 0.01) {
    hemi.color.lerp(_stormAmbientTint, stormAmt * 0.42 * (1 - nf * 0.75));
    hemi.intensity *= 1 - stormAmt * 0.22 * (1 - nf * 0.5);
  }

  // Subtle torch-only bounce at night so surfaces facing away from the flame never crush to pure black.
  // Strictly zero in daytime (nf === 0) or when the torch is holstered (torchGlow === 0).
  const torchNightMix = !camUnderwater ? clamp(torchGlow * nf, 0, 1) : 0;
  if (torchNightMix > 0.005) {
    hemi.color.lerp(_torchBounceSky, torchNightMix * 0.65);
    hemi.groundColor.lerp(_torchBounceGround, torchNightMix * 0.75);
    hemi.intensity = Math.max(hemi.intensity, 0.085 * torchNightMix * userOptions.picture.ambient);
  }
  sun.color.setHex(lerpHex(pal.lightColor, atmo.lightColorHex, atmo.twilightWeight));
  const effSunInt = lerp(pal.lightIntensity, nightLight.moonLightIntensity, nf);
  const stormSunAtten = 1 - clamp(stormAmt * 0.72 + wState.precipAmount * 0.35, 0, 0.88);
  sun.intensity = effSunInt * userOptions.picture.sun * (1 - canopyDim * 0.28) * stormSunAtten;

  // Lightning flash briefly illuminates sky, fog, ambient, and ground
  if (flash > 0.01 && !camUnderwater) {
    const fCol = wState.lightningIsDistant ? _distantFlashColor : _lightningFlashColor;
    const fPow = wState.lightningIsDistant ? flash * 0.42 : flash;
    fog.color.lerp(fCol, clamp(fPow * (wState.lightningIsDistant ? 0.34 : 0.62), 0, 0.78));
    hemi.color.lerp(fCol, clamp(fPow * 0.65, 0, 0.85));
    hemi.intensity += fPow * (wState.lightningIsDistant ? 0.35 : 1.05);
    sun.intensity += fPow * (wState.lightningIsDistant ? 0.15 : 0.95);
  }

  if (!camUnderwater && wf.gladeAura > 0.005) {
    const ga = wf.gladeAura * (1 - clamp(stormAmt * 0.85, 0, 1));
    fog.color.lerp(_gladeFogColor, ga * 0.48);
    fog.near = lerp(fog.near, Math.max(fog.near, 110), ga * 0.45);
    fog.far = lerp(fog.far, Math.max(fog.far, 580), ga * 0.28);
    hemi.color.lerp(_gladeHemiSky, ga * 0.42);
    hemi.groundColor.lerp(_gladeHemiGround, ga * 0.55);
    hemi.intensity *= 1 + ga * 0.28;
    sun.color.lerp(_gladeSunColor, ga * 0.48);
    sun.intensity *= 1 + ga * 0.24;
    post.setGladeAura(ga);
  } else {
    post.setGladeAura(0);
  }
  if (playerClimate === 'hotDesert' && !camUnderwater) {
    const oasisAtmo = computeOasisAtmosphereProfile(nf, stormAmt);
    sun.color.lerp(_oasisWhiteSunColor, oasisAtmo.dayHardLightMix);
    sun.intensity *= oasisAtmo.sunIntensityMult;
    hemi.intensity *= oasisAtmo.ambientIntensityMult;
    if (oasisAtmo.warmDustMix > 0.01) {
      fog.color.lerp(_oasisDustFogColor, oasisAtmo.warmDustMix);
    }
    if (oasisAtmo.coldNightMix > 0.01) {
      fog.color.lerp(_oasisColdNightFogColor, oasisAtmo.coldNightMix * 0.45);
      hemi.color.lerp(_oasisColdNightSky, oasisAtmo.coldNightMix * 0.50);
      fog.near *= oasisAtmo.nightClarityMult;
      fog.far *= oasisAtmo.nightClarityMult;
    }
  }
  if (playerClimate === 'savanna' && !camUnderwater) {
    const savAtmo = computeSavannaAtmosphereProfile(nf, savWet, stormAmt, wf.celestial.sunElevationDeg);
    sun.color.lerp(_savannaWarmSunColor, savAtmo.warmSunMix);
    sun.intensity *= savAtmo.sunIntensityMult;
    hemi.intensity *= savAtmo.bigSkyAmbientMult;
    fog.near *= savAtmo.bigSkyFogMult;
    fog.far *= savAtmo.bigSkyFogMult;
    if (savAtmo.goldenHazeMix > 0.01) {
      fog.color.lerp(_savannaGoldenHazeColor, savAtmo.goldenHazeMix);
    }
    if (savAtmo.dryDustMix > 0.01) {
      fog.color.lerp(_savannaDryDustColor, savAtmo.dryDustMix);
    }
    if (savAtmo.orangeSunsetMix > 0.01) {
      fog.color.lerp(_savannaOrangeSunsetColor, savAtmo.orangeSunsetMix * 0.72);
      sun.color.lerp(_savannaOrangeSunsetColor, savAtmo.orangeSunsetMix * 0.65);
    }
  }
  let tpCloudFloor = 0;
  if (playerClimate === 'tropicalParadise' && !camUnderwater) {
    const tpAtmo = computeTropicalParadiseAtmosphereProfile(nf, stormAmt, wf.celestial.sunElevationDeg);
    sun.color.lerp(_tpWarmSunColor, (1 - nf) * 0.25);
    sun.intensity *= tpAtmo.sunIntensityMult;
    hemi.intensity *= tpAtmo.ambientIntensityMult;
    fog.near *= tpAtmo.fogDistMult;
    fog.far *= tpAtmo.fogDistMult;
    tpCloudFloor = tpAtmo.puffyCloudFloor;
    if (tpAtmo.humidHazeMix > 0.01) {
      fog.color.lerp(_tpHumidHazeColor, tpAtmo.humidHazeMix);
    }
    if (tpAtmo.pinkOrangeSunsetMix > 0.01) {
      fog.color.lerp(_tpPinkOrangeSunsetColor, tpAtmo.pinkOrangeSunsetMix * 0.72);
      sun.color.lerp(_tpPinkOrangeSunsetColor, tpAtmo.pinkOrangeSunsetMix * 0.68);
    }
    if (tpAtmo.warmNightMix > 0.01) {
      fog.color.lerp(_tpWarmNightFogColor, tpAtmo.warmNightMix * 0.55);
      hemi.color.lerp(_tpWarmNightSkyColor, tpAtmo.warmNightMix * 0.45);
    }
  }
  (scene.background as THREE.Color).copy(fog.color);

  if (camUnderwater) {
    const camDepth = Math.max(0, camWaterSurfaceY - _playerVec.y);
    const depthT = clamp(camDepth / Math.max(1, CONFIG.UNDERWATER_ABSORPTION_DEPTH_M), 0, 1);
    _uwFogColor
      .setHex(CONFIG.UNDERWATER_FOG_COLOR)
      .lerp(_uwDeepColor, depthT * 0.78)
      .lerp(_uwNightColor, wf.celestial.nightFactor * 0.75);
    fog.color.copy(_uwFogColor);
    fog.near = CONFIG.UNDERWATER_FOG_NEAR_M * (1 - depthT * 0.42);
    fog.far = Math.max(8, CONFIG.UNDERWATER_FOG_FAR_M * (1 - depthT * 0.40 - wf.celestial.nightFactor * 0.26));
    (scene.background as THREE.Color).copy(_uwFogColor);
    hemi.intensity *= 0.85 - depthT * 0.28;
    sun.intensity *= 0.78 - depthT * 0.35;

    sharedUniforms.uUnderwater.value = 1.0;
    sharedUniforms.uWaterSurfaceY.value = camWaterSurfaceY;
    sharedUniforms.uUnderwaterTime.value = elapsed;
    sharedUniforms.uUnderwaterNight.value = wf.celestial.nightFactor;
    post.setUnderwater(1.0, camDepth, wf.celestial.nightFactor, CONFIG);
    audio.setUnderwater(true, camDepth);

    if (!wasCamUnderwater && dtSim > 0) {
      underwaterFx.spawnBubbles(_playerVec.x, _playerVec.y - 0.15, _playerVec.z, 18, 0.55);
    }
    if (dtSim > 0) {
      underwaterFx.update(
        dtSim,
        elapsed,
        true,
        _playerVec,
        camWaterSurfaceY,
        player.moveSpeed ?? 0,
        wf.celestial.nightFactor,
      );
    }
  } else {
    if (wasCamUnderwater && dtSim > 0) {
      audio.playSurfaceGasp();
      resetUnderwaterVisuals();
    } else {
      sharedUniforms.uUnderwater.value = 0;
      post.setUnderwater(0, 0, 0, CONFIG);
      if (dtSim > 0) underwaterFx.update(dtSim, elapsed, false, _playerVec, 0, 0, 0);
    }
  }

  sharedUniforms.uFogColor.value.copy(fog.color);
  sharedUniforms.uFogStart.value = fog.near;
  sharedUniforms.uFogEnd.value = fog.far;

  const useMoonDir = nf > 0.72 && nightLight.moonLightIntensity > 0.004 && wf.celestial.moonDir.y > 0.02;
  if (useMoonDir) {
    _activeLightDir.set(wf.celestial.moonDir.x, wf.celestial.moonDir.y, wf.celestial.moonDir.z).normalize();
    sun.color.lerp(_moonLightColor, 0.85);
    sun.intensity = nightLight.moonLightIntensity * userOptions.picture.sun * (1 - canopyDim * 0.28);
  } else {
    _activeLightDir.set(
      wf.celestial.sunDir.x,
      Math.max(0.03, wf.celestial.sunDir.y),
      wf.celestial.sunDir.z,
    ).normalize();
    if (nf > 0.85) {
      sun.intensity = 0;
    }
  }
  const shadowTargetY =
    groundAtPlayer !== null && Math.abs(_playerVec.y - groundAtPlayer) < 25
      ? groundAtPlayer
      : _playerVec.y;
  sunShadows.update(
    _playerVec.x,
    shadowTargetY,
    _playerVec.z,
    _activeLightDir.x,
    _activeLightDir.y,
    _activeLightDir.z,
    sun.intensity,
    useMoonDir,
  );
  world.bakedTrees.setLightingState(_activeLightDir, nf);
  outerLandscape.setLightingState(_activeLightDir, nf);
  outerLandscape.update(dtSim, camera, _playerVec);
  worldBorder.update(_playerVec, elapsed);

  sharedUniforms.uCloudShadowOffset.value.copy(world.sky.getCloudShadowOffset());
  sharedUniforms.uCloudCoverage.value = Math.max(wf.weather.cloudCoverage, tpCloudFloor);
  sharedUniforms.uCloudShadowsOn.value =
    CONFIG.ENABLE_CLOUDS && CONFIG.ENABLE_CLOUD_SHADOWS && world.sky.getCloudQualityConfig().shadowEnabled
      ? 1.0
      : 0.0;
  world.vegetation.setCloudShadowState(
    sharedUniforms.uCloudShadowTex.value,
    sharedUniforms.uCloudShadowOffset.value,
    sharedUniforms.uCloudShadowScale.value,
    sharedUniforms.uCloudCoverage.value,
    sharedUniforms.uCloudShadowsOn.value,
  );

  // Blinding full-screen cloud whiteout disabled so visibility stays crisp when inside a cloud
  post.setCloudWhiteout(0, cloudLight.lit.r, cloudLight.lit.g, cloudLight.lit.b);

  // Rain streaks, fluttering snow, splashes, lightning bolts & horizon sheet glow
  weatherFx.update(
    dtSim,
    elapsed,
    _playerVec,
    wState,
    nf,
    camUnderwater,
    (wx, wz) => heightfieldWorld.getWaterAt(wx, wz)?.surfaceY ?? null,
  );

  if (dtSim > 0) {
    audio.update(
      dtSim,
      wState.windSpeed,
      wf.celestial.nightFactor,
      wf.waterDistM,
      wf.gladeAura,
      rainPrecip,
      snowPrecip,
      stormAmt,
    );
    if (wState.pendingThunder) {
      const ev = wState.pendingThunder;
      audio.playThunder(ev.intensity, ev.distance, ev.isDistant);
    }
    if (player.splashEvent && player.splashEvent > 0) {
      audio.playSplash(player.splashEvent);
      if (camUnderwater || player.swimming) {
        underwaterFx.spawnBubbles(
          _playerVec.x,
          _playerVec.y - 0.25,
          _playerVec.z,
          Math.round(10 + player.splashEvent * 18),
          0.65,
        );
      }
    }
    if (player.strokeEvent) {
      audio.playSwimStroke();
      if (camUnderwater) {
        underwaterFx.spawnBubbles(_playerVec.x, _playerVec.y - 0.25, _playerVec.z, 6, 0.35);
      }
    }
    if (player.stepEvent) {
      const surf: FootstepSurface = player.wading ? 'splash' : player.slopeDeg > 28 ? 'rock' : 'grass';
      audio.playFootstep(surf, controls.input.run);
    }
  }

  post.setTorchNightMix(torchNightMix);
  post.setTime(elapsed);
  const flashExpBoost = !camUnderwater ? flash * (wState.lightningIsDistant ? 0.14 : 0.34) : 0;
  post.setFrameExposure(pal.exposure * CONFIG.EXPOSURE_LIFT * (1 + flashExpBoost));
  renderer.setRenderTarget(lowRes.target);
  renderer.clear();
  renderer.render(scene, camera);
  torch.renderViewmodel(renderer);
  post.render(renderer, renderer.domElement.width, renderer.domElement.height);
}

function tick(): void {
  if (disposed) return;

  if (appScreen !== 'game') {
    prevMs = performance.now();
    rafId = window.setTimeout(tick, 120);
    return;
  }

  if (paused) {
    prevMs = performance.now();
    if (needsPausedRender) {
      needsPausedRender = false;
      renderWorldFrame(0);
    }
    rafId = window.setTimeout(tick, 80);
    return;
  }

  const now = performance.now();
  const rawFrameMs = Math.max(0.01, now - prevMs);
  const dt = Math.min(0.1, Math.max(0.001, rawFrameMs / 1000));
  prevMs = now;
  elapsed += dt;
  smoothedFps = smoothedFps * 0.9 + (1 / dt) * 0.1;

  const loadedForBounds = heightfieldWorld.loadedMap;
  const worldBounds = loadedForBounds ? { halfM: loadedForBounds.halfM, padM: BORDER_PAD_M } : undefined;
  stepPlayer(player, controls, sampler, CONFIG, dt, undefined, _forestEnv, _waterQuery, worldBounds);
  heightfieldWorld.update(player.x, player.z, dt);

  renderWorldFrame(dt);

  fpsAccum += dt;
  if (fpsAccum >= 0.25) {
    fpsAccum = 0;
    if (userOptions.graphics.showFps) {
      fpsReadout.textContent = `${Math.round(smoothedFps)} FPS`;
    }
    if (biomePanel.isOpen()) refreshBiomePanelDistances();
    if (weatherPanel.isOpen()) refreshWeatherPanelState();
  }

  if (isSoftwareGl) afterDraw(tick);
  else rafId = requestAnimationFrame(tick);
}

if (isSoftwareGl) afterDraw(tick);
else rafId = requestAnimationFrame(tick);

(window as unknown as Record<string, unknown>).__psxDebug = {
  stepSim: (seconds: number, substeps = 24) => {
    const dt = seconds / Math.max(1, substeps);
    for (let i = 0; i < substeps; i++) {
      elapsed += dt;
      world.weather.update(dt);
      weatherFx.update(
        dt,
        elapsed,
        camera.position,
        world.weather.getState(),
        0,
        camUnderwater,
      );
      if (i % 6 === 5) {
        const baseElevM = heightfieldWorld.loadedMap?.minElev ?? 0;
        world.updateFrame(dt * 6, elapsed, camera, _playerVec, origin, true, baseElevM);
      }
    }
    renderWorldFrame(dt);
    if (weatherPanel.isOpen()) refreshWeatherPanelState();
  },
  setLook: (yaw: number, pitch: number) => {
    controls.yaw = yaw;
    controls.pitch = clamp(pitch, -1.45, 1.45);
    renderWorldFrame(0.016);
  },
  getState: () => ({
    yaw: controls.yaw,
    pitch: controls.pitch,
    weather: { ...world.weather.getState() },
  }),
};

window.addEventListener('pagehide', flushPendingTorchSave);

window.addEventListener('beforeunload', () => {
  disposed = true;
  cancelAnimationFrame(rafId);
  clearTimeout(rafId);
  window.removeEventListener('pagehide', flushPendingTorchSave);
  window.removeEventListener('resize', handleResize);
  window.removeEventListener('pointerdown', unlockAudio);
  window.removeEventListener('keydown', unlockAudio);
  window.removeEventListener('keydown', handleHotbarKeyDown);
  window.removeEventListener('wheel', handleHotbarWheel);
  unloadActiveWorld();
  hotbar.dispose();
  torchHintEl.remove();
  placedTorches.dispose();
  torch.dispose();
  mainMenu.dispose();
  pauseMenu.dispose();
  optionsPanel.dispose();
  loadMapPanel.dispose();
  mapGenerator.dispose();
  biomePanel.dispose();
  weatherPanel.dispose();
  controls.dispose();
  world.dispose();
  heightfieldWorld.dispose();
  outerLandscape.dispose();
  worldBorder.dispose();
  underwaterFx.dispose();
  weatherFx.dispose();
  audio.dispose();
  tex.dispose();
  lowRes.dispose();
  post.dispose();
  renderer.dispose();
});
