/**
 * Cheap PS1/PS2-era blob shadow decals:
 * 1. Daytime dithered ellipses under trees, buildings, and the player when SHADOW_MODE === 'BLOB'.
 * 2. Smooth radial night torch blob shadows under nearby rocks, bushes, and fallen logs
 *    (strictly active at night when the torch is lit; never places a disc under the player).
 * Each uses a single InstancedMesh draw call regardless of active shadow count.
 */

import * as THREE from 'three';

export interface BlobCaster {
  x: number;
  y: number;
  z: number;
  radius: number;
  nx?: number;
  ny?: number;
  nz?: number;
}

const BLOB_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 wp = instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const BLOB_FRAG = /* glsl */ `
precision highp float;
uniform float uStrength;
varying vec2 vUv;

float bayer4(vec2 p) {
  vec2 m = mod(floor(p), 4.0);
  int idx = int(m.y) * 4 + int(m.x);
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}

void main() {
  vec2 d = (vUv - 0.5) * 2.0;
  float r = length(d);
  float mask = smoothstep(1.0, 0.25, r) * uStrength;
  if (mask <= bayer4(gl_FragCoord.xy) * 0.65 + 0.08) discard;
  gl_FragColor = vec4(0.006, 0.008, 0.012, 0.48);
}
`;

const TORCH_BLOB_VERT = /* glsl */ `
attribute float aAlpha;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vUv = uv;
  vAlpha = aAlpha;
  vec4 wp = instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const TORCH_BLOB_FRAG = /* glsl */ `
precision highp float;
uniform float uStrength;
varying vec2 vUv;
varying float vAlpha;

void main() {
  vec2 d = (vUv - 0.5) * 2.0;
  float r = length(d);
  if (r >= 1.0) discard;
  float soft = smoothstep(1.0, 0.14, r);
  float alpha = soft * soft * vAlpha * uStrength;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;

const _dummy = new THREE.Object3D();
const _up = new THREE.Vector3(0, 1, 0);
const _n = new THREE.Vector3();
const _qSlope = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();

const MAX_TORCH_PROP_BLOBS = 64;

export class BlobShadowSystem {
  private readonly mesh: THREE.InstancedMesh;
  private readonly mat: THREE.ShaderMaterial;
  private readonly maxCount: number;

  private readonly torchMesh: THREE.InstancedMesh;
  private readonly torchMat: THREE.ShaderMaterial;
  private readonly torchAlphaArr: Float32Array;
  private readonly torchAlphaAttr: THREE.InstancedBufferAttribute;

  constructor(scene: THREE.Scene, maxCount: number) {
    this.maxCount = Math.max(8, maxCount);
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.rotateX(-Math.PI / 2);

    this.mat = new THREE.ShaderMaterial({
      uniforms: { uStrength: { value: 0.65 } },
      vertexShader: BLOB_VERT,
      fragmentShader: BLOB_FRAG,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });

    this.mesh = new THREE.InstancedMesh(geo, this.mat, this.maxCount);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);

    const torchGeo = new THREE.PlaneGeometry(2, 2);
    torchGeo.rotateX(-Math.PI / 2);
    this.torchAlphaArr = new Float32Array(MAX_TORCH_PROP_BLOBS);
    this.torchAlphaAttr = new THREE.InstancedBufferAttribute(this.torchAlphaArr, 1);
    this.torchAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    torchGeo.setAttribute('aAlpha', this.torchAlphaAttr);

    this.torchMat = new THREE.ShaderMaterial({
      uniforms: { uStrength: { value: 0.42 } },
      vertexShader: TORCH_BLOB_VERT,
      fragmentShader: TORCH_BLOB_FRAG,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });

    this.torchMesh = new THREE.InstancedMesh(torchGeo, this.torchMat, MAX_TORCH_PROP_BLOBS);
    this.torchMesh.name = 'torch-prop-blob-shadows';
    this.torchMesh.frustumCulled = false;
    this.torchMesh.count = 0;
    this.torchMesh.visible = false;
    this.torchMesh.renderOrder = 2;
    scene.add(this.torchMesh);
  }

  update(
    active: boolean,
    playerGroundPos: { x: number; y: number; z: number } | null,
    casters: ReadonlyArray<BlobCaster>,
    sunDir: THREE.Vector3,
    nightFactor: number,
  ): number {
    const strength = Math.max(0, 0.85 * (1 - nightFactor * 0.85));
    this.mesh.visible = active && strength > 0.04;
    if (!this.mesh.visible) {
      this.mesh.count = 0;
      return 0;
    }

    this.mat.uniforms.uStrength.value = strength;

    const elev = Math.max(0.22, sunDir.y);
    const stretch = Math.min(2.6, 1 / elev);
    const sunYaw = Math.atan2(-sunDir.x, -sunDir.z);
    const dirLen = Math.max(0.001, Math.hypot(sunDir.x, sunDir.z));
    const oxUnit = -sunDir.x / dirLen;
    const ozUnit = -sunDir.z / dirLen;

    let count = 0;
    const place = (c: BlobCaster) => {
      if (count >= this.maxCount) return;
      const shift = Math.min(c.radius * 1.15, (stretch - 1) * c.radius * 0.45);
      _dummy.position.set(c.x + oxUnit * shift, c.y + 0.08, c.z + ozUnit * shift);
      _qYaw.setFromAxisAngle(_up, sunYaw);
      if (c.nx !== undefined && c.ny !== undefined && c.nz !== undefined) {
        _n.set(c.nx, c.ny, c.nz).normalize();
        _qSlope.setFromUnitVectors(_up, _n);
        _dummy.quaternion.copy(_qSlope).multiply(_qYaw);
      } else {
        _dummy.quaternion.copy(_qYaw);
      }
      _dummy.scale.set(c.radius, 1, c.radius * Math.max(1.0, stretch * 0.65));
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(count, _dummy.matrix);
      count += 1;
    };

    if (playerGroundPos) {
      place({ x: playerGroundPos.x, y: playerGroundPos.y, z: playerGroundPos.z, radius: 0.78 });
    }
    for (let i = 0; i < casters.length && count < this.maxCount; i++) {
      place(casters[i]);
    }

    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    return count;
  }

  /**
   * Soft radial contact shadows under nearby rocks, bushes, and fallen logs lit by the torch at night.
   * Never alters daytime lighting and never places a shadow beneath the player.
   */
  updateTorchProps(
    active: boolean,
    torchX: number,
    torchZ: number,
    radiusM: number,
    strength: number,
    casters: ReadonlyArray<BlobCaster>,
  ): number {
    const effStrength = Math.max(0, Math.min(0.45, strength));
    this.torchMesh.visible = active && effStrength > 0.01 && casters.length > 0;
    if (!this.torchMesh.visible) {
      this.torchMesh.count = 0;
      return 0;
    }

    this.torchMat.uniforms.uStrength.value = effStrength;
    const invRad = 1 / Math.max(4, radiusM);

    let count = 0;
    for (let i = 0; i < casters.length && count < MAX_TORCH_PROP_BLOBS; i++) {
      const c = casters[i];
      const dx = c.x - torchX;
      const dz = c.z - torchZ;
      const dist = Math.hypot(dx, dz);
      const t = dist * invRad;
      if (t >= 1.0) continue;

      // Softly fade out towards the outer edge of the torchlight
      const edgeFade = 1 - t * t;
      const alpha = edgeFade * edgeFade;
      if (alpha < 0.03) continue;

      const len = Math.max(0.001, dist);
      const ux = dx / len;
      const uz = dz / len;
      // Subtle grounded push away from the flame without ever creating detached shadow islands
      const shift = Math.min(c.radius * 0.42, dist * 0.12);
      const stretch = 1.0 + Math.min(0.38, dist * 0.025);
      const awayYaw = Math.atan2(ux, uz);

      _dummy.position.set(c.x + ux * shift, c.y + 0.055, c.z + uz * shift);
      _qYaw.setFromAxisAngle(_up, awayYaw);
      if (c.nx !== undefined && c.ny !== undefined && c.nz !== undefined) {
        _n.set(c.nx, c.ny, c.nz).normalize();
        _qSlope.setFromUnitVectors(_up, _n);
        _dummy.quaternion.copy(_qSlope).multiply(_qYaw);
      } else {
        _dummy.quaternion.copy(_qYaw);
      }
      _dummy.scale.set(c.radius * 1.04, 1, c.radius * stretch);
      _dummy.updateMatrix();
      this.torchMesh.setMatrixAt(count, _dummy.matrix);
      this.torchAlphaArr[count] = alpha;
      count += 1;
    }

    this.torchMesh.count = count;
    if (count > 0) {
      this.torchMesh.instanceMatrix.needsUpdate = true;
      this.torchAlphaAttr.needsUpdate = true;
    } else {
      this.torchMesh.visible = false;
    }
    return count;
  }

  getRootObject(): THREE.Object3D {
    return this.mesh;
  }

  getTorchRootObject(): THREE.Object3D {
    return this.torchMesh;
  }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.torchMesh.parent?.remove(this.torchMesh);
    this.torchMesh.geometry.dispose();
    this.torchMat.dispose();
  }
}
