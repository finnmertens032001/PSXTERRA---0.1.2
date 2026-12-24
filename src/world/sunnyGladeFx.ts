/**
 * Sunny Glade Golden Hour atmospheric FX (strictly dormant outside Golden Hour):
 * - Luminous golden pollen motes & nostalgic butterflies drifting over the glade
 * (Diagonal crepuscular sunbeams removed.)
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import { hash1D } from '../core/noise';
import type { HeightSampler } from '../terrain/heightSampler';
import { computeGladeNormDist, type SunnyGladeSite } from './sunnyGlade';

const MOTE_VERT = /* glsl */ `
attribute float aSeed;
attribute float aSize;
uniform float uTime;
uniform float uIntensity;
varying float vAlpha;
varying vec3 vColor;

void main() {
  vColor = color;
  float pulse = 0.55 + 0.45 * sin(uTime * (1.2 + aSeed * 1.8) + aSeed * 41.0);
  vAlpha = pulse * uIntensity * 0.82;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * (34.0 / max(7.0, -mv.z)), 1.5, 4.2);
}
`;

const MOTE_FRAG = /* glsl */ `
precision highp float;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c) * 2.0;
  float soft = smoothstep(1.0, 0.15, r);
  if (vAlpha * soft < 0.06) discard;
  gl_FragColor = vec4(vColor, vAlpha * soft);
}
`;

interface MoteEntry {
  angle: number;
  radFrac: number;
  heightOffset: number;
  phase: number;
  speed: number;
  isButterfly: boolean;
}

export class SunnyGladeFx {
  private readonly root = new THREE.Group();
  private readonly motePoints: THREE.Points;
  private readonly moteMat: THREE.ShaderMaterial;
  private readonly motePosAttr: THREE.BufferAttribute;
  private readonly motes: MoteEntry[] = [];
  private readonly sampler: HeightSampler;
  private activeSiteId = -1;

  constructor(scene: THREE.Scene, sampler: HeightSampler) {
    this.sampler = sampler;
    this.root.name = 'sunny-glade-fx';
    this.root.visible = false;

    // Luminous golden dust motes & pastel butterflies drifting over the meadow
    const moteCount = 120;
    const pos = new Float32Array(moteCount * 3);
    const col = new Float32Array(moteCount * 3);
    const seeds = new Float32Array(moteCount);
    const sizes = new Float32Array(moteCount);

    for (let i = 0; i < moteCount; i++) {
      const isButterfly = i % 9 === 0;
      this.motes.push({
        angle: hash1D(i, 9811) * Math.PI * 2,
        radFrac: Math.sqrt(hash1D(i, 9817)) * 0.92,
        heightOffset: isButterfly ? 0.8 + hash1D(i, 9829) * 2.8 : 0.6 + hash1D(i, 9833) * 11.5,
        phase: hash1D(i, 9839) * Math.PI * 2,
        speed: isButterfly ? 0.25 + hash1D(i, 9851) * 0.28 : 0.04 + hash1D(i, 9857) * 0.09,
        isButterfly,
      });
      seeds[i] = hash1D(i, 9871);
      sizes[i] = isButterfly ? 2.8 : 1.7 + hash1D(i, 9883) * 1.4;
      if (isButterfly) {
        const tint = i % 2 === 0;
        col[i * 3] = tint ? 1.0 : 0.98;
        col[i * 3 + 1] = tint ? 0.92 : 0.86;
        col[i * 3 + 2] = tint ? 0.56 : 0.78;
      } else {
        // Warm luminous honey-gold floating pollen motes
        col[i * 3] = 1.0;
        col[i * 3 + 1] = 0.88;
        col[i * 3 + 2] = 0.50;
      }
    }

    const moteGeo = new THREE.BufferGeometry();
    this.motePosAttr = new THREE.BufferAttribute(pos, 3);
    moteGeo.setAttribute('position', this.motePosAttr);
    moteGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    moteGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    this.moteMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
      vertexShader: MOTE_VERT,
      fragmentShader: MOTE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
    });
    this.motePoints = new THREE.Points(moteGeo, this.moteMat);
    this.motePoints.frustumCulled = false;
    this.root.add(this.motePoints);

    scene.add(this.root);
  }

  update(
    elapsed: number,
    goldenFactor: number,
    cameraPos: THREE.Vector3,
    _sunDir: THREE.Vector3,
    sites: ReadonlyArray<SunnyGladeSite>,
    isTerrain: boolean,
  ): void {
    if (!isTerrain || goldenFactor <= 0.01 || sites.length === 0) {
      this.root.visible = false;
      return;
    }

    // Focus motes on the closest Sunny Glade within ~380 m
    let best: SunnyGladeSite | null = null;
    let bestDist = 380;
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      const d = Math.hypot(s.cx - cameraPos.x, s.cz - cameraPos.z) - s.radiusM * s.aspect;
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }

    if (!best) {
      this.root.visible = false;
      return;
    }

    const nd = computeGladeNormDist(cameraPos.x, cameraPos.z, best);
    const proximity = 1.0 - clamp((nd - 1.2) / 2.2, 0, 1);
    const intensity = clamp(goldenFactor * proximity, 0, 1);
    if (intensity <= 0.01) {
      this.root.visible = false;
      return;
    }

    this.root.visible = true;

    const spanX = best.radiusM * best.aspect;
    const spanZ = best.radiusM;
    const ca = Math.cos(best.angle);
    const sa = Math.sin(best.angle);
    const centerY = this.sampler.heightAt(best.cx, best.cz) ?? 0;

    // Drifting golden dust motes & butterflies
    this.activeSiteId = best.id;
    const arr = this.motePosAttr.array as Float32Array;
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      const a = m.angle + elapsed * m.speed * (m.isButterfly ? 1.1 : 0.35);
      const radW = m.radFrac * (0.9 + 0.1 * Math.sin(elapsed * 0.4 + m.phase));
      const lx = Math.cos(a) * spanX * radW;
      const lz = Math.sin(a) * spanZ * radW;
      const wx = best.cx + lx * ca - lz * sa;
      const wz = best.cz + lx * sa + lz * ca;
      const gy = this.sampler.heightAt(wx, wz) ?? centerY;
      const bob = m.isButterfly
        ? Math.sin(elapsed * 3.8 + m.phase) * 0.55 + Math.cos(elapsed * 1.7 + m.phase) * 0.35
        : Math.sin(elapsed * 0.8 + m.phase) * 0.7;
      arr[i * 3] = wx;
      arr[i * 3 + 1] = gy + m.heightOffset + bob;
      arr[i * 3 + 2] = wz;
    }
    this.motePosAttr.needsUpdate = true;
    this.moteMat.uniforms.uTime.value = elapsed;
    this.moteMat.uniforms.uIntensity.value = intensity;
  }

  getActiveSiteId(): number {
    return this.activeSiteId;
  }

  getRootObject(): THREE.Object3D {
    return this.root;
  }

  dispose(): void {
    this.root.parent?.remove(this.root);
    this.motePoints.geometry.dispose();
    this.moteMat.dispose();
  }
}
