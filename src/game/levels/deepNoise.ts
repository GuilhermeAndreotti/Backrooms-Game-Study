/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Deterministic 3D value noise for shaping Levels 7 & 8's rock and seabed on
 * the CPU (deepCaveMesh.ts, deepOcean.ts). Sampled in world space, so pieces
 * built separately line up wherever they meet. Visual only.
 */

import { rng } from "./deepKit";

export type Noise3 = (x: number, y: number, z: number) => number;

/** Smooth value noise in [0, 1], seeded. */
export function makeNoise3(seed: number): Noise3 {
  const r = rng(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = r(); }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const h = (x: number, y: number, z: number) => vals[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]];
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = s(xf), v = s(yf), w = s(zf);
    const a = h(xi, yi, zi) + (h(xi + 1, yi, zi) - h(xi, yi, zi)) * u;
    const b = h(xi, yi + 1, zi) + (h(xi + 1, yi + 1, zi) - h(xi, yi + 1, zi)) * u;
    const c = h(xi, yi, zi + 1) + (h(xi + 1, yi, zi + 1) - h(xi, yi, zi + 1)) * u;
    const d = h(xi, yi + 1, zi + 1) + (h(xi + 1, yi + 1, zi + 1) - h(xi, yi + 1, zi + 1)) * u;
    const e = a + (b - a) * v, f = c + (d - c) * v;
    return e + (f - e) * w;
  };
}

/** Fractal sum of `octaves` layers of `n`, normalised to [0, 1]. */
export function fbm3(n: Noise3, x: number, y: number, z: number, octaves = 3): number {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += n(x * f + i * 17.3, y * f - i * 9.1, z * f + i * 5.7) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}
