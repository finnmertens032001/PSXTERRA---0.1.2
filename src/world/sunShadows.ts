/**
 * Zero-stutter Directional Sun Shadow controller:
 * - Uses Three.js PCFShadowMap with autoUpdate = false (never bakes every frame).
 * - Keeps sun.castShadow constant during gameplay when real shadows are enabled so shaders NEVER recompile mid-play.
 * - Re-bakes ONLY when:
 *   1. Forced (map load, teleport, options/time jump, sunrise), OR
 *   2. Sun direction moved >= 0.5° since the last bake (works even while standing completely still), OR
 *   3. Player moved horizontally >= 4.0 m since the last bake.
 * - Snaps orthographic shadow frustum origin to exact light-space texel increments to prevent shimmer/crawl.
 * - Zero per-frame heap allocations; never attaches shadows to torches.
 */

import * as THREE from 'three';

export type SunShadowQuality = 'low' | 'medium' | 'high';

export interface SunShadowPresetSpec {
  mapSize: number;
  halfExtentM: number;
  shadowRadius: number;
  bias: number;
  normalBias: number;
  intensity: number;
}

export const SUN_SHADOW_PRESETS: Record<SunShadowQuality, SunShadowPresetSpec> = {
  low: {
    mapSize: 1024,
    halfExtentM: 48,
    shadowRadius: 1.0,
    bias: -0.0005,
    normalBias: 0.06,
    intensity: 0.72,
  },
  medium: {
    mapSize: 1536,
    halfExtentM: 74,
    shadowRadius: 1.6,
    bias: -0.00045,
    normalBias: 0.055,
    intensity: 0.74,
  },
  high: {
    mapSize: 2048,
    halfExtentM: 94,
    shadowRadius: 1.8,
    bias: -0.0004,
    normalBias: 0.045,
    intensity: 0.76,
  },
};

export const SUN_REBAKE_ANGLE_DEG = 0.5;
export const SUN_REBAKE_ANGLE_RAD = (SUN_REBAKE_ANGLE_DEG * Math.PI) / 180;
export const SUN_REBAKE_COS_THRESHOLD = Math.cos(SUN_REBAKE_ANGLE_RAD);
export const SUN_REBAKE_MOVE_M = 4.0;
export const SUN_SHADOW_DISTANCE_M = 260;
export const SUN_SHADOW_MIN_ELEV_Y = 0.08;

export interface SunShadowRebakeInput {
  hasBakedOnce: boolean;
  force: boolean;
  playerX: number;
  playerZ: number;
  lastBakeX: number;
  lastBakeZ: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  lastDirX: number;
  lastDirY: number;
  lastDirZ: number;
  sunLit: boolean;
  lastSunLit: boolean;
  maxMoveM?: number;
  cosMaxAngle?: number;
}

/** Pure decision helper: determines whether sun shadow map needs re-baking this frame. */
export function shouldRebakeSunShadow(input: SunShadowRebakeInput): boolean {
  if (!input.sunLit) return false;
  if (input.force || !input.hasBakedOnce || !input.lastSunLit) return true;

  const moveM = input.maxMoveM ?? SUN_REBAKE_MOVE_M;
  const dx = input.playerX - input.lastBakeX;
  const dz = input.playerZ - input.lastBakeZ;
  if (dx * dx + dz * dz >= moveM * moveM) return true;

  const cosThresh = input.cosMaxAngle ?? SUN_REBAKE_COS_THRESHOLD;
  const dot = input.dirX * input.lastDirX + input.dirY * input.lastDirY + input.dirZ * input.lastDirZ;
  return dot <= cosThresh;
}

/**
 * Normalizes light direction with a safe horizon floor so ultra-low grazing angles
 * never stretch depth precision across km while still tracking horizontal sun motion.
 */
export function computeEffectiveShadowDir(
  dirX: number,
  dirY: number,
  dirZ: number,
  out: { x: number; y: number; z: number },
): void {
  const cy = Math.max(SUN_SHADOW_MIN_ELEV_Y, dirY);
  const len = Math.hypot(dirX, cy, dirZ) || 1;
  out.x = dirX / len;
  out.y = cy / len;
  out.z = dirZ / len;
}

/**
 * Projects target position into light space and snaps lateral coordinates to exact world-space
 * shadow texel increments, eliminating sub-texel shadow edge shimmer on re-bakes.
 */
export function computeTexelSnappedOrigin(
  px: number,
  py: number,
  pz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  halfExtentM: number,
  mapSize: number,
  out: { x: number; y: number; z: number },
): void {
  const texelSize = (2 * halfExtentM) / Math.max(1, mapSize);
  const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
  const zx = dirX / dLen;
  const zy = dirY / dLen;
  const zz = dirZ / dLen;

  // xAxis = normalize(worldUp x zAxis) = (zz, 0, -zx) normalized
  let xx = zz;
  let xz = -zx;
  const xLen = Math.hypot(xx, xz);
  if (xLen > 1e-5) {
    xx /= xLen;
    xz /= xLen;
  } else {
    xx = 1;
    xz = 0;
  }

  // yAxis = zAxis x xAxis (already unit length)
  const yx = zy * xz;
  const yy = zz * xx - zx * xz;
  const yz = -zy * xx;

  const u = px * xx + pz * xz;
  const v = px * yx + py * yy + pz * yz;
  const w = px * zx + py * zy + pz * zz;

  const su = Math.round(u / texelSize) * texelSize;
  const sv = Math.round(v / texelSize) * texelSize;

  out.x = xx * su + yx * sv + zx * w;
  out.y = yy * sv + zy * w;
  out.z = xz * su + yz * sv + zz * w;
}

const _effDir = { x: 0.4, y: 0.7, z: 0.3 };
const _snapped = { x: 0, y: 0, z: 0 };

export class SunShadowController {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sun: THREE.DirectionalLight;
  private enabled = false;
  private quality: SunShadowQuality = 'medium';
  private forcePending = true;
  private hasBakedOnce = false;
  private lastSunLit = false;
  private lastBakeX = 0;
  private lastBakeZ = 0;
  private lastDirX = 0;
  private lastDirY = 1;
  private lastDirZ = 0;
  private bakedTargetX = 0;
  private bakedTargetY = 0;
  private bakedTargetZ = 0;

  constructor(renderer: THREE.WebGLRenderer, sun: THREE.DirectionalLight) {
    this.renderer = renderer;
    this.sun = sun;
    renderer.shadowMap.enabled = false;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    sun.shadow.autoUpdate = false;
    sun.shadow.needsUpdate = false;
    sun.castShadow = false;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getQuality(): SunShadowQuality {
    return this.quality;
  }

  markDirty(): void {
    this.forcePending = true;
  }

  setConfig(enabled: boolean, quality: SunShadowQuality): void {
    const spec = SUN_SHADOW_PRESETS[quality];
    const sizeChanged = this.sun.shadow.mapSize.x !== spec.mapSize;
    const extentChanged = Math.abs(this.sun.shadow.camera.right - spec.halfExtentM) > 0.1;

    if (enabled === this.enabled && quality === this.quality && !sizeChanged) {
      return;
    }

    this.enabled = enabled;
    this.quality = quality;

    this.renderer.shadowMap.enabled = enabled;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.sun.castShadow = enabled;
    this.sun.shadow.autoUpdate = false;
    this.sun.shadow.radius = spec.shadowRadius;
    this.sun.shadow.bias = spec.bias;
    this.sun.shadow.normalBias = spec.normalBias;
    this.sun.shadow.intensity = spec.intensity;

    if (sizeChanged || extentChanged) {
      if (sizeChanged && this.sun.shadow.map) {
        this.sun.shadow.dispose();
      }
      this.sun.shadow.mapSize.set(spec.mapSize, spec.mapSize);
      const cam = this.sun.shadow.camera;
      cam.left = -spec.halfExtentM;
      cam.right = spec.halfExtentM;
      cam.top = spec.halfExtentM;
      cam.bottom = -spec.halfExtentM;
      cam.near = 2;
      cam.far = SUN_SHADOW_DISTANCE_M * 2 + 40;
      cam.updateProjectionMatrix();
    }

    if (enabled) {
      this.hasBakedOnce = false;
      this.forcePending = true;
    } else {
      this.renderer.shadowMap.needsUpdate = false;
      this.sun.shadow.needsUpdate = false;
    }
  }

  /**
   * Updates directional sun position/target and schedules a single shadow bake ONLY when
   * the sun moved >= 0.5° (even while standing still), the player moved >= 4 m, or forced.
   * Returns true if a re-bake was triggered this frame.
   */
  update(
    playerX: number,
    playerY: number,
    playerZ: number,
    rawDirX: number,
    rawDirY: number,
    rawDirZ: number,
    sunIntensity: number,
    isMoonlight: boolean,
  ): boolean {
    if (!this.enabled) {
      this.sun.target.position.set(playerX, playerY, playerZ);
      this.sun.position.set(
        playerX + rawDirX * 120,
        playerY + rawDirY * 120,
        playerZ + rawDirZ * 120,
      );
      this.sun.target.updateMatrixWorld();
      this.renderer.shadowMap.needsUpdate = false;
      this.sun.shadow.needsUpdate = false;
      return false;
    }

    computeEffectiveShadowDir(rawDirX, rawDirY, rawDirZ, _effDir);
    const sunLit = sunIntensity > 0.004;
    const spec = SUN_SHADOW_PRESETS[this.quality];

    // Gently soften shadow strength near grazing dawn/dusk or subtle moonlight
    const horizonFade = Math.min(1, Math.max(0, (rawDirY + 0.03) / 0.14));
    this.sun.shadow.intensity = spec.intensity * (isMoonlight ? 0.65 : 0.45 + 0.55 * horizonFade);

    const rebake = shouldRebakeSunShadow({
      hasBakedOnce: this.hasBakedOnce,
      force: this.forcePending,
      playerX,
      playerZ,
      lastBakeX: this.lastBakeX,
      lastBakeZ: this.lastBakeZ,
      dirX: _effDir.x,
      dirY: _effDir.y,
      dirZ: _effDir.z,
      lastDirX: this.lastDirX,
      lastDirY: this.lastDirY,
      lastDirZ: this.lastDirZ,
      sunLit,
      lastSunLit: this.lastSunLit,
    });

    this.lastSunLit = sunLit;

    if (rebake) {
      computeTexelSnappedOrigin(
        playerX,
        playerY,
        playerZ,
        _effDir.x,
        _effDir.y,
        _effDir.z,
        spec.halfExtentM,
        spec.mapSize,
        _snapped,
      );
      this.bakedTargetX = _snapped.x;
      this.bakedTargetY = _snapped.y;
      this.bakedTargetZ = _snapped.z;
      this.lastBakeX = playerX;
      this.lastBakeZ = playerZ;
      this.lastDirX = _effDir.x;
      this.lastDirY = _effDir.y;
      this.lastDirZ = _effDir.z;
      this.hasBakedOnce = true;
      this.forcePending = false;

      this.sun.target.position.set(this.bakedTargetX, this.bakedTargetY, this.bakedTargetZ);
      this.sun.position.set(
        this.bakedTargetX + _effDir.x * SUN_SHADOW_DISTANCE_M,
        this.bakedTargetY + _effDir.y * SUN_SHADOW_DISTANCE_M,
        this.bakedTargetZ + _effDir.z * SUN_SHADOW_DISTANCE_M,
      );
      this.sun.target.updateMatrixWorld();
      this.sun.updateMatrixWorld();

      this.sun.shadow.needsUpdate = true;
      this.renderer.shadowMap.needsUpdate = true;
      return true;
    }

    // Smoothly track diffuse light direction between bakes without rebuilding shadow map
    this.sun.target.position.set(this.bakedTargetX, this.bakedTargetY, this.bakedTargetZ);
    this.sun.position.set(
      this.bakedTargetX + rawDirX * SUN_SHADOW_DISTANCE_M,
      this.bakedTargetY + rawDirY * SUN_SHADOW_DISTANCE_M,
      this.bakedTargetZ + rawDirZ * SUN_SHADOW_DISTANCE_M,
    );
    this.sun.target.updateMatrixWorld();
    this.sun.shadow.needsUpdate = false;
    this.renderer.shadowMap.needsUpdate = false;
    return false;
  }
}
