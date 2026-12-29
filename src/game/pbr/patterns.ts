/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tiling micro-relief textures, generated once per pattern on first use.
 * One RGBA8 texture carries a whole detail set: slope (normal map) in RG,
 * height in B — occlusion and colour variation derive from it — and
 * roughness variation in A. Purely visual and local, but seeded anyway.
 */

import * as THREE from "three";

export type PatternId =
  | "smooth" | "scratched" | "brushed" | "pitted" | "stone" | "wood" | "weave" | "pile" | "paper"
  | "corrugated" | "leather" | "skin" | "peel" | "leaf" | "crumpled";

const SIZE = 256;

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise on [0,1)² with `fx` x `fy` cells, periodic so the texture tiles. */
function noise(u: number, v: number, fx: number, fy: number, seed: number): number {
  const x = u * fx, y = v * fy;
  const xi = Math.floor(x), yi = Math.floor(y);
  let tx = x - xi, ty = y - yi;
  tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
  const at = (i: number, j: number) => hash(((i % fx) + fx) % fx, ((j % fy) + fy) % fy, seed);
  const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * tx;
  const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * tx;
  return a + (b - a) * ty;
}

function fbm(u: number, v: number, fx: number, fy: number, seed: number, octaves = 4): number {
  let sum = 0, amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += noise(u, v, fx << o, fy << o, seed + o) * amp;
    total += amp;
    amp *= 0.5;
  }
  return sum / total;
}

/** Periodic Worley noise: distance to the nearest point, and the gap to the second (0 on cell borders). */
function cells(u: number, v: number, f: number, seed: number): { near: number; border: number } {
  const x = u * f, y = v * f, xi = Math.floor(x), yi = Math.floor(y);
  let d1 = 9, d2 = 9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = (((xi + i) % f) + f) % f, cy = (((yi + j) % f) + f) % f;
    const d = Math.hypot(xi + i + hash(cx, cy, seed) - x, yi + j + hash(cx, cy, seed + 1) - y);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return { near: d1, border: d2 - d1 };
}

const step = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Height (0..1, 1 = the untouched outer surface) and roughness variation (0..1, 0.5 = neutral). */
const PATTERNS: Record<PatternId, (u: number, v: number) => [number, number]> = {
  // Smudges only: all the interest is in the gloss.
  smooth: (u, v) => [0.5 + (fbm(u, v, 3, 3, 1) - 0.5) * 0.3, fbm(u, v, 4, 4, 2)],
  scratched: (u, v) => {
    const a = noise(u, v, 2, 110, 3), b = noise(u, v, 96, 3, 4);
    const s = Math.max(step(0.86, 0.97, a) * step(0.4, 0.6, noise(u, v, 6, 5, 5)), step(0.88, 0.98, b) * step(0.45, 0.65, noise(u, v, 5, 6, 6)));
    return [1 - s * 0.7, 0.3 + fbm(u, v, 4, 4, 7) * 0.4 + s * 0.4];
  },
  brushed: (u, v) => {
    const g = noise(u, v, 3, 128, 8) * 0.6 + noise(u, v, 7, 64, 9) * 0.4;
    return [0.4 + g * 0.6, 0.25 + g * 0.25 + fbm(u, v, 3, 3, 10) * 0.4];
  },
  pitted: (u, v) => {
    const pit = (1 - step(0.08, 0.34, cells(u, v, 22, 11).near)) * step(0.45, 0.7, noise(u, v, 9, 9, 13));
    const n = fbm(u, v, 12, 12, 14);
    return [0.55 + n * 0.45 - pit * 0.5, 0.25 + n * 0.4 + pit * 0.35];
  },
  stone: (u, v) => {
    const crack = 1 - step(0, 0.07, cells(u, v, 5, 15).border);
    const n = fbm(u, v, 5, 5, 17, 5);
    return [step(0.15, 0.85, n) * (1 - crack * 0.35 * step(0.4, 0.6, noise(u, v, 4, 4, 18))), 0.3 + n * 0.5];
  },
  wood: (u, v) => {
    // Grain runs along V; warped rings make it wander.
    const w = u + (fbm(u, v, 3, 2, 19, 2) - 0.5) * 0.09;
    const ring = 0.5 + 0.5 * Math.sin((w * 9 + noise(u, v, 4, 1, 20) * 0.6) * Math.PI * 2);
    const fibre = noise(w - Math.floor(w), v, 90, 4, 21);
    const pore = step(0.8, 0.95, noise(w - Math.floor(w), v, 120, 9, 22));
    return [0.4 + ring * 0.25 + fibre * 0.35 - pore * 0.3, 0.3 + fibre * 0.3 + pore * 0.3];
  },
  weave: (u, v) => {
    const n = 16, x = u * n, y = v * n, over = (Math.floor(x) + Math.floor(y)) % 2 === 0;
    const across = Math.sin((over ? y - Math.floor(y) : x - Math.floor(x)) * Math.PI);
    const along = Math.sin((over ? x - Math.floor(x) : y - Math.floor(y)) * Math.PI);
    return [Math.sqrt(across) * (0.55 + along * 0.45) * (0.85 + 0.15 * noise(u, v, 32, 32, 23)), 0.5 + (0.5 - across) * 0.4];
  },
  pile: (u, v) => {
    const tuft = 1 - Math.min(1, cells(u, v, 26, 24).near * 1.15);
    return [tuft * (0.65 + 0.35 * noise(u, v, 13, 13, 26)), 0.6 - tuft * 0.2];
  },
  paper: (u, v) => {
    const f = noise(u, v, 40, 7, 27) * 0.35 + noise(u, v, 8, 46, 28) * 0.35 + noise(u, v, 64, 64, 29) * 0.3;
    return [0.4 + f * 0.6, 0.3 + f * 0.4];
  },
  corrugated: (u, v) => [0.5 + 0.35 * Math.sin(u * Math.PI * 2 * 12) + (noise(u, v, 50, 50, 30) - 0.5) * 0.25, 0.4 + noise(u, v, 20, 20, 31) * 0.2],
  leather: (u, v) => {
    const c = cells(u, v, 20, 32);
    const h = step(0, 0.28, c.border);
    return [h * 0.8 + fbm(u, v, 6, 6, 34) * 0.2, 0.75 - h * 0.45];
  },
  skin: (u, v) => {
    const c = cells(u, v, 26, 35);
    const pore = 1 - step(0.05, 0.2, c.near);
    return [step(0, 0.35, c.border) * 0.55 + 0.45 - pore * 0.4, 0.3 + fbm(u, v, 5, 5, 37) * 0.4 + pore * 0.2];
  },
  // Rolled paint / moulded plastic: soft orange peel, with a few chips low in the height for `wear`.
  peel: (u, v) => {
    const chip = step(0.8, 0.86, fbm(u, v, 7, 7, 38));
    return [0.6 + noise(u, v, 44, 44, 39) * 0.25 + noise(u, v, 22, 22, 40) * 0.15 - chip * 0.55, 0.3 + fbm(u, v, 5, 5, 41) * 0.4];
  },
  leaf: (u, v) => {
    const vein = Math.max(1 - step(0, 0.03, Math.abs(u - 0.5)), 1 - step(0, 0.1, Math.abs(((v * 7 + Math.abs(u - 0.5) * 5) % 1) - 0.5)));
    return [0.75 - vein * 0.4 + noise(u, v, 24, 24, 42) * 0.25, 0.35 + vein * 0.2 + noise(u, v, 10, 10, 43) * 0.2];
  },
  crumpled: (u, v) => { const c = cells(u, v, 7, 44); return [Math.min(1, c.near), 0.3 + fbm(u, v, 6, 6, 46) * 0.4]; },
};

const cache = new Map<PatternId, THREE.DataTexture>();
const means = new Map<PatternId, number>();

/** Average height: relief is applied around it, so detail never darkens or lightens a surface overall. */
export function patternMean(id: PatternId): number {
  patternTexture(id);
  return means.get(id)!;
}

export function patternTexture(id: PatternId): THREE.DataTexture {
  let tex = cache.get(id);
  if (tex) return tex;
  const height = new Float32Array(SIZE * SIZE), rough = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const [h, r] = PATTERNS[id](x / SIZE, y / SIZE);
    height[y * SIZE + x] = Math.min(1, Math.max(0, h));
    rough[y * SIZE + x] = r;
  }
  means.set(id, height.reduce((a, b) => a + b, 0) / height.length);
  const data = new Uint8Array(SIZE * SIZE * 4);
  const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
  const M = SIZE - 1;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x;
    // Slopes per texel, scaled to use the byte range; `normal` in surfaces.ts sets the final strength.
    data[i * 4] = byte(0.5 + (height[y * SIZE + ((x + 1) & M)] - height[y * SIZE + ((x - 1) & M)]) * 1.6);
    data[i * 4 + 1] = byte(0.5 + (height[((y + 1) & M) * SIZE + x] - height[((y - 1) & M) * SIZE + x]) * 1.6);
    data[i * 4 + 2] = byte(height[i]);
    data[i * 4 + 3] = byte(rough[i]);
  }
  tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  // Mipmaps average the relief away with distance, which is also what stops it shimmering.
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  cache.set(id, tex);
  return tex;
}

/** Frees the GPU copies (the renderer went away); the next use rebuilds them. */
export function disposePatterns() {
  for (const tex of cache.values()) tex.dispose();
  cache.clear();
}
