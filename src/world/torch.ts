/**
 * First-person PSX Torch (unchanged warm amber-orange look & smooth movement):
 * - Low-poly multi-part wooden torch (tapered handle, iron collar, pitch head,
 *   animated 4-frame Bayer-dithered pixel flame cards, drifting embers).
 * - Rendered in a dedicated viewmodel scene/camera into the same low-res target
 *   after clearing depth so camera.near never clips it and trees never slice through it.
 * - World-space flickering THREE.PointLight with soft warm amber-orange falloff.
 * - World-space flickering THREE.PointLight with soft warm amber-orange falloff
 *   (no real-time shadow maps; switched strictly via intensity to prevent shader recompiles).
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import { hash2D } from '../core/noise';
import { bayerThreshold } from '../style/dither';
import { RUST_METAL_PALETTE, WOOD_PALETTE } from '../style/palettes';
import { finalizePixelTexture, makeCanvas, makeNearestTexture, resampleHorizontalStripNearest, STANDARD_TEX_H, STANDARD_TEX_W } from '../textures/texUtils';

/** Warm balanced amber-orange torch palette (preserves ground, grass, bark, and snow hues). */
export const TORCH_COLOR_BASE = 0xffce8e;
export const TORCH_COLOR_HOT = 0xffe6bc;
export const TORCH_COLOR_COOL = 0xffb76e;
export const TORCH_LIGHT_DISTANCE = 28;
export const TORCH_LIGHT_DECAY = 1.38;
export const TORCH_LIGHT_INTENSITY = 10.2;

const _localOffset = new THREE.Vector3();
const _worldFlame = new THREE.Vector3();
const _rightVec = new THREE.Vector3();
const _fwdVec = new THREE.Vector3();
const _upVec = new THREE.Vector3();

export function buildTorchWoodTexture(): THREE.CanvasTexture {
  const w = 16;
  const h = 32;
  const { canvas, ctx } = makeCanvas(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const grain = Math.sin((x + Math.sin(y * 0.25) * 1.1) * 1.35) * 0.5 + 0.5;
      const knot = hash2D(x, Math.floor(y * 0.5), 311) * 0.28;
      const burn = Math.max(0, (y - h * 0.72) / (h * 0.28));
      const v = clamp((0.36 + grain * 0.42 + knot) * (1 - burn * 0.72), 0, 1);
      const r = Math.round(42 + v * 74);
      const g = Math.round(28 + v * 52);
      const b = Math.round(18 + v * 32);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return finalizePixelTexture(canvas, ctx, WOOD_PALETTE, 0.35, 34, true);
}

export function buildTorchIronTexture(): THREE.CanvasTexture {
  const w = 16;
  const h = 8;
  const { canvas, ctx } = makeCanvas(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const rivet = (x % 4 === 1 || x % 4 === 2) && (y === 3 || y === 4);
      const rust = hash2D(x, y, 719);
      const v = rivet ? 0.85 : clamp(0.24 + rust * 0.30, 0, 1);
      const r = Math.round(30 + v * 66 + (rust > 0.72 ? 22 : 0));
      const g = Math.round(26 + v * 56);
      const b = Math.round(26 + v * 50);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return finalizePixelTexture(canvas, ctx, RUST_METAL_PALETTE, 0.32, 32, true);
}

export function buildTorchPitchTexture(): THREE.CanvasTexture {
  const w = 16;
  const h = 16;
  const { canvas, ctx } = makeCanvas(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = hash2D(x, y, 907);
      const ember = n > 0.86 && y > 4 ? 1 : 0;
      if (ember) {
        ctx.fillStyle = n > 0.94 ? '#ffd088' : '#d67428';
      } else {
        const v = Math.round(18 + n * 28);
        ctx.fillStyle = `rgb(${v + 8},${v},${Math.max(8, v - 4)})`;
      }
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return makeNearestTexture(canvas, true, true);
}

/** Procedural 4-frame 16×20 Bayer-dithered pixel flame strip (nearest-filtered cutout). */
export function buildFlameSpriteSheet(): THREE.CanvasTexture {
  const fw = 16;
  const fh = 20;
  const frames = 4;
  const { canvas, ctx } = makeCanvas(fw * frames, fh);
  const img = ctx.createImageData(fw * frames, fh);
  const data = img.data;

  for (let f = 0; f < frames; f++) {
    const phase = (f / frames) * Math.PI * 2;
    for (let y = 0; y < fh; y++) {
      const ny = 1 - y / (fh - 1);
      for (let x = 0; x < fw; x++) {
        const sway = Math.sin(phase + ny * 3.8) * (0.14 * ny + 0.04);
        const nx = ((x + 0.5) / fw - 0.5) * 2.0 - sway;
        const width = Math.max(0.01, (1 - Math.pow(ny, 0.78)) * 0.95 + Math.sin(phase * 2 + ny * 6) * 0.08 * ny);
        const rad = Math.abs(nx) / width;
        const baseFade = ny < 0.08 ? ny / 0.08 : 1.0;
        const tipFade = Math.max(0, 1 - Math.pow(Math.max(0, ny - 0.15) / 0.85, 1.8));
        const density = clamp((1 - rad * rad) * (0.45 + tipFade * 0.72) * baseFade, 0, 1);
        const b = bayerThreshold(x + f * 3, y);
        const px = f * fw + x;
        const idx = (y * fw * frames + px) * 4;
        if (density + b * 0.36 < 0.28) {
          data[idx + 3] = 0;
          continue;
        }
        const heat = clamp(density * 1.15 - ny * 0.52 + b * 0.16, 0, 1);
        let r = 216;
        let g = 104;
        let bl = 28;
        if (heat > 0.74) {
          r = 255; g = 248; bl = 214;
        } else if (heat > 0.52) {
          r = 255; g = 212; bl = 102;
        } else if (heat > 0.30) {
          r = 248; g = 152; bl = 52;
        } else {
          r = 208; g = 92; bl = 26;
        }
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = bl;
        data[idx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  const stdStrip = resampleHorizontalStripNearest(canvas, frames, STANDARD_TEX_W, STANDARD_TEX_H);
  const tex = makeNearestTexture(stdStrip, false, true, { keepSize: true });
  tex.repeat.set(1 / frames, 1);
  return tex;
}

/** Soft radial glow billboard texture for distant lit placed torches. */
export function buildTorchGlowTexture(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = (x + 0.5) / s * 2 - 1;
      const dy = (y + 0.5) / s * 2 - 1;
      const r = Math.hypot(dx, dy);
      const a = r < 1 ? Math.pow(1 - r, 2.2) : 0;
      const idx = (y * s + x) * 4;
      img.data[idx] = 255;
      img.data[idx + 1] = 198;
      img.data[idx + 2] = 108;
      img.data[idx + 3] = Math.round(clamp(a * 0.72, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

interface EmberSeed {
  mesh: THREE.Mesh;
  phase: number;
  speed: number;
  driftX: number;
  driftZ: number;
}

export interface TorchUpdateContext {
  equipped: boolean;
  elapsed: number;
  dt: number;
  camera: THREE.PerspectiveCamera;
  camPos: THREE.Vector3;
  moveSpeed: number;
  sprinting: boolean;
  crouching: boolean;
  yawVel: number;
  pitchVel: number;
  underwater: boolean;
  groundY?: number;
}

export class TorchSystem {
  /** World-space flickering PointLight (warm amber-orange, always in scene, intensity-switched). */
  readonly light: THREE.PointLight;
  /** Shared textures reused by PlacedTorchManager to avoid duplicate GPU memory. */
  readonly woodTex: THREE.CanvasTexture;
  readonly ironTex: THREE.CanvasTexture;
  readonly pitchTex: THREE.CanvasTexture;
  readonly flameTex: THREE.CanvasTexture;

  private readonly viewScene = new THREE.Scene();
  private readonly viewCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 10);
  private readonly torchPivot = new THREE.Group();
  private readonly torchBody = new THREE.Group();
  private readonly flameGroup = new THREE.Group();
  private readonly embers: EmberSeed[] = [];
  private readonly disposables: Array<{ dispose(): void }> = [];

  private equipMix = 0; // 0 = holstered, 1 = raised
  private swayX = 0;
  private swayY = 0;
  private bobPhase = 0;
  private lastFlameFrame = -1;
  private activeGlow = 0;
  private readonly baseColor = new THREE.Color(TORCH_COLOR_BASE);
  private readonly hotColor = new THREE.Color(TORCH_COLOR_HOT);
  private readonly coolColor = new THREE.Color(TORCH_COLOR_COOL);

  constructor(mainScene: THREE.Scene) {
    this.light = new THREE.PointLight(TORCH_COLOR_BASE, 0, TORCH_LIGHT_DISTANCE, TORCH_LIGHT_DECAY);
    this.light.name = 'torch-point-light';
    mainScene.add(this.light);

    const viewFill = new THREE.HemisphereLight(0xffd29a, 0x2a1c10, 0.65);
    const viewFlameLight = new THREE.PointLight(TORCH_COLOR_BASE, 2.0, 2.5, 2);
    viewFlameLight.position.set(0, 0.28, 0);
    this.torchBody.add(viewFlameLight);
    this.viewScene.add(viewFill);

    this.woodTex = buildTorchWoodTexture();
    this.ironTex = buildTorchIronTexture();
    this.pitchTex = buildTorchPitchTexture();
    this.flameTex = buildFlameSpriteSheet();

    const woodMat = new THREE.MeshLambertMaterial({ map: this.woodTex });
    const ironMat = new THREE.MeshLambertMaterial({ map: this.ironTex });
    const pitchMat = new THREE.MeshLambertMaterial({
      map: this.pitchTex,
      emissive: new THREE.Color(0x4a2008),
      emissiveIntensity: 0.65,
    });
    const flameMat = new THREE.MeshBasicMaterial({
      map: this.flameTex,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      depthWrite: true,
    });
    const emberMat = new THREE.MeshBasicMaterial({ color: 0xffd078 });

    const shaftGeo = new THREE.CylinderGeometry(0.022, 0.015, 0.34, 4);
    shaftGeo.rotateY(Math.PI * 0.25);
    const shaft = new THREE.Mesh(shaftGeo, woodMat);
    shaft.position.y = 0;

    const buttGeo = new THREE.BoxGeometry(0.036, 0.024, 0.036);
    const butt = new THREE.Mesh(buttGeo, ironMat);
    butt.position.y = -0.165;

    const collarGeo = new THREE.BoxGeometry(0.056, 0.032, 0.056);
    const collar = new THREE.Mesh(collarGeo, ironMat);
    collar.position.y = 0.132;

    const headGeo = new THREE.CylinderGeometry(0.036, 0.026, 0.095, 4);
    headGeo.rotateY(Math.PI * 0.25);
    const head = new THREE.Mesh(headGeo, pitchMat);
    head.position.y = 0.186;

    const flameGeo = new THREE.PlaneGeometry(0.145, 0.19);
    const flameA = new THREE.Mesh(flameGeo, flameMat);
    const flameB = new THREE.Mesh(flameGeo, flameMat);
    flameB.rotation.y = Math.PI * 0.5;
    this.flameGroup.add(flameA, flameB);
    this.flameGroup.position.set(0, 0.295, 0);

    const emberGeo = new THREE.BoxGeometry(0.011, 0.011, 0.011);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(emberGeo, emberMat);
      this.torchBody.add(m);
      this.embers.push({
        mesh: m,
        phase: (i / 6) * Math.PI * 2,
        speed: 0.75 + (i % 3) * 0.28,
        driftX: (hash2D(i, 1, 503) - 0.5) * 0.06,
        driftZ: (hash2D(i, 2, 503) - 0.5) * 0.06,
      });
    }

    this.torchBody.add(shaft, butt, collar, head, this.flameGroup);
    this.torchBody.rotation.set(-0.22, -0.18, 0.12);
    this.torchPivot.add(this.torchBody);
    this.viewScene.add(this.torchPivot);
    this.torchPivot.visible = false;

    this.disposables.push(
      woodMat, ironMat, pitchMat, flameMat, emberMat,
      shaftGeo, buttGeo, collarGeo, headGeo, flameGeo, emberGeo,
      this.woodTex, this.ironTex, this.pitchTex, this.flameTex,
    );
  }

  setAspect(aspect: number): void {
    this.viewCamera.aspect = Math.max(0.2, aspect);
    this.viewCamera.updateProjectionMatrix();
  }

  isLit(): boolean {
    return this.activeGlow > 0.02;
  }

  getGlow(): number {
    return this.activeGlow;
  }

  getWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.light.position);
  }

  update(ctx: TorchUpdateContext): void {
    const dt = Math.min(0.1, Math.max(0, ctx.dt));
    const targetEquip = ctx.equipped && !ctx.underwater ? 1 : 0;
    const dampK = 1 - Math.exp(-dt * 12);
    this.equipMix = dt > 0 ? this.equipMix + (targetEquip - this.equipMix) * dampK : targetEquip;

    const show = this.equipMix > 0.015;
    this.torchPivot.visible = show;

    if (!show) {
      this.activeGlow = 0;
      this.light.intensity = 0;
      return;
    }

    // Gentle organic multi-sine fire flicker without harsh strobing
    const t = ctx.elapsed;
    const flickA = Math.sin(t * 11.3) * 0.5 + 0.5;
    const flickB = Math.sin(t * 19.7 + 1.4) * 0.5 + 0.5;
    const flickC = Math.sin(t * 6.4 + 3.2) * 0.5 + 0.5;
    const flicker = 0.90 + flickA * 0.08 + flickB * 0.05 + (flickC - 0.5) * 0.04;

    this.activeGlow = this.equipMix * flicker;

    // Smooth look inertia + walking bob
    const walkFactor = clamp(ctx.moveSpeed / (ctx.sprinting ? 14 : 9), 0, 1.3);
    this.bobPhase += dt * (ctx.sprinting ? 11.5 : 8.2) * Math.max(0.22, walkFactor);
    const bobX = Math.sin(this.bobPhase * 0.5) * (0.014 * walkFactor + 0.0025);
    const bobY = Math.abs(Math.cos(this.bobPhase * 0.5)) * (0.018 * walkFactor + 0.003);

    const swayTargetX = clamp(-ctx.yawVel * 0.032, -0.045, 0.045);
    const swayTargetY = clamp(ctx.pitchVel * 0.025, -0.035, 0.035);
    const swayDamp = 1 - Math.exp(-dt * 10);
    this.swayX += (swayTargetX - this.swayX) * swayDamp;
    this.swayY += (swayTargetY - this.swayY) * swayDamp;

    // Lower smoothly when holstered/switching slots
    const dropY = (1 - this.equipMix) * -0.44;
    const crouchDrop = ctx.crouching ? -0.025 : 0;
    this.torchPivot.position.set(
      0.30 + bobX + this.swayX,
      -0.25 + bobY + this.swayY + dropY + crouchDrop,
      -0.48,
    );

    // Animate 4-frame pixel flame sprite & scale bounce
    const frame = Math.floor(t * 11) % 4;
    if (frame !== this.lastFlameFrame) {
      this.flameTex.offset.x = frame / 4;
      this.lastFlameFrame = frame;
    }
    const fScale = 0.88 + flickA * 0.16 + flickB * 0.09;
    this.flameGroup.scale.set(0.92 + flickB * 0.16, fScale, 0.92 + flickA * 0.14);
    this.flameGroup.rotation.z = Math.sin(t * 9.5) * 0.09;

    // Animate rising pixel embers
    for (let i = 0; i < this.embers.length; i++) {
      const e = this.embers[i];
      const life = ((t * e.speed + e.phase) % 1);
      e.mesh.position.set(
        e.driftX * (0.4 + life * 1.8) + Math.sin(t * 6 + e.phase) * 0.014,
        0.28 + life * 0.24,
        e.driftZ * (0.4 + life * 1.8),
      );
      const s = Math.max(0.01, (1 - life) * (0.75 + flickC * 0.4));
      e.mesh.scale.setScalar(s);
    }

    // Smoothly track the flame in world space every frame, kept comfortably above the ground
    ctx.camera.updateMatrixWorld();
    ctx.camera.matrixWorld.extractBasis(_rightVec, _upVec, _fwdVec);
    const lookDownLift = Math.max(0, _fwdVec.y) * 0.26;
    _localOffset.set(
      0.30 + bobX * 0.9 + this.swayX * 0.65,
      0.08 + bobY * 0.8 + this.swayY * 0.65 + crouchDrop + lookDownLift,
      -0.44,
    );
    _worldFlame
      .copy(ctx.camPos)
      .addScaledVector(_rightVec, _localOffset.x)
      .addScaledVector(_upVec, _localOffset.y)
      .addScaledVector(_fwdVec, _localOffset.z);

    if (ctx.groundY !== undefined && Number.isFinite(ctx.groundY)) {
      _worldFlame.y = Math.max(_worldFlame.y, ctx.groundY + 1.25);
    }
    this.light.position.copy(_worldFlame);

    // Warm amber-orange flickering firelight preserving natural terrain/grass/bark/snow hues
    this.light.intensity = TORCH_LIGHT_INTENSITY * this.activeGlow;
    this.light.color.copy(this.baseColor).lerp(
      flickA > 0.5 ? this.hotColor : this.coolColor,
      Math.abs(flickA - 0.5) * 0.55,
    );
  }

  renderViewmodel(renderer: THREE.WebGLRenderer): void {
    if (!this.torchPivot.visible) return;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.viewScene, this.viewCamera);
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.light.parent?.remove(this.light);
    for (const d of this.disposables) d.dispose();
  }
}
