/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The caves' rock as one continuous, organic surface instead of a box per
 * cell. The plan's open space (every cave cell from far below its floor up to
 * its roof, widened a little) is sampled on a 1 m lattice, blurred so corners
 * round off into tubes and domes, roughened with world-space noise — gently
 * at head height, a lot on the roofs — and polygonised with marching cubes.
 * Floors are not part of it: they stay flat where the plan says you walk
 * (deepCaves.ts lays them), and the walls run on down behind them.
 *
 * Visual only, deterministic per seed, built once when the level loads.
 */

import * as THREE from "three";
import { edgeTable as EDGE_TABLE, triTable as TRI_TABLE } from "three/examples/jsm/objects/MarchingCubes.js";
import { CAVE_Y, DEEP_CELL, SUMP, deepCellAt, type DeepCell } from "./deepLayout";
import { fbm3, makeNoise3 } from "./deepNoise";

const CS = DEEP_CELL;
const edgeTable = EDGE_TABLE as unknown as Int32Array;
const triTable = TRI_TABLE as unknown as Int32Array;

/** How tall a cave cell's space is: the big chambers soar, the tubes are tight. */
export function caveHeight(cell: DeepCell): number {
  switch (cell.kind) {
    case "hive": return 11;
    case "camp": return 6;
    case "pool": return 9;
    case "lane": return 4.6;
    case "gas": return 4;
    default: return 5.5;
  }
}

/** Underside of the roof over a cave cell (the gallery's is its own, low one). */
export function caveRoof(cell: DeepCell): number {
  return cell.kind === "gallery" ? cell.ceil : CAVE_Y + caveHeight(cell);
}

/** The lattice: from the sump's cave end to the caves' far side, from under the deepest floor to over the hive's roof. */
const GX0 = 55, GX1 = 94, GZ0 = 4, GZ1 = 93;
const X0 = GX0 * CS, Z0 = GZ0 * CS, Y0 = -31.5;
const RES = 1;
const NX = (GX1 - GX0) * CS / RES + 1, NZ = (GZ1 - GZ0) * CS / RES + 1, NY = Math.ceil((-7 - Y0) / RES) + 1;
/** How far the open space reaches past a cell's edge before blurring (keeps the rock off the walkway). */
const WIDEN = 0.55;
const CHUNK = 32;

/** The roof over (gx, gz) if it's open cave (or the sump's cave end), else null (rock). */
function roofAt(gx: number, gz: number): number | null {
  const c = deepCellAt(gx, gz);
  if (!c) return null;
  if (c.kind === "tunnel") return gx >= GX0 ? SUMP.roof : null;
  return c.half === 8 ? caveRoof(c) : null;
}

/** The caves' rock surface, as one geometry per 32 m chunk (frustum culling). */
export function buildCaveShell(seed: number): THREE.BufferGeometry[] {
  const noise = makeNoise3(seed ^ 0x51ce);
  const idx = (i: number, j: number, k: number) => (k * NZ + j) * NX + i; // i: x, j: z, k: y
  const field = new Float32Array(NX * NZ * NY);

  // 1. Open (1) or rock (0), the open space widened by WIDEN m sideways.
  const offs: [number, number][] = [[0, 0], [WIDEN, 0], [-WIDEN, 0], [0, WIDEN], [0, -WIDEN], [WIDEN * 0.7, WIDEN * 0.7], [-WIDEN * 0.7, WIDEN * 0.7], [WIDEN * 0.7, -WIDEN * 0.7], [-WIDEN * 0.7, -WIDEN * 0.7]];
  const column = new Float32Array(NX * NZ); // highest roof reaching each lattice column (-Infinity: rock)
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const x = X0 + i * RES, z = Z0 + j * RES;
      let top = -Infinity;
      for (const [ox, oz] of offs) {
        const roof = roofAt(Math.floor((x + ox) / CS), Math.floor((z + oz) / CS));
        if (roof !== null && roof > top) top = roof;
      }
      column[j * NX + i] = top;
    }
  }
  for (let k = 0; k < NY; k++) {
    const y = Y0 + k * RES;
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) field[idx(i, j, k)] = y < column[j * NX + i] ? 1 : 0;
  }

  // 2. Blur (separable box, two passes sideways, one up): corners round into tubes and domes.
  const tmp = new Float32Array(field.length);
  const blur = (src: Float32Array, dst: Float32Array, axis: 0 | 1 | 2) => {
    const n = axis === 0 ? NX : axis === 1 ? NZ : NY;
    const stride = axis === 0 ? 1 : axis === 1 ? NX : NX * NZ;
    for (let k = 0; k < NY; k++) for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const p = idx(i, j, k);
      const c = axis === 0 ? i : axis === 1 ? j : k;
      const a = c > 0 ? src[p - stride] : src[p];
      const b = c < n - 1 ? src[p + stride] : src[p];
      dst[p] = (a + src[p] + b) / 3;
    }
  };
  for (let pass = 0; pass < 2; pass++) { blur(field, tmp, 0); blur(tmp, field, 1); }
  blur(field, tmp, 2);
  field.set(tmp);

  // 3. Roughen near the surface: gently where you'd brush the walls, hard on the roofs.
  for (let k = 0; k < NY; k++) {
    const y = Y0 + k * RES;
    const amp = 0.42 + 0.55 * THREE.MathUtils.smoothstep(y, CAVE_Y + 2.4, CAVE_Y + 5);
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const p = idx(i, j, k);
      const f = field[p];
      if (f <= 0.001 || f >= 0.999) continue;
      const x = X0 + i * RES, z = Z0 + j * RES;
      field[p] = f + (fbm3(noise, x * 0.27, y * 0.33, z * 0.27, 3) - 0.47) * amp;
    }
  }

  // 4. Marching cubes at 0.5, one geometry per chunk; normals from the field's gradient (pointing into the open).
  const chunks = new Map<string, { pos: number[]; nor: number[] }>();
  const grad = (i: number, j: number, k: number, out: number[], o: number) => {
    const g = (ii: number, jj: number, kk: number) => field[idx(Math.max(0, Math.min(NX - 1, ii)), Math.max(0, Math.min(NZ - 1, jj)), Math.max(0, Math.min(NY - 1, kk)))];
    out[o] = g(i + 1, j, k) - g(i - 1, j, k);
    out[o + 1] = g(i, j, k + 1) - g(i, j, k - 1);
    out[o + 2] = g(i, j + 1, k) - g(i, j - 1, k);
  };
  // Corner c of a cube: (dx, dy, dz) in Bourke's order, with y up.
  const CORNER: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const EDGE: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const val = new Float32Array(8);
  const cg = new Array<number>(24).fill(0);
  const vp = new Float32Array(36), vn = new Float32Array(36);
  const iso = 0.5;
  for (let k = 0; k < NY - 1; k++) {
    for (let j = 0; j < NZ - 1; j++) {
      for (let i = 0; i < NX - 1; i++) {
        let cube = 0;
        for (let c = 0; c < 8; c++) {
          const [dx, dy, dz] = CORNER[c];
          const v = field[idx(i + dx, j + dz, k + dy)];
          val[c] = v;
          if (v < iso) cube |= 1 << c;
        }
        const edges = edgeTable[cube];
        if (!edges) continue;
        for (let c = 0; c < 8; c++) { const [dx, dy, dz] = CORNER[c]; grad(i + dx, j + dz, k + dy, cg, c * 3); }
        for (let e = 0; e < 12; e++) {
          if (!(edges & (1 << e))) continue;
          const [a, b] = EDGE[e];
          const t = (iso - val[a]) / (val[b] - val[a] || 1e-6);
          const [ax, ay, az] = CORNER[a], [bx, by, bz] = CORNER[b];
          vp[e * 3] = X0 + (i + ax + (bx - ax) * t) * RES;
          vp[e * 3 + 1] = Y0 + (k + ay + (by - ay) * t) * RES;
          vp[e * 3 + 2] = Z0 + (j + az + (bz - az) * t) * RES;
          for (let q = 0; q < 3; q++) vn[e * 3 + q] = cg[a * 3 + q] + (cg[b * 3 + q] - cg[a * 3 + q]) * t;
        }
        const key = `${Math.floor((X0 + i * RES) / CHUNK)},${Math.floor((Z0 + j * RES) / CHUNK)}`;
        let ch = chunks.get(key);
        if (!ch) chunks.set(key, (ch = { pos: [], nor: [] }));
        const base = cube << 4;
        for (let q = 0; triTable[base + q] !== -1; q += 3) {
          const e0 = triTable[base + q], e1 = triTable[base + q + 1], e2 = triTable[base + q + 2];
          // Face the open side: compare the winding's normal with the field's gradient.
          const ux = vp[e1 * 3] - vp[e0 * 3], uy = vp[e1 * 3 + 1] - vp[e0 * 3 + 1], uz = vp[e1 * 3 + 2] - vp[e0 * 3 + 2];
          const wx = vp[e2 * 3] - vp[e0 * 3], wy = vp[e2 * 3 + 1] - vp[e0 * 3 + 1], wz = vp[e2 * 3 + 2] - vp[e0 * 3 + 2];
          const fx = uy * wz - uz * wy, fy = uz * wx - ux * wz, fz = ux * wy - uy * wx;
          const gx = vn[e0 * 3] + vn[e1 * 3] + vn[e2 * 3], gy = vn[e0 * 3 + 1] + vn[e1 * 3 + 1] + vn[e2 * 3 + 1], gz = vn[e0 * 3 + 2] + vn[e1 * 3 + 2] + vn[e2 * 3 + 2];
          const tri = fx * gx + fy * gy + fz * gz >= 0 ? [e0, e1, e2] : [e0, e2, e1];
          for (const e of tri) {
            ch.pos.push(vp[e * 3], vp[e * 3 + 1], vp[e * 3 + 2]);
            const nx = vn[e * 3], ny = vn[e * 3 + 1], nz = vn[e * 3 + 2];
            const l = Math.hypot(nx, ny, nz) || 1;
            ch.nor.push(nx / l, ny / l, nz / l);
          }
        }
      }
    }
  }
  const out: THREE.BufferGeometry[] = [];
  for (const { pos, nor } of chunks.values()) {
    if (!pos.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.computeBoundingSphere();
    out.push(g);
  }
  return out;
}
