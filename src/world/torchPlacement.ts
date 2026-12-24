/**
 * Pure placement solver, analytical raycaster, surface orientation math, and
 * fixed 4-slot placed-torch light pool allocator.
 * ZERO Three.js or DOM imports so every rule is fast and directly unit-testable.
 */

export const TORCH_REACH_M = 3.0;
export const TORCH_MAX_SLOPE_LEAN_DEG = 30;
export const TORCH_MAX_SLOPE_LEAN_RAD = (TORCH_MAX_SLOPE_LEAN_DEG * Math.PI) / 180;
export const TORCH_WALL_TILT_DEG = 26;
export const TORCH_WALL_TILT_RAD = (TORCH_WALL_TILT_DEG * Math.PI) / 180;
export const TORCH_ROTATE_STEP_RAD = Math.PI / 4; // 45° increments
export const TORCH_PLACED_LIGHT_POOL_SIZE = 4;
/** Handle height from grounded base to flame center so grass blades never poke through the fire. */
export const TORCH_GROUND_HANDLE_HEIGHT_M = 0.62;
export const TORCH_WALL_HANDLE_HEIGHT_M = 0.44;
export const TORCH_AIM_HIT_RADIUS_M = 0.24;

export type TorchSurfaceKind = 'ground' | 'snow' | 'rock' | 'trunk' | 'log' | 'stump';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface TorchTreeCollider {
  id: number;
  x: number;
  baseY: number;
  z: number;
  heightM: number;
  radiusM: number;
}

export interface TorchLogCollider {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  radius: number;
}

export interface TorchStumpCollider {
  x: number;
  baseY: number;
  z: number;
  heightM: number;
  radiusM: number;
}

export interface TorchRockCollider {
  x: number;
  y: number;
  z: number;
  radiusM: number;
  heightM: number;
}

export interface TorchHitResult {
  dist: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  surface: TorchSurfaceKind;
  attachedTreeId?: number;
}

export interface TorchPoseResult {
  /** Unit axis pointing from torch base toward its flame head. */
  upX: number;
  upY: number;
  upZ: number;
  /** Perpendicular reference right vector incorporating yawOffset (45° steps). */
  rightX: number;
  rightY: number;
  rightZ: number;
  /** Perpendicular reference forward vector completing right-handed basis. */
  fwdX: number;
  fwdY: number;
  fwdZ: number;
  /** True when mounted angled out from a vertical/near-vertical surface (trunk/rock wall). */
  isWallMounted: boolean;
  /** Handle length so flame clears grass on ground/snow surfaces while staying compact on walls. */
  handleScaleY: number;
  /** Slight seat sink/offset along outward normal so base never floats or buries. */
  baseBiasM: number;
}

export interface RaycastWorldQuery {
  heightAt: (x: number, z: number) => number | null;
  normalAt: (x: number, z: number, out: Vec3) => boolean;
  isWaterAt: (x: number, z: number, y: number) => boolean;
  isSnowAt?: (x: number, z: number, y: number) => boolean;
  mapHalfM: number;
  trees: ReadonlyArray<TorchTreeCollider>;
  logs: ReadonlyArray<TorchLogCollider>;
  stumps: ReadonlyArray<TorchStumpCollider>;
  rocks: ReadonlyArray<TorchRockCollider>;
}

/** Wraps rotation offset in exact 45° steps within [0, 2π). */
export function stepTorchRotation(currentRad: number, steps = 1): number {
  const stepIdx = Math.round(currentRad / TORCH_ROTATE_STEP_RAD) + steps;
  const wrapped = ((stepIdx % 8) + 8) % 8;
  return wrapped * TORCH_ROTATE_STEP_RAD;
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) return { x: 0, y: 1, z: 0 };
  return { x: x / len, y: y / len, z: z / len };
}

/**
 * Computes final grounded torch axis & basis from hit surface kind, outward normal,
 * and player R-rotation yawOffset (45° steps):
 * - Flat ground: strictly upright
 * - Slopes: perpendicular to slope, clamped to max 30° lean
 * - Vertical trunks & rock walls: angled outward ~26° from vertical along the outward normal
 */
export function computeTorchPose(
  surface: TorchSurfaceKind,
  nx: number,
  ny: number,
  nz: number,
  yawOffsetRad: number,
): TorchPoseResult {
  const n = normalize3(nx, ny, nz);
  const isVerticalSurface = surface === 'trunk' || (surface === 'rock' && n.y < 0.48) || n.y < 0.48;

  let ux = 0;
  let uy = 1;
  let uz = 0;
  let isWallMounted = false;
  let handleScaleY = 1.0;
  let baseBiasM = 0;

  if (isVerticalSurface) {
    isWallMounted = true;
    const hLen = Math.hypot(n.x, n.z);
    const hx = hLen > 1e-4 ? n.x / hLen : 0;
    const hz = hLen > 1e-4 ? n.z / hLen : 1;
    const sinT = Math.sin(TORCH_WALL_TILT_RAD);
    const cosT = Math.cos(TORCH_WALL_TILT_RAD);
    ux = hx * sinT;
    uy = cosT;
    uz = hz * sinT;
    handleScaleY = TORCH_WALL_HANDLE_HEIGHT_M / TORCH_GROUND_HANDLE_HEIGHT_M;
    baseBiasM = 0.008; // Seat firmly right on bark / rock face
  } else {
    // Upright on nearly flat ground (≤ 4°); perpendicular on slopes clamped to max 30° lean.
    const dotUp = Math.max(-1, Math.min(1, n.y));
    const slopeRad = Math.acos(dotUp);
    if (slopeRad < 0.07) {
      ux = 0;
      uy = 1;
      uz = 0;
    } else if (slopeRad <= TORCH_MAX_SLOPE_LEAN_RAD) {
      ux = n.x;
      uy = n.y;
      uz = n.z;
    } else {
      const hLen = Math.hypot(n.x, n.z);
      const hx = hLen > 1e-4 ? n.x / hLen : 0;
      const hz = hLen > 1e-4 ? n.z / hLen : 1;
      const sinMax = Math.sin(TORCH_MAX_SLOPE_LEAN_RAD);
      const cosMax = Math.cos(TORCH_MAX_SLOPE_LEAN_RAD);
      ux = hx * sinMax;
      uy = cosMax;
      uz = hz * sinMax;
    }
    handleScaleY = 1.0;
    baseBiasM = -0.012; // Slightly tuck base collar into terrain/snow so slopes never leave an air gap
  }

  // Build orthonormal basis around (ux, uy, uz) and spin by yawOffset around torch axis
  const refX = Math.abs(ux) < 0.9 ? 1 : 0;
  const refY = 0;
  const refZ = Math.abs(ux) < 0.9 ? 0 : 1;
  // baseFwd = cross(ref, up)
  let fx = refY * uz - refZ * uy;
  let fy = refZ * ux - refX * uz;
  let fz = refX * uy - refY * ux;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen; fy /= fLen; fz /= fLen;
  // baseRight = cross(up, baseFwd)
  const brx = uy * fz - uz * fy;
  const bry = uz * fx - ux * fz;
  const brz = ux * fy - uy * fx;

  const c = Math.cos(yawOffsetRad);
  const s = Math.sin(yawOffsetRad);
  const rightX = brx * c + fx * s;
  const rightY = bry * c + fy * s;
  const rightZ = brz * c + fz * s;
  const fwdX = fx * c - brx * s;
  const fwdY = fy * c - bry * s;
  const fwdZ = fz * c - brz * s;

  return { upX: ux, upY: uy, upZ: uz, rightX, rightY, rightZ, fwdX, fwdY, fwdZ, isWallMounted, handleScaleY, baseBiasM };
}

/** Analytical ray vs finite vertical cylinder centered at (cx, cz). */
export function rayIntersectCylinder(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, baseY: number, cz: number, heightM: number, radiusM: number,
  maxDist: number,
  includeTopCap = true,
): { dist: number; nx: number; ny: number; nz: number } | null {
  const rx = ox - cx;
  const rz = oz - cz;
  let bestT = maxDist + 1;
  let bnx = 0;
  let bny = 1;
  let bnz = 0;

  const a = dx * dx + dz * dz;
  if (a > 1e-8) {
    const b = 2 * (rx * dx + rz * dz);
    const c = rx * rx + rz * rz - radiusM * radiusM;
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t = (-b - sq) / (2 * a);
      if (t >= 0.08 && t <= maxDist && t < bestT) {
        const hy = oy + dy * t;
        if (hy >= baseY - 0.1 && hy <= baseY + heightM) {
          bestT = t;
          const hx = ox + dx * t - cx;
          const hz = oz + dz * t - cz;
          const hl = Math.hypot(hx, hz) || 1;
          bnx = hx / hl;
          bny = 0;
          bnz = hz / hl;
        }
      }
    }
  }

  // Optional top cap (for stumps)
  if (includeTopCap && Math.abs(dy) > 1e-6) {
    const topY = baseY + heightM;
    const tCap = (topY - oy) / dy;
    if (tCap >= 0.08 && tCap <= maxDist && tCap < bestT) {
      const px = ox + dx * tCap - cx;
      const pz = oz + dz * tCap - cz;
      if (px * px + pz * pz <= radiusM * radiusM) {
        bestT = tCap;
        bnx = 0;
        bny = dy < 0 ? 1 : -1;
        bnz = 0;
      }
    }
  }

  return bestT <= maxDist ? { dist: bestT, nx: bnx, ny: bny, nz: bnz } : null;
}

/** Analytical ray vs finite capsule (fallen logs). */
export function rayIntersectCapsule(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  radius: number,
  maxDist: number,
): { dist: number; nx: number; ny: number; nz: number } | null {
  const bax = bx - ax;
  const bay = by - ay;
  const baz = bz - az;
  const oax = ox - ax;
  const oay = oy - ay;
  const oaz = oz - az;
  const baba = bax * bax + bay * bay + baz * baz;
  if (baba < 1e-6) return rayIntersectSphere(ox, oy, oz, dx, dy, dz, ax, ay, az, radius, maxDist);

  const bard = bax * dx + bay * dy + baz * dz;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = dx * oax + dy * oay + dz * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  const k2 = baba - bard * bard;
  const k1 = baba * rdoa - baoa * bard;
  const k0 = baba * oaoa - baoa * baoa - radius * radius * baba;
  const h = k1 * k1 - k2 * k0;
  let bestT = maxDist + 1;

  if (h >= 0 && Math.abs(k2) > 1e-6) {
    const t = (-k1 - Math.sqrt(h)) / k2;
    const y = baoa + t * bard;
    if (y > 0 && y < baba && t >= 0.08 && t <= maxDist) {
      bestT = t;
    }
  }
  if (bestT > maxDist) {
    // Check end caps as spheres
    const sA = rayIntersectSphere(ox, oy, oz, dx, dy, dz, ax, ay, az, radius, maxDist);
    const sB = rayIntersectSphere(ox, oy, oz, dx, dy, dz, bx, by, bz, radius, maxDist);
    if (sA && sA.dist < bestT) return sA;
    if (sB && sB.dist < bestT) return sB;
    return null;
  }
  const hx = ox + dx * bestT;
  const hy = oy + dy * bestT;
  const hz = oz + dz * bestT;
  const proj = Math.max(0, Math.min(1, ((hx - ax) * bax + (hy - ay) * bay + (hz - az) * baz) / baba));
  const cx = ax + bax * proj;
  const cy = ay + bay * proj;
  const cz = az + baz * proj;
  const n = normalize3(hx - cx, hy - cy, hz - cz);
  return { dist: bestT, nx: n.x, ny: n.y, nz: n.z };
}

/** Analytical ray vs sphere (rocks/boulders and placed-torch hit volumes). */
export function rayIntersectSphere(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number,
  radius: number,
  maxDist: number,
): { dist: number; nx: number; ny: number; nz: number } | null {
  const rx = ox - cx;
  const ry = oy - cy;
  const rz = oz - cz;
  const b = rx * dx + ry * dy + rz * dz;
  const c = rx * rx + ry * ry + rz * rz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t = -b - sq;
  if (t < 0.05 || t > maxDist) return null;
  const hx = ox + dx * t;
  const hy = oy + dy * t;
  const hz = oz + dz * t;
  const n = normalize3(hx - cx, hy - cy, hz - cz);
  return { dist: t, nx: n.x, ny: n.y, nz: n.z };
}

/** Clean raycast against solid surfaces only (ground, snow, rock, trunk, log, stump). */
export function castTorchPlacementRay(
  ox: number, oy: number, oz: number,
  dirX: number, dirY: number, dirZ: number,
  query: RaycastWorldQuery,
  reachM = TORCH_REACH_M,
): TorchHitResult | null {
  const d = normalize3(dirX, dirY, dirZ);
  let best: TorchHitResult | null = null;
  let bestDist = reachM;
  const normTmp: Vec3 = { x: 0, y: 1, z: 0 };

  const consider = (cand: TorchHitResult) => {
    if (cand.dist > reachM || cand.dist < 0.15) return;
    if (Math.abs(cand.x) > query.mapHalfM - 0.35 || Math.abs(cand.z) > query.mapHalfM - 0.35) return;
    if (query.isWaterAt(cand.x, cand.z, cand.y)) return;
    if (cand.dist < bestDist) {
      bestDist = cand.dist;
      best = cand;
    }
  };

  // 1) Solid tree trunks (exact baked tree IDs preserved for chop/remove refund)
  for (let i = 0; i < query.trees.length; i++) {
    const t = query.trees[i];
    const r = Math.max(0.14, t.radiusM);
    const hit = rayIntersectCylinder(
      ox, oy, oz, d.x, d.y, d.z,
      t.x, t.baseY, t.z, t.heightM, r,
      bestDist,
      false,
    );
    if (hit) {
      consider({
        dist: hit.dist,
        x: ox + d.x * hit.dist,
        y: oy + d.y * hit.dist,
        z: oz + d.z * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        surface: 'trunk',
        attachedTreeId: t.id > 0 ? t.id : undefined,
      });
    }
  }

  // 2) Fallen logs
  for (let i = 0; i < query.logs.length; i++) {
    const l = query.logs[i];
    const hit = rayIntersectCapsule(
      ox, oy, oz, d.x, d.y, d.z,
      l.ax, l.ay, l.az, l.bx, l.by, l.bz, l.radius,
      bestDist,
    );
    if (hit) {
      consider({
        dist: hit.dist,
        x: ox + d.x * hit.dist,
        y: oy + d.y * hit.dist,
        z: oz + d.z * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        surface: 'log',
      });
    }
  }

  // 3) Stumps (cylinders with top cap)
  for (let i = 0; i < query.stumps.length; i++) {
    const st = query.stumps[i];
    const hit = rayIntersectCylinder(
      ox, oy, oz, d.x, d.y, d.z,
      st.x, st.baseY, st.z, st.heightM, st.radiusM,
      bestDist,
      true,
    );
    if (hit) {
      consider({
        dist: hit.dist,
        x: ox + d.x * hit.dist,
        y: oy + d.y * hit.dist,
        z: oz + d.z * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        surface: 'stump',
      });
    }
  }

  // 4) Rocks / boulders
  for (let i = 0; i < query.rocks.length; i++) {
    const rk = query.rocks[i];
    const hit = rayIntersectSphere(
      ox, oy, oz, d.x, d.y, d.z,
      rk.x, rk.y + rk.heightM * 0.42, rk.z, rk.radiusM,
      bestDist,
    );
    if (hit && hit.ny >= -0.15) {
      consider({
        dist: hit.dist,
        x: ox + d.x * hit.dist,
        y: oy + d.y * hit.dist,
        z: oz + d.z * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        surface: 'rock',
      });
    }
  }

  // 5) Terrain heightfield march (fine 0.08 m step + 5-step binary refinement)
  const marchLimit = bestDist;
  const step = 0.08;
  let prevT = 0.14;
  const startH = query.heightAt(ox + d.x * prevT, oz + d.z * prevT);
  if (startH !== null && oy + d.y * prevT > startH) {
    let prevDiff = oy + d.y * prevT - startH;
    for (let t = prevT + step; t <= marchLimit + step; t += step) {
      const clampedT = Math.min(t, marchLimit);
      const px = ox + d.x * clampedT;
      const py = oy + d.y * clampedT;
      const pz = oz + d.z * clampedT;
      const gh = query.heightAt(px, pz);
      if (gh === null) {
        prevT = clampedT;
        continue;
      }
      const diff = py - gh;
      if (diff <= 0 && prevDiff > 0) {
        let lo = prevT;
        let hi = clampedT;
        for (let bi = 0; bi < 5; bi++) {
          const mid = (lo + hi) * 0.5;
          const mg = query.heightAt(ox + d.x * mid, oz + d.z * mid);
          if (mg === null) { lo = mid; continue; }
          if (oy + d.y * mid - mg > 0) lo = mid;
          else hi = mid;
        }
        const hitT = (lo + hi) * 0.5;
        const hx = ox + d.x * hitT;
        const hz = oz + d.z * hitT;
        const hy = query.heightAt(hx, hz) ?? (oy + d.y * hitT);
        if (!query.normalAt(hx, hz, normTmp)) {
          normTmp.x = 0; normTmp.y = 1; normTmp.z = 0;
        }
        const isSnow = query.isSnowAt ? query.isSnowAt(hx, hz, hy) : false;
        consider({
          dist: hitT,
          x: hx,
          y: hy,
          z: hz,
          nx: normTmp.x,
          ny: normTmp.y,
          nz: normTmp.z,
          surface: isSnow ? 'snow' : 'ground',
        });
        break;
      }
      prevT = clampedT;
      prevDiff = diff;
      if (clampedT >= marchLimit) break;
    }
  }

  return best;
}

/** Finds the closest aimed placed torch within reachM (for left-click break or E toggle). */
export function raycastPlacedTorch<T extends { id: string; x: number; y: number; z: number; nx: number; ny: number; nz: number }>(
  ox: number, oy: number, oz: number,
  dirX: number, dirY: number, dirZ: number,
  torches: Iterable<T>,
  reachM = TORCH_REACH_M,
): { torch: T; dist: number } | null {
  const d = normalize3(dirX, dirY, dirZ);
  let best: { torch: T; dist: number } | null = null;
  for (const t of torches) {
    const dx = t.x - ox;
    const dy = t.y - oy;
    const dz = t.z - oz;
    if (dx * dx + dy * dy + dz * dz > (reachM + 0.8) * (reachM + 0.8)) continue;
    // Check sphere at mid-shaft + flame head for forgiving Minecraft-like aiming
    const cx = t.x + t.nx * 0.24;
    const cy = t.y + Math.max(0.28, t.ny * 0.34);
    const cz = t.z + t.nz * 0.24;
    const hit = rayIntersectSphere(ox, oy, oz, d.x, d.y, d.z, cx, cy, cz, TORCH_AIM_HIT_RADIUS_M, reachM);
    if (hit && (!best || hit.dist < best.dist)) {
      best = { torch: t, dist: hit.dist };
    }
  }
  return best;
}

export interface LightPoolCandidate {
  id: string;
  x: number;
  y: number;
  z: number;
  lit: boolean;
}

export interface LightPoolSlotState {
  torchId: string | null;
  /** Smoothly interpolated 0..1 intensity weight so pool swaps fade without popping. */
  blend: number;
}

const _poolIds: string[] = [];
const _poolDSq: number[] = [];

function isIdInPrefix(arr: ReadonlyArray<string>, count: number, id: string): boolean {
  for (let i = 0; i < count; i++) {
    if (arr[i] === id) return true;
  }
  return false;
}

function isIdAssigned(slots: ReadonlyArray<LightPoolSlotState>, id: string): boolean {
  for (let i = 0; i < slots.length; i++) {
    if (slots[i].torchId === id) return true;
  }
  return false;
}

/**
 * Pure zero-allocation fixed-size placed-torch PointLight pool allocator.
 * Keeps active lights stable with smooth fade-out before slot reassignment so
 * Three.js shader light counts NEVER change during play (zero shader recompiles).
 */
export function updateLightPoolSlots(
  playerX: number,
  playerY: number,
  playerZ: number,
  torches: ReadonlyArray<LightPoolCandidate>,
  slots: LightPoolSlotState[],
  dt: number,
  maxDistM = 46,
  fadeSpeed = 5.5,
  candidateCount = torches.length,
): void {
  const maxSlots = slots.length;
  if (maxSlots === 0) return;

  const maxSq = maxDistM * maxDistM;
  const k = Math.max(0, Math.min(1, dt * fadeSpeed));
  const limit = Math.min(candidateCount, torches.length);

  // Top-K insertion sort directly into reusable scratch arrays (zero allocations)
  let topCount = 0;
  for (let i = 0; i < limit; i++) {
    const t = torches[i];
    if (!t.lit) continue;
    const dx = t.x - playerX;
    const dy = t.y - playerY;
    const dz = t.z - playerZ;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq > maxSq) continue;

    if (topCount < maxSlots) {
      let ins = topCount;
      while (ins > 0 && _poolDSq[ins - 1] > dSq) {
        _poolDSq[ins] = _poolDSq[ins - 1];
        _poolIds[ins] = _poolIds[ins - 1];
        ins--;
      }
      _poolDSq[ins] = dSq;
      _poolIds[ins] = t.id;
      topCount++;
    } else if (dSq < _poolDSq[maxSlots - 1]) {
      let ins = maxSlots - 1;
      while (ins > 0 && _poolDSq[ins - 1] > dSq) {
        _poolDSq[ins] = _poolDSq[ins - 1];
        _poolIds[ins] = _poolIds[ins - 1];
        ins--;
      }
      _poolDSq[ins] = dSq;
      _poolIds[ins] = t.id;
    }
  }

  // Fade out slots no longer desired (or extinguished/removed)
  for (let i = 0; i < maxSlots; i++) {
    const sl = slots[i];
    if (sl.torchId !== null && isIdInPrefix(_poolIds, topCount, sl.torchId)) {
      sl.blend = Math.min(1, sl.blend + k);
    } else if (sl.torchId !== null) {
      sl.blend = Math.max(0, sl.blend - k);
      if (sl.blend <= 0.01) {
        sl.torchId = null;
        sl.blend = 0;
      }
    } else {
      sl.blend = 0;
    }
  }

  // Assign newly entering torches to empty slots (or nearly-faded outgoing slots)
  for (let i = 0; i < topCount; i++) {
    const id = _poolIds[i];
    if (isIdAssigned(slots, id)) continue;
    let emptyIdx = -1;
    let lowestBlend = Infinity;
    let lowestIdx = -1;
    for (let s = 0; s < maxSlots; s++) {
      const sId = slots[s].torchId;
      if (sId === null) {
        emptyIdx = s;
        break;
      }
      if (!isIdInPrefix(_poolIds, topCount, sId) && slots[s].blend < lowestBlend) {
        lowestBlend = slots[s].blend;
        lowestIdx = s;
      }
    }
    if (emptyIdx >= 0) {
      slots[emptyIdx].torchId = id;
      slots[emptyIdx].blend = Math.max(0.02, k);
    } else if (lowestIdx >= 0 && lowestBlend < 0.15) {
      slots[lowestIdx].torchId = id;
      slots[lowestIdx].blend = Math.max(0.02, k);
    }
  }
}
