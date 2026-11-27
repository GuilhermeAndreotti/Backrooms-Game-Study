/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared toolkit for building Levels 7 & 8 (deepOcean.ts, deepCaves.ts):
 * a seeded PRNG for set dressing, a merge-per-material batch, transform and
 * rock-shape helpers, and the level's materials. Nothing here knows the plan.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { DecorKit } from "../LevelDecor";
import type { DynamicLightSource } from "../LightPool";
import { withCaustics } from "../Water";
import { SEA_SURFACE } from "./deepLayout";

export interface DeepBuildEnv {
  kit: DecorKit;
  seed: number;
  registerLight(gx: number, gz: number, x: number, y: number, z: number, color: number, intensity: number, distance: number, decay?: number): DynamicLightSource;
  addObstacle(gx: number, gz: number, x: number, z: number, radius: number): void;
}

/** Small deterministic PRNG (mulberry32) for set dressing. */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D, r: () => number) => void, srgb = true, seed = 7): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  if (g) draw(g, rng(seed));
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Collects geometries per material (and per chunk) and merges each group into
 * one mesh: few draw calls, and chunks the camera can't see are frustum-culled.
 */
export class Batch {
  private readonly lists = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
  /** The chunk later add()s go to until changed ("" = the whole level). */
  chunk = "";

  /** Adds a copy of `geo` (transformed by `m`) and disposes `geo` unless `keep`. */
  add(mat: THREE.Material, geo: THREE.BufferGeometry, m?: THREE.Matrix4, keep = false) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (!keep) geo.dispose();
    if (!g.getAttribute("uv")) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute("position").count * 2), 2));
    if (m) g.applyMatrix4(m);
    for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal" && name !== "uv") g.deleteAttribute(name);
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const key = `${mat.uuid}|${this.chunk}`;
    let entry = this.lists.get(key);
    if (!entry) this.lists.set(key, (entry = { mat, geos: [] }));
    entry.geos.push(g);
  }

  flush(into: THREE.Object3D) {
    for (const { mat, geos } of this.lists.values()) {
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      into.add(mesh);
    }
    this.lists.clear();
  }
}

const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const E = new THREE.Euler();
const P = new THREE.Vector3();
const S = new THREE.Vector3();

/** A transform (shared scratch matrix: use it right away). */
export function mat4(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return M.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(sx, sy, sz));
}

/** A fresh transform (for composing with others). */
export function matrix(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, s = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(s, s, s));
}

/**
 * A box with its vertices nudged by `amp`: reads as rock instead of masonry.
 * Shared corners move together so it never tears; `flatTop` keeps the top
 * face level (something you walk on).
 */
export function rockBox(w: number, h: number, d: number, amp: number, r: () => number, flatTop = false): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const moved = new Map<string, [number, number, number]>();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    let o = moved.get(k);
    if (!o) {
      const top = flatTop && y > h / 2 - 1e-3;
      moved.set(k, (o = [(r() - 0.5) * amp, top ? 0 : (r() - 0.5) * amp, (r() - 0.5) * amp]));
    }
    pos.setXYZ(i, x + o[0], y + o[1], z + o[2]);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * The level's materials, shared through the map's decor kit so a rebuild of
 * the same level reuses them. Surfaces under the sea's surface get caustics.
 */
export class DeepMaterials {
  constructor(private readonly kit: DecorKit) {}

  private mat<T extends THREE.Material>(key: string, make: () => T): T {
    return this.kit.mat(`deep2_${key}`, make) as T;
  }

  private tex(t: THREE.Texture): THREE.Texture {
    this.kit.track(t);
    return t;
  }

  private std(key: string, p: THREE.MeshStandardMaterialParameters, caustic = false): THREE.MeshStandardMaterial {
    return this.mat(key, () => {
      const m = new THREE.MeshStandardMaterial(p);
      if (caustic) withCaustics(m, SEA_SURFACE, `deep-${key}`);
      return m;
    });
  }

  // --- Level 7 ---
  /** The seabed: pale sand near the top of the mountain, silt further down (caustics fade with depth). */
  get seabed() {
    return this.mat("seabed", () => {
      const t = canvasTexture(256, 256, (g, r) => {
        g.fillStyle = "#b8a77e"; g.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 7000; i++) { g.fillStyle = `rgba(${r() < 0.5 ? "120,104,72" : "232,220,186"},0.22)`; g.fillRect(r() * 256, r() * 256, 1 + r() * 2, 1 + r() * 2); }
        for (let i = 0; i < 18; i++) { g.strokeStyle = "rgba(140,122,86,0.18)"; g.lineWidth = 3; g.beginPath(); const y = r() * 256; g.moveTo(0, y); g.bezierCurveTo(80, y + 14, 170, y - 14, 256, y + 6); g.stroke(); }
      }, true, 71);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(40, 40);
      this.tex(t);
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 1 });
      withCaustics(m, SEA_SURFACE, "deep-seabed");
      return m;
    });
  }
  get seaRock() { return this.std("sea_rock", { color: 0x6d6a5e, roughness: 0.9 }, true); }
  get sand() { return this.std("sand", { color: 0xc9b183, roughness: 1 }); }
  get grass() { return this.std("grass", { color: 0x7e9a52, roughness: 1 }); }
  get concrete() {
    return this.mat("concrete", () => {
      const t = canvasTexture(256, 256, (g, r) => {
        g.fillStyle = "#a8a59b"; g.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${r() < 0.5 ? "70,70,64" : "210,206,196"},0.14)`; g.fillRect(r() * 256, r() * 256, 2, 2); }
        g.strokeStyle = "rgba(60,60,54,0.45)"; g.lineWidth = 3; g.strokeRect(0, 0, 256, 256);
        g.fillStyle = "rgba(70,90,70,0.18)"; g.fillRect(0, 200, 256, 56); // waterline stain
      }, true, 72);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      this.tex(t);
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.92 });
      withCaustics(m, SEA_SURFACE, "deep-concrete");
      return m;
    });
  }
  get wallpaper() {
    return this.mat("wallpaper", () => {
      const t = canvasTexture(128, 128, (g) => {
        g.fillStyle = "#cdb873"; g.fillRect(0, 0, 128, 128);
        g.strokeStyle = "rgba(140,112,50,0.35)"; g.lineWidth = 2;
        for (let x = 0; x < 128; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 128); g.stroke(); }
      }, true, 73);
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(4, 1);
      this.tex(t);
      return new THREE.MeshStandardMaterial({ map: t, roughness: 0.9 });
    });
  }
  get carpet() { return this.std("room_carpet", { color: 0x7a6a40, roughness: 1 }); }
  get books() { return this.std("books", { color: 0x6b3424, roughness: 0.8 }); }
  get rope() { return this.std("rope", { color: 0xa08a5c, roughness: 1 }); }
  get bone() { return this.std("bone", { color: 0xd8cfb4, roughness: 0.7 }, true); }
  get rust() { return this.std("rust", { color: 0x8a5634, roughness: 0.8, metalness: 0.35 }, true); }
  get stone() { return this.std("stone", { color: 0x9a958a, roughness: 0.85 }, true); }
  get valveRed() { return this.std("valve", { color: 0xb3261a, roughness: 0.5, metalness: 0.4 }); }

  // --- Both halves ---
  get wood() { return this.std("wood", { color: 0x7a5634, roughness: 0.8 }); }
  get iron() { return this.std("iron", { color: 0x58605f, roughness: 0.5, metalness: 0.7 }); }
  get tar() { return this.std("tar", { color: 0x050403, roughness: 0.12, metalness: 0.2 }); }

  // --- Level 8 ---
  get rock() { return this.std("rock", { color: 0x7b6d5c, roughness: 0.95 }); }
  get wetRock() { return this.std("wet_rock", { color: 0x5a5048, roughness: 0.55 }); }
  get tent() { return this.std("tent", { color: 0x6b7a4c, roughness: 1, side: THREE.DoubleSide }); }
  get eggSac() { return this.std("egg_sac", { color: 0xe6dfc2, roughness: 0.6, emissive: 0x3a3420 }); }

  /** Unlit, glowing (lamps, bioluminescence). */
  glow(key: string, color: number, opacity = 1): THREE.MeshBasicMaterial {
    return this.mat(`glow_${key}`, () => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, toneMapped: false, fog: true }));
  }

  /** A canvas-textured standard material (signs, plates). */
  painted(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, extra: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
    return this.mat(key, () => {
      const t = this.tex(canvasTexture(w, h, draw));
      return new THREE.MeshStandardMaterial({ map: t, roughness: 0.8, ...extra });
    });
  }

  web(): THREE.MeshBasicMaterial {
    return this.mat("web", () => {
      const t = this.tex(canvasTexture(128, 128, (g) => {
        g.clearRect(0, 0, 128, 128);
        g.strokeStyle = "rgba(235,235,225,0.75)"; g.lineWidth = 1;
        for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * 64, 64 + Math.sin(a) * 64); g.stroke(); }
        for (let ring = 8; ring < 64; ring += 7) { g.beginPath(); g.arc(64, 64, ring, 0, Math.PI * 2); g.stroke(); }
      }, false));
      return new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    });
  }
}

/** Everything a builder needs: where geometry goes, what it's made of, and the map hooks. */
export interface DeepKit {
  batch: Batch;
  root: THREE.Group;
  mats: DeepMaterials;
  env: DeepBuildEnv;
  r: () => number;
  /** Registers something the world must dispose (a material, texture or geometry not in the batch). */
  own<T extends THREE.Material | THREE.Texture | THREE.BufferGeometry>(x: T): T;
}
