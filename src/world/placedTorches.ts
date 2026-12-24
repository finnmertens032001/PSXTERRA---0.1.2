/**
 * Placed Torches Manager:
 * - Fixed pool of 1 / 2 / 4 THREE.PointLights allocated on map load (never changed mid-play -> ZERO shader recompiles).
 * - Smooth fade-in/out when torches enter or leave the light pool.
 * - Farther lit torches beyond the pool still show flickering pixel flame cards & warm glow.
 * - Zero dynamic shadows anywhere; zero material cloning or per-frame allocations.
 * - Pooled reusable torch mesh entries & PS1 pixel spark bursts on place, break, relight, and tree refund.
 * - Translucent placement preview aligned to surface normal (upright flat, <=30 deg slope lean, outward wall tilt)
 *   with R-key 45 deg rotation steps.
 */

import * as THREE from 'three';
import type { SavedPlacedTorch } from '../terrain/mapTypes';
import {
  buildTorchGlowTexture,
  TORCH_COLOR_BASE,
  TORCH_COLOR_COOL,
  TORCH_COLOR_HOT,
  TORCH_LIGHT_DECAY,
  TORCH_LIGHT_DISTANCE,
  TORCH_LIGHT_INTENSITY,
  type TorchSystem,
} from './torch';
import {
  castTorchPlacementRay,
  computeTorchPose,
  raycastPlacedTorch,
  stepTorchRotation,
  TORCH_GROUND_HANDLE_HEIGHT_M,
  TORCH_REACH_M,
  updateLightPoolSlots,
  type LightPoolCandidate,
  type LightPoolSlotState,
  type RaycastWorldQuery,
  type TorchHitResult,
} from './torchPlacement';

const MAX_SPARK_PARTICLES = 48;
const GLOW_LEVELS = [0.38, 0.44, 0.50, 0.56] as const;

const _basisMat = new THREE.Matrix4();
const _rightV = new THREE.Vector3();
const _upV = new THREE.Vector3();
const _fwdV = new THREE.Vector3();
const _tmpV = new THREE.Vector3();
const _previewFlamePos = new THREE.Vector3();
const _tmpColor = new THREE.Color();

interface PlacedTorchEntry {
  record: SavedPlacedTorch;
  root: THREE.Group;
  body: THREE.Group;
  headMesh: THREE.Mesh;
  flameGroup: THREE.Group;
  glowSprite: THREE.Sprite;
  flamePos: THREE.Vector3;
  flickerSeed: number;
  baseBiasM: number;
  glowStep: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  active: boolean;
}

export interface AimEvaluation {
  aimedTorchId: string | null;
  aimedTorchLit: boolean;
  placementHit: TorchHitResult | null;
}

export class PlacedTorchManager {
  private readonly scene: THREE.Scene;
  private readonly torches = new Map<string, PlacedTorchEntry>();
  private readonly freeEntries: PlacedTorchEntry[] = [];
  private readonly group = new THREE.Group();
  private readonly sparkGroup = new THREE.Group();
  private readonly lightPool: THREE.PointLight[] = [];
  private readonly slotStates: LightPoolSlotState[] = [];
  private maxPlacedLights: 1 | 2 | 4 = 2;

  // Shared geometries & materials (zero duplication across placed torches)
  private readonly shaftGeo: THREE.BufferGeometry;
  private readonly buttGeo: THREE.BufferGeometry;
  private readonly collarGeo: THREE.BufferGeometry;
  private readonly headGeo: THREE.BufferGeometry;
  private readonly flameGeo: THREE.BufferGeometry;
  private readonly sparkGeo: THREE.BufferGeometry;

  private readonly woodMat: THREE.MeshLambertMaterial;
  private readonly ironMat: THREE.MeshLambertMaterial;
  private readonly pitchLitMat: THREE.MeshLambertMaterial;
  private readonly pitchUnlitMat: THREE.MeshLambertMaterial;
  private readonly flameMat: THREE.MeshBasicMaterial;
  private readonly glowTex: THREE.CanvasTexture;
  private readonly glowMats: THREE.SpriteMaterial[] = [];
  private readonly previewWoodMat: THREE.MeshBasicMaterial;
  private readonly previewFlameMat: THREE.MeshBasicMaterial;
  private readonly sparkMats: THREE.MeshBasicMaterial[] = [];

  private readonly previewRoot = new THREE.Group();
  private readonly previewBody = new THREE.Group();
  private readonly sparks: SparkParticle[] = [];

  private readonly baseColor = new THREE.Color(TORCH_COLOR_BASE);
  private readonly hotColor = new THREE.Color(TORCH_COLOR_HOT);
  private readonly coolColor = new THREE.Color(TORCH_COLOR_COOL);

  private previewYawOffset = 0;
  private nextTorchSeq = 1;
  private lastFlameFrame = -1;
  private readonly sharedFlameTex: THREE.CanvasTexture;

  // Zero-allocation scratch arrays reused every frame
  private readonly poolCandidatesScratch: LightPoolCandidate[] = [];
  private readonly recordsScratch: SavedPlacedTorch[] = [];

  constructor(scene: THREE.Scene, sharedTorch: TorchSystem, maxPlacedLights: 1 | 2 | 4 = 2) {
    this.scene = scene;
    this.sharedFlameTex = sharedTorch.flameTex;
    this.group.name = 'placed-torches';
    this.sparkGroup.name = 'torch-sparks';
    scene.add(this.group);
    scene.add(this.sparkGroup);

    this.maxPlacedLights = maxPlacedLights;
    this.rebuildLightPool(maxPlacedLights);

    // Grounded handle height = 0.62 m so base sits at y=0 and flame clears low grass blades cleanly.
    const h = TORCH_GROUND_HANDLE_HEIGHT_M;
    this.shaftGeo = new THREE.CylinderGeometry(0.036, 0.026, h, 4);
    this.shaftGeo.rotateY(Math.PI * 0.25);
    this.shaftGeo.translate(0, h * 0.5, 0);

    this.buttGeo = new THREE.BoxGeometry(0.068, 0.042, 0.068);
    this.buttGeo.translate(0, 0.021, 0);

    this.collarGeo = new THREE.BoxGeometry(0.092, 0.048, 0.092);
    this.collarGeo.translate(0, h - 0.04, 0);

    this.headGeo = new THREE.CylinderGeometry(0.062, 0.045, 0.14, 4);
    this.headGeo.rotateY(Math.PI * 0.25);
    this.headGeo.translate(0, h + 0.045, 0);

    this.flameGeo = new THREE.PlaneGeometry(0.24, 0.30);
    this.flameGeo.translate(0, 0.12, 0);

    this.sparkGeo = new THREE.BoxGeometry(0.032, 0.032, 0.032);

    this.woodMat = new THREE.MeshLambertMaterial({ map: sharedTorch.woodTex });
    this.ironMat = new THREE.MeshLambertMaterial({ map: sharedTorch.ironTex });
    this.pitchLitMat = new THREE.MeshLambertMaterial({
      map: sharedTorch.pitchTex,
      emissive: new THREE.Color(0x52240a),
      emissiveIntensity: 0.72,
    });
    this.pitchUnlitMat = new THREE.MeshLambertMaterial({
      map: sharedTorch.pitchTex,
      color: new THREE.Color(0x6e6a64),
    });
    this.flameMat = new THREE.MeshBasicMaterial({
      map: this.sharedFlameTex,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      depthWrite: true,
    });

    // Small shared palette of 4 SpriteMaterials (zero per-torch material cloning/disposing)
    this.glowTex = buildTorchGlowTexture();
    for (let i = 0; i < GLOW_LEVELS.length; i++) {
      this.glowMats.push(
        new THREE.SpriteMaterial({
          map: this.glowTex,
          color: new THREE.Color(0xffcc7e),
          transparent: true,
          opacity: GLOW_LEVELS[i],
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: true,
        }),
      );
    }

    // Translucent see-through placement preview
    this.previewWoodMat = new THREE.MeshBasicMaterial({
      color: 0xffd28a,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    });
    this.previewFlameMat = new THREE.MeshBasicMaterial({
      color: 0xffe49c,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.buildPreviewMesh();

    // Pooled spark particles
    const sparkCols = [0xffe8a8, 0xffb858, 0xff8232];
    for (const hex of sparkCols) {
      this.sparkMats.push(new THREE.MeshBasicMaterial({ color: hex }));
    }
    for (let i = 0; i < MAX_SPARK_PARTICLES; i++) {
      const m = new THREE.Mesh(this.sparkGeo, this.sparkMats[i % this.sparkMats.length]);
      m.visible = false;
      this.sparkGroup.add(m);
      this.sparks.push({ mesh: m, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.35, active: false });
    }
  }

  private rebuildLightPool(count: 1 | 2 | 4): void {
    for (let i = 0; i < this.lightPool.length; i++) {
      this.lightPool[i].parent?.remove(this.lightPool[i]);
    }
    this.lightPool.length = 0;
    this.slotStates.length = 0;
    this.maxPlacedLights = count;

    for (let i = 0; i < count; i++) {
      const pl = new THREE.PointLight(TORCH_COLOR_BASE, 0, TORCH_LIGHT_DISTANCE, TORCH_LIGHT_DECAY);
      pl.name = `placed-torch-light-${i}`;
      this.scene.add(pl);
      this.lightPool.push(pl);
      this.slotStates.push({ torchId: null, blend: 0 });
    }
  }

  /**
   * Resizes the placed-torch PointLight pool (Low 1, Medium 2, High 4).
   * Must ONLY be called on the loading screen (before renderer.compile), never mid-play.
   */
  setLightBudgetForLoad(count: 1 | 2 | 4): void {
    if (count === this.maxPlacedLights && this.lightPool.length === count) return;
    this.rebuildLightPool(count);
  }

  getActiveLightCount(): number {
    return this.lightPool.length;
  }

  private buildPreviewMesh(): void {
    this.previewRoot.name = 'torch-placement-preview';
    const shaft = new THREE.Mesh(this.shaftGeo, this.previewWoodMat);
    const collar = new THREE.Mesh(this.collarGeo, this.previewWoodMat);
    const head = new THREE.Mesh(this.headGeo, this.previewWoodMat);
    const fA = new THREE.Mesh(this.flameGeo, this.previewFlameMat);
    const fB = new THREE.Mesh(this.flameGeo, this.previewFlameMat);
    fB.rotation.y = Math.PI * 0.5;
    const fGrp = new THREE.Group();
    fGrp.position.y = TORCH_GROUND_HANDLE_HEIGHT_M + 0.085;
    fGrp.add(fA, fB);
    this.previewBody.add(shaft, collar, head, fGrp);
    this.previewRoot.add(this.previewBody);
    this.previewRoot.visible = false;
    this.scene.add(this.previewRoot);
  }

  private applyPose(
    root: THREE.Group,
    body: THREE.Group,
    x: number,
    y: number,
    z: number,
    surface: string,
    nx: number,
    ny: number,
    nz: number,
    yawOffset: number,
    outFlamePos: THREE.Vector3,
  ): number {
    const kind =
      surface === 'trunk' ? 'trunk'
        : surface === 'rock' ? 'rock'
          : surface === 'log' ? 'log'
            : surface === 'stump' ? 'stump'
              : surface === 'snow' ? 'snow'
                : 'ground';
    const pose = computeTorchPose(kind, nx, ny, nz, yawOffset);
    root.position.set(
      x + nx * pose.baseBiasM,
      y + ny * pose.baseBiasM,
      z + nz * pose.baseBiasM,
    );
    _rightV.set(pose.rightX, pose.rightY, pose.rightZ);
    _upV.set(pose.upX, pose.upY, pose.upZ);
    _fwdV.set(pose.fwdX, pose.fwdY, pose.fwdZ);
    _basisMat.makeBasis(_rightV, _upV, _fwdV);
    root.quaternion.setFromRotationMatrix(_basisMat);
    body.scale.set(1, pose.handleScaleY, 1);

    const tipH = (TORCH_GROUND_HANDLE_HEIGHT_M + 0.16) * pose.handleScaleY;
    outFlamePos.set(
      root.position.x + pose.upX * tipH,
      root.position.y + pose.upY * tipH,
      root.position.z + pose.upZ * tipH,
    );
    return pose.baseBiasM;
  }

  private allocateFreshEntry(): PlacedTorchEntry {
    const root = new THREE.Group();
    const body = new THREE.Group();

    const shaft = new THREE.Mesh(this.shaftGeo, this.woodMat);
    const butt = new THREE.Mesh(this.buttGeo, this.ironMat);
    const collar = new THREE.Mesh(this.collarGeo, this.ironMat);
    const headMesh = new THREE.Mesh(this.headGeo, this.pitchLitMat);

    const flameGroup = new THREE.Group();
    const fA = new THREE.Mesh(this.flameGeo, this.flameMat);
    const fB = new THREE.Mesh(this.flameGeo, this.flameMat);
    fB.rotation.y = Math.PI * 0.5;
    flameGroup.add(fA, fB);
    flameGroup.position.set(0, TORCH_GROUND_HANDLE_HEIGHT_M + 0.085, 0);

    const glowSprite = new THREE.Sprite(this.glowMats[1]);
    glowSprite.position.set(0, TORCH_GROUND_HANDLE_HEIGHT_M + 0.22, 0);
    glowSprite.scale.set(1.05, 1.05, 1);

    body.add(shaft, butt, collar, headMesh, flameGroup, glowSprite);
    root.add(body);
    root.visible = false;
    this.group.add(root);

    return {
      record: { id: '', x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, yawOffset: 0, lit: true },
      root,
      body,
      headMesh,
      flameGroup,
      glowSprite,
      flamePos: new THREE.Vector3(),
      flickerSeed: 0,
      baseBiasM: 0,
      glowStep: 1,
    };
  }

  private acquireEntry(record: SavedPlacedTorch): PlacedTorchEntry {
    const entry = this.freeEntries.pop() ?? this.allocateFreshEntry();
    entry.record.id = record.id;
    entry.record.x = record.x;
    entry.record.y = record.y;
    entry.record.z = record.z;
    entry.record.nx = record.nx;
    entry.record.ny = record.ny;
    entry.record.nz = record.nz;
    entry.record.yawOffset = record.yawOffset;
    entry.record.lit = record.lit;
    if (record.attachedTreeId !== undefined) entry.record.attachedTreeId = record.attachedTreeId;
    else delete entry.record.attachedTreeId;

    entry.headMesh.material = record.lit ? this.pitchLitMat : this.pitchUnlitMat;
    entry.flameGroup.visible = record.lit;
    entry.glowSprite.visible = record.lit;
    entry.glowSprite.material = this.glowMats[1];
    entry.glowStep = 1;

    const surfGuess = record.attachedTreeId ? 'trunk' : Math.abs(record.ny) < 0.48 ? 'rock' : 'ground';
    entry.baseBiasM = this.applyPose(
      entry.root,
      entry.body,
      record.x,
      record.y,
      record.z,
      surfGuess,
      record.nx,
      record.ny,
      record.nz,
      record.yawOffset,
      entry.flamePos,
    );

    let seed = 0;
    for (let i = 0; i < record.id.length; i++) seed = (seed * 31 + record.id.charCodeAt(i)) | 0;
    entry.flickerSeed = Math.abs(seed % 1000) * 0.073;
    entry.root.visible = true;
    return entry;
  }

  private releaseEntry(entry: PlacedTorchEntry): void {
    entry.root.visible = false;
    entry.flameGroup.visible = false;
    entry.glowSprite.visible = false;
    this.freeEntries.push(entry);
  }

  getPreviewYawOffset(): number {
    return this.previewYawOffset;
  }

  rotatePreviewStep(): number {
    this.previewYawOffset = stepTorchRotation(this.previewYawOffset, 1);
    return this.previewYawOffset;
  }

  getCount(): number {
    return this.torches.size;
  }

  getRecords(): SavedPlacedTorch[] {
    const out: SavedPlacedTorch[] = [];
    for (const entry of this.torches.values()) out.push({ ...entry.record });
    return out;
  }

  clear(): void {
    for (const entry of this.torches.values()) {
      this.releaseEntry(entry);
    }
    this.torches.clear();
    for (let i = 0; i < this.lightPool.length; i++) {
      this.lightPool[i].intensity = 0;
      this.slotStates[i].torchId = null;
      this.slotStates[i].blend = 0;
    }
    this.previewRoot.visible = false;
  }

  loadRecords(records: ReadonlyArray<SavedPlacedTorch> | undefined): void {
    this.clear();
    if (!records || records.length === 0) return;
    let maxSeq = 1;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec.id || this.torches.has(rec.id)) continue;
      const m = /^t_(\d+)$/.exec(rec.id);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]) + 1);
      this.torches.set(rec.id, this.acquireEntry(rec));
    }
    this.nextTorchSeq = maxSeq;
  }

  /** Evaluates aim ray against placed torches (break / E toggle) and valid solid surfaces (placement preview). */
  evaluateAim(
    ox: number, oy: number, oz: number,
    dirX: number, dirY: number, dirZ: number,
    query: RaycastWorldQuery,
    canPreviewPlace: boolean,
    elapsed: number,
  ): AimEvaluation {
    // 1) Check placed torches first using reusable scratch array (zero allocations)
    this.recordsScratch.length = 0;
    if (this.torches.size > 0) {
      for (const entry of this.torches.values()) {
        this.recordsScratch.push(entry.record);
      }
    }
    const hitTorch = this.recordsScratch.length > 0
      ? raycastPlacedTorch(ox, oy, oz, dirX, dirY, dirZ, this.recordsScratch, TORCH_REACH_M)
      : null;

    // 2) Check placement surface only when holding a torch with count > 0
    const placementHit = canPreviewPlace
      ? castTorchPlacementRay(ox, oy, oz, dirX, dirY, dirZ, query, TORCH_REACH_M)
      : null;

    // Show preview strictly when not directly aiming to break an existing torch and hit is valid
    const usePlacement = Boolean(placementHit && (!hitTorch || placementHit.dist + 0.08 < hitTorch.dist));
    if (usePlacement && placementHit) {
      this.applyPose(
        this.previewRoot,
        this.previewBody,
        placementHit.x,
        placementHit.y,
        placementHit.z,
        placementHit.surface,
        placementHit.nx,
        placementHit.ny,
        placementHit.nz,
        this.previewYawOffset,
        _previewFlamePos,
      );
      const pulse = 0.36 + (Math.sin(elapsed * 5.0) * 0.5 + 0.5) * 0.16;
      this.previewWoodMat.opacity = pulse;
      this.previewFlameMat.opacity = pulse + 0.12;
      this.previewRoot.visible = true;
    } else {
      this.previewRoot.visible = false;
    }

    return {
      aimedTorchId: hitTorch ? hitTorch.torch.id : null,
      aimedTorchLit: hitTorch ? hitTorch.torch.lit : false,
      placementHit: usePlacement ? placementHit : null,
    };
  }

  hidePreview(): void {
    this.previewRoot.visible = false;
  }

  placeFromHit(hit: TorchHitResult): SavedPlacedTorch {
    const id = `t_${this.nextTorchSeq++}`;
    const rec: SavedPlacedTorch = {
      id,
      x: hit.x,
      y: hit.y,
      z: hit.z,
      nx: hit.nx,
      ny: hit.ny,
      nz: hit.nz,
      yawOffset: this.previewYawOffset,
      lit: true, // Always LIT by default when placed
      ...(hit.attachedTreeId ? { attachedTreeId: hit.attachedTreeId } : {}),
    };
    const entry = this.acquireEntry(rec);
    this.torches.set(id, entry);
    this.spawnSparks(entry.flamePos.x, entry.flamePos.y, entry.flamePos.z, 6);
    return { ...rec };
  }

  toggleLit(id: string): boolean | null {
    const entry = this.torches.get(id);
    if (!entry) return null;
    entry.record.lit = !entry.record.lit;
    const isLit = entry.record.lit;
    entry.flameGroup.visible = isLit;
    entry.glowSprite.visible = isLit;
    entry.headMesh.material = isLit ? this.pitchLitMat : this.pitchUnlitMat;
    if (isLit) this.spawnSparks(entry.flamePos.x, entry.flamePos.y, entry.flamePos.z, 5);
    return isLit;
  }

  breakTorch(id: string): SavedPlacedTorch | null {
    const entry = this.torches.get(id);
    if (!entry) return null;
    const copy = { ...entry.record };
    this.spawnSparks(entry.flamePos.x, entry.flamePos.y, entry.flamePos.z, 10);
    this.torches.delete(id);
    this.releaseEntry(entry);
    return copy;
  }

  /** Removes and returns any placed torches attached to a removed baked tree ID (or list of IDs). */
  removeAttachedToTreeIds(treeIds: ReadonlySet<number>, spawnSparkFx = true): SavedPlacedTorch[] {
    if (treeIds.size === 0 || this.torches.size === 0) return [];
    const removed: SavedPlacedTorch[] = [];
    for (const [id, entry] of this.torches.entries()) {
      if (entry.record.attachedTreeId !== undefined && treeIds.has(entry.record.attachedTreeId)) {
        if (spawnSparkFx) {
          this.spawnSparks(entry.flamePos.x, entry.flamePos.y, entry.flamePos.z, 8);
        }
        removed.push({ ...entry.record });
        this.torches.delete(id);
        this.releaseEntry(entry);
      }
    }
    return removed;
  }

  spawnSparks(x: number, y: number, z: number, count: number): void {
    let spawned = 0;
    for (let i = 0; i < this.sparks.length && spawned < count; i++) {
      const sp = this.sparks[i];
      if (sp.active) continue;
      sp.active = true;
      sp.life = 0;
      sp.maxLife = 0.24 + Math.random() * 0.22;
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.8 + Math.random() * 1.9;
      sp.vx = Math.cos(ang) * spd;
      sp.vy = 1.4 + Math.random() * 2.2;
      sp.vz = Math.sin(ang) * spd;
      sp.mesh.position.set(x, y, z);
      sp.mesh.scale.setScalar(1);
      sp.mesh.visible = true;
      spawned++;
    }
  }

  update(dt: number, elapsed: number, camPos: THREE.Vector3): void {
    const safeDt = Math.min(0.1, Math.max(0, dt));

    // Update animated pixel sparks
    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      if (!sp.active) continue;
      sp.life += safeDt;
      if (sp.life >= sp.maxLife) {
        sp.active = false;
        sp.mesh.visible = false;
        continue;
      }
      sp.vy -= 7.8 * safeDt;
      sp.mesh.position.x += sp.vx * safeDt;
      sp.mesh.position.y += sp.vy * safeDt;
      sp.mesh.position.z += sp.vz * safeDt;
      sp.mesh.scale.setScalar(Math.max(0.1, 1 - sp.life / sp.maxLife));
    }

    // Advance shared flame frame
    const frame = Math.floor(elapsed * 11) % 4;
    if (frame !== this.lastFlameFrame) {
      this.sharedFlameTex.offset.x = frame / 4;
      this.lastFlameFrame = frame;
    }

    // Zero-allocation candidate list for the fixed light pool + animate flame glow via shared materials
    let candCount = 0;
    for (const entry of this.torches.values()) {
      const r = entry.record;
      if (!r.lit) continue;
      const t = elapsed + entry.flickerSeed;
      const flickA = Math.sin(t * 11.3) * 0.5 + 0.5;
      const flickB = Math.sin(t * 19.7 + 1.4) * 0.5 + 0.5;
      entry.flameGroup.scale.set(0.92 + flickB * 0.16, 0.88 + flickA * 0.18 + flickB * 0.08, 0.92 + flickA * 0.14);
      entry.flameGroup.rotation.z = Math.sin(t * 9.5) * 0.08;

      const step = Math.min(3, Math.max(0, Math.floor((flickA * 0.7 + flickB * 0.3) * 4)));
      if (step !== entry.glowStep) {
        entry.glowStep = step;
        entry.glowSprite.material = this.glowMats[step];
      }
      const gs = 0.95 + flickA * 0.22;
      entry.glowSprite.scale.set(gs, gs, 1);

      let slot = this.poolCandidatesScratch[candCount];
      if (!slot) {
        slot = { id: r.id, x: entry.flamePos.x, y: entry.flamePos.y, z: entry.flamePos.z, lit: true };
        this.poolCandidatesScratch.push(slot);
      } else {
        slot.id = r.id;
        slot.x = entry.flamePos.x;
        slot.y = entry.flamePos.y;
        slot.z = entry.flamePos.z;
        slot.lit = true;
      }
      candCount++;
    }

    // Assign nearest K lit torches (K = 1, 2, or 4) with smooth fade-in/out (zero allocations)
    updateLightPoolSlots(
      camPos.x, camPos.y, camPos.z,
      this.poolCandidatesScratch,
      this.slotStates,
      safeDt,
      46,
      5.5,
      candCount,
    );

    for (let i = 0; i < this.lightPool.length; i++) {
      const pl = this.lightPool[i];
      const slot = this.slotStates[i];
      const entry = slot.torchId ? this.torches.get(slot.torchId) : undefined;
      if (!entry || slot.blend <= 0.005) {
        pl.intensity = 0;
        continue;
      }

      const t = elapsed + entry.flickerSeed;
      const flickA = Math.sin(t * 11.3) * 0.5 + 0.5;
      const flickB = Math.sin(t * 19.7 + 1.4) * 0.5 + 0.5;
      const flickC = Math.sin(t * 6.4 + 3.2) * 0.5 + 0.5;
      const flicker = 0.90 + flickA * 0.08 + flickB * 0.05 + (flickC - 0.5) * 0.04;

      // Slight lift above tip so placed torches never self-occlude sharply against the ground
      _tmpV.copy(entry.flamePos);
      _tmpV.y += 0.14;
      pl.position.copy(_tmpV);
      pl.intensity = TORCH_LIGHT_INTENSITY * 0.92 * slot.blend * flicker;
      _tmpColor.copy(this.baseColor).lerp(
        flickA > 0.5 ? this.hotColor : this.coolColor,
        Math.abs(flickA - 0.5) * 0.55,
      );
      pl.color.copy(_tmpColor);
    }
  }

  dispose(): void {
    this.clear();
    for (const pl of this.lightPool) {
      pl.parent?.remove(pl);
    }
    this.lightPool.length = 0;
    this.slotStates.length = 0;
    this.freeEntries.length = 0;
    this.group.parent?.remove(this.group);
    this.sparkGroup.parent?.remove(this.sparkGroup);
    this.previewRoot.parent?.remove(this.previewRoot);

    this.shaftGeo.dispose();
    this.buttGeo.dispose();
    this.collarGeo.dispose();
    this.headGeo.dispose();
    this.flameGeo.dispose();
    this.sparkGeo.dispose();
    this.woodMat.dispose();
    this.ironMat.dispose();
    this.pitchLitMat.dispose();
    this.pitchUnlitMat.dispose();
    this.flameMat.dispose();
    this.glowTex.dispose();
    for (const gm of this.glowMats) gm.dispose();
    this.previewWoodMat.dispose();
    this.previewFlameMat.dispose();
    for (const m of this.sparkMats) m.dispose();
  }
}
