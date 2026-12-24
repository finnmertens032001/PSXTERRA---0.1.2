import * as THREE from 'three';

/** Triangle count of a standard crossed-plane billboard tree (2 quads × 2 tris). */
export const CROSSED_PLANE_TRIANGLES = 4;

/** Vertex count of a standard crossed-plane billboard tree (2 quads × 2 tris × 3 verts). */
export const CROSSED_PLANE_VERTICES = 12;

/**
 * Shared classic early-2000s crossed-plane tree geometry:
 * - Two vertical rectangular planes intersecting cleanly through the center (0, y, 0)
 * - Exact 90° rotation difference around the vertical Y axis (Z=0 plane and X=0 plane)
 * - Base grounded at y = 0, top at y = 1, unit width 1.0 (x/z spanning [-0.5, 0.5])
 * - Rounded UP-biased volume normals so crossed planes blend evenly without dark seam lines
 */
export function buildCrossedTreeCardGeometry(): THREE.BufferGeometry {
  const hw = 0.5;
  const positions = new Float32Array([
    // Plane 1 (facing ±Z, spanning X in [-0.5, 0.5], Y in [0, 1])
    -hw, 0, 0, hw, 0, 0, -hw, 1, 0,
    hw, 0, 0, hw, 1, 0, -hw, 1, 0,
    // Plane 2 (rotated 90° around Y, facing ±X, spanning Z in [-0.5, 0.5], Y in [0, 1])
    0, 0, -hw, 0, 0, hw, 0, 1, -hw,
    0, 0, hw, 0, 1, hw, 0, 1, -hw,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
  ]);
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    const outW = 0.42 + (0.24 - 0.42) * y;
    const upW = 0.907 + (0.971 - 0.907) * y;
    const nx = x * 2.0 * outW;
    const ny = upW;
    const nz = z * 2.0 * outW;
    const invLen = 1.0 / Math.max(0.0001, Math.hypot(nx, ny, nz));
    normals[i] = nx * invLen;
    normals[i + 1] = ny * invLen;
    normals[i + 2] = nz * invLen;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geo;
}
