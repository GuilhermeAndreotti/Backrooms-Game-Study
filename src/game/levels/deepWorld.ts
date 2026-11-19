/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's geometry (plan: deepLayout.ts), built whole rather than per
 * cell — like Level 94 — and merged per material, so the whole ocean and every
 * cave costs a few dozen draw calls. DeepDirector adds `root` to the scene and
 * drives the moving parts through update()/set*().
 *
 * Seeded (`seed`) set dressing only: nothing here affects collision except the
 * obstacles registered for the camp's and room's furniture.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { DecorKit } from "../LevelDecor";
import type { DynamicLightSource } from "../LightPool";
import { createWaterMaterial } from "../Water";
import {
  CAVE_EXIT, CAVE_POOL_SURFACE, CAVE_Y, CHARGER_SPOT, DEEP_CELL, GALLERY_ROOF, HATCH, INSTRUMENTS, ISLANDS, ISLAND_FLOOR,
  LIGHT_GUIDES, NESTS, OCEAN, PIPE_RING, RADIO_SPOT, RING_PILLARS, ROAD_MARKERS, ROOM, ROOM_CEIL, ROOM_FLOOR,
  SEA_CEILING, SEA_SURFACE, SUMP, SUMP_GATE, SUMP_WHEEL_CAVE, SUMP_WHEEL_SEA, TAR_CELLS, VALVES, VALVE_Y,
  deepCellAt, forEachDeepCell, type DeepCell,
} from "./deepLayout";

export interface DeepBuildEnv {
  kit: DecorKit;
  seed: number;
  registerLight(gx: number, gz: number, x: number, y: number, z: number, color: number, intensity: number, distance: number, decay?: number): DynamicLightSource;
  addObstacle(gx: number, gz: number, x: number, z: number, radius: number): void;
}

const CS = DEEP_CELL;
const DIRS: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]];

/** Small deterministic PRNG for set dressing. */
function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How tall a cave cell's space is: the big chambers soar, the tubes are tight. */
function caveHeight(cell: DeepCell): number {
  switch (cell.kind) {
    case "hive": return 11;
    case "camp": return 6;
    case "pool": return 9;
    case "lane": return 4.6;
    case "gas": return 4;
    default: return 5.5;
  }
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  if (g) draw(g);
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Collects geometries per material (and per chunk, when given) and merges
 * each group into one mesh: few draw calls, and chunks the camera can't see
 * are frustum-culled.
 */
class Batch {
  private readonly lists = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
  /** The chunk later add()s go to until changed ("" = the whole level). */
  chunk = "";
  add(mat: THREE.Material, geo: THREE.BufferGeometry, m?: THREE.Matrix4) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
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
    for (const { mat, geos: list } of this.lists.values()) {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.matrixAutoUpdate = false;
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
function mat4(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return M.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(sx, sy, sz));
}

/** A box with its vertices nudged by `amp`: reads as rock instead of masonry. */
function rockBox(w: number, h: number, d: number, amp: number, r: () => number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  // Shared corners must move together, or the box tears open: displace by position.
  const moved = new Map<string, [number, number, number]>();
  for (let i = 0; i < pos.count; i++) {
    const k = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    let o = moved.get(k);
    if (!o) moved.set(k, (o = [(r() - 0.5) * amp, (r() - 0.5) * amp, (r() - 0.5) * amp]));
    pos.setXYZ(i, pos.getX(i) + o[0], pos.getY(i) + o[1], pos.getZ(i) + o[2]);
  }
  g.computeVertexNormals();
  return g;
}

interface Guide { sprite: THREE.Sprite; baseX: number; baseZ: number; y: number; phase: number; lure: boolean }
interface TarHand { obj: THREE.Object3D; baseY: number; phase: number }

export class DeepWorld {
  readonly root = new THREE.Group();
  private readonly env: DeepBuildEnv;
  private readonly owned: (THREE.Material | THREE.Texture | THREE.BufferGeometry)[] = [];
  private ladder: THREE.Object3D | null = null;
  private ladderCoil: THREE.Object3D | null = null;
  private gate: THREE.Object3D | null = null;
  private gateOpen = 0;
  private gateWant = false;
  private readonly valveWheels: THREE.Object3D[] = [];
  private readonly valveLamps: THREE.MeshBasicMaterial[] = [];
  private tideWater: THREE.Mesh | null = null;
  private radioLamp: THREE.MeshBasicMaterial | null = null;
  private readonly guides: Guide[] = [];
  private readonly hands: TarHand[] = [];
  private readonly instrumentGlow: THREE.MeshBasicMaterial[] = [];
  private readonly instrumentFlash: number[] = [];
  private clock = 0;

  constructor(env: DeepBuildEnv) {
    this.env = env;
    const r = rng(env.seed ^ 0x7e8a);
    const batch = new Batch();
    this.buildOcean(batch, r);
    this.buildRoom(batch);
    this.buildPipeRing(batch, r);
    this.buildIslands(batch, r);
    this.buildRemains(batch, r);
    batch.chunk = "";
    this.buildSump(batch, r);
    this.buildCaves(batch, r);
    this.buildCamp(batch);
    this.buildInstruments(batch);
    this.buildHive(batch, r);
    this.buildTar(batch, r);
    this.buildRoad(batch, r);
    this.buildExit(batch);
    batch.flush(this.root);
  }

  private own<T extends THREE.Material | THREE.Texture | THREE.BufferGeometry>(x: T): T {
    this.owned.push(x);
    return x;
  }

  // ---------------------------------------------------------------------
  // Materials
  // ---------------------------------------------------------------------

  private mat(key: string, make: () => THREE.Material): THREE.Material {
    return this.env.kit.mat(`deep_${key}`, make);
  }

  private get rock() { return this.mat("rock", () => new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.95 })); }
  private get wetRock() { return this.mat("wet_rock", () => new THREE.MeshStandardMaterial({ color: 0x2c2724, roughness: 0.55 })); }
  private get concrete() {
    return this.mat("concrete", () => {
      const tex = canvasTexture(256, 256, (g) => {
        g.fillStyle = "#6f6d66"; g.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? "30,30,28" : "160,158,150"},0.12)`; g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2); }
        g.strokeStyle = "rgba(25,25,22,0.5)"; g.lineWidth = 3; g.strokeRect(0, 0, 256, 256);
      });
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      this.env.kit.track(tex);
      return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, side: THREE.DoubleSide });
    });
  }
  /** The ocean floor is carpet: synthetic fibres, sodden and black. */
  private get seabed() {
    return this.mat("seabed", () => {
      const tex = canvasTexture(256, 256, (g) => {
        g.fillStyle = "#3a3324"; g.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? "20,18,12" : "92,82,58"},0.25)`; g.fillRect(Math.random() * 256, Math.random() * 256, 1, 2); }
      });
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(26, 26);
      this.env.kit.track(tex);
      return new THREE.MeshStandardMaterial({ map: tex, roughness: 1 });
    });
  }
  private get bone() { return this.mat("bone", () => new THREE.MeshStandardMaterial({ color: 0xbdb39a, roughness: 0.7 })); }
  private get rust() { return this.mat("rust", () => new THREE.MeshStandardMaterial({ color: 0x5a3b26, roughness: 0.8, metalness: 0.4 })); }
  private get iron() { return this.mat("iron", () => new THREE.MeshStandardMaterial({ color: 0x3d4245, roughness: 0.5, metalness: 0.75 })); }
  private get wood() { return this.mat("wood", () => new THREE.MeshStandardMaterial({ color: 0x5c4026, roughness: 0.8 })); }
  private get stone() { return this.mat("stone", () => new THREE.MeshStandardMaterial({ color: 0x77736a, roughness: 0.85 })); }
  private get tar() { return this.mat("tar", () => new THREE.MeshStandardMaterial({ color: 0x050403, roughness: 0.12, metalness: 0.2 })); }
  private get valveRed() { return this.mat("valve", () => new THREE.MeshStandardMaterial({ color: 0x8e1d14, roughness: 0.5, metalness: 0.5 })); }
  private glow(key: string, color: number, opacity = 1): THREE.MeshBasicMaterial {
    return this.mat(`glow_${key}`, () => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, toneMapped: false })) as THREE.MeshBasicMaterial;
  }

  // ---------------------------------------------------------------------
  // Level 7: the ocean
  // ---------------------------------------------------------------------

  private buildOcean(batch: Batch, r: () => number) {
    const x0 = OCEAN.x1 * CS, z0 = OCEAN.z1 * CS;
    const w = (OCEAN.x2 - OCEAN.x1 + 1) * CS, d = (OCEAN.z2 - OCEAN.z1 + 1) * CS;
    const cx = x0 + w / 2, cz = z0 + d / 2;

    // The surface, seen from above and below.
    const waterMat = this.own(createWaterMaterial("deep"));
    waterMat.side = THREE.DoubleSide;
    const water = new THREE.Mesh(this.own(new THREE.PlaneGeometry(w, d)), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(cx, SEA_SURFACE, cz);
    this.root.add(water);

    // The high concrete ceiling, slabbed, and the walls at the edge of sight.
    const ceilTex = (this.concrete as THREE.MeshStandardMaterial).map;
    if (ceilTex) ceilTex.repeat.set(w / 12, d / 12);
    batch.add(this.concrete, new THREE.PlaneGeometry(w + 40, d + 40), mat4(cx, SEA_CEILING, cz, Math.PI / 2));
    for (const [px, pz, ry, len] of [[cx, z0 - 0.5, 0, w], [cx, z0 + d + 0.5, Math.PI, w], [x0 - 0.5, cz, Math.PI / 2, d], [x0 + w + 0.5, cz, -Math.PI / 2, d]] as const) {
      batch.add(this.concrete, new THREE.PlaneGeometry(len + 2, SEA_CEILING + 45), mat4(px, (SEA_CEILING - 45) / 2, pz, 0, ry));
    }

    // The seabed: a height field over every ocean cell (the mountain, the trench to the sump, the abyss).
    const nx = OCEAN.x2 - OCEAN.x1 + 1, nz = OCEAN.z2 - OCEAN.z1 + 1;
    const geo = new THREE.PlaneGeometry(w, d, nx, nz);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute("position") as THREE.BufferAttribute;
    const height = (gx: number, gz: number): number | null => {
      const c = deepCellAt(gx, gz);
      if (!c) return null;
      if (c.kind === "tunnel") return c.ceil;
      if (c.kind === "island") return ISLAND_FLOOR - 1.2;
      if (c.kind === "room") return null;
      return c.floor;
    };
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i) + cx, vz = pos.getZ(i) + cz;
      const gx = Math.round(vx / CS), gz = Math.round(vz / CS);
      let sum = 0, n = 0;
      for (const [ox, oz] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const h = height(gx + ox, gz + oz);
        if (h !== null) { sum += h; n++; }
      }
      pos.setY(i, n ? sum / n + (r() - 0.5) * 0.35 : -30);
    }
    geo.computeVertexNormals();
    batch.add(this.seabed, geo, mat4(cx, 0, cz));
    geo.dispose();
  }

  private buildRoom(batch: Batch) {
    const x0 = ROOM.x1 * CS, z0 = ROOM.z1 * CS, x1 = (ROOM.x2 + 1) * CS, z1 = (ROOM.z2 + 1) * CS;
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const wallpaper = this.mat("wallpaper", () => {
      const tex = canvasTexture(128, 128, (g) => {
        g.fillStyle = "#b9a35f"; g.fillRect(0, 0, 128, 128);
        g.strokeStyle = "rgba(120,98,40,0.35)"; g.lineWidth = 2;
        for (let x = 0; x < 128; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 128); g.stroke(); }
      });
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(4, 1);
      this.env.kit.track(tex);
      return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, side: THREE.DoubleSide });
    });
    const carpet = this.mat("room_carpet", () => new THREE.MeshStandardMaterial({ color: 0x6a5a34, roughness: 1 }));
    const h = ROOM_CEIL - ROOM_FLOOR;
    // Floor, ceiling, and the concrete column it hangs on, all the way down.
    batch.add(carpet, new THREE.PlaneGeometry(w, d), mat4(cx, ROOM_FLOOR + 0.01, cz, -Math.PI / 2));
    batch.add(this.concrete, new THREE.PlaneGeometry(w, d), mat4(cx, ROOM_CEIL, cz, Math.PI / 2));
    batch.add(this.concrete, new THREE.BoxGeometry(w, ROOM_FLOOR + 40, d), mat4(cx, (ROOM_FLOOR - 40) / 2 - 0.02, cz));
    // Walls: north, east, west whole; the south wall has the doorway onto the drop.
    batch.add(wallpaper, new THREE.PlaneGeometry(w, h), mat4(cx, ROOM_FLOOR + h / 2, z0 + 0.02));
    batch.add(wallpaper, new THREE.PlaneGeometry(d, h), mat4(x0 + 0.02, ROOM_FLOOR + h / 2, cz, 0, Math.PI / 2));
    batch.add(wallpaper, new THREE.PlaneGeometry(d, h), mat4(x1 - 0.02, ROOM_FLOOR + h / 2, cz, 0, -Math.PI / 2));
    const doorX = (HATCH.gx + 0.5) * CS, doorW = 1.6;
    const side = (w - doorW) / 2;
    batch.add(wallpaper, new THREE.PlaneGeometry(side, h), mat4(x0 + side / 2, ROOM_FLOOR + h / 2, z1 - 0.02, 0, Math.PI));
    batch.add(wallpaper, new THREE.PlaneGeometry(side, h), mat4(x1 - side / 2, ROOM_FLOOR + h / 2, z1 - 0.02, 0, Math.PI));
    batch.add(wallpaper, new THREE.PlaneGeometry(doorW, h - 2.2), mat4(doorX, ROOM_FLOOR + 2.2 + (h - 2.2) / 2, z1 - 0.02, 0, Math.PI));
    // The door itself, swung open over the drop, and its frame.
    batch.add(this.wood, new THREE.BoxGeometry(0.1, 2.2, 0.12), mat4(doorX - doorW / 2, ROOM_FLOOR + 1.1, z1));
    batch.add(this.wood, new THREE.BoxGeometry(0.1, 2.2, 0.12), mat4(doorX + doorW / 2, ROOM_FLOOR + 1.1, z1));
    batch.add(this.wood, new THREE.BoxGeometry(doorW + 0.2, 0.1, 0.12), mat4(doorX, ROOM_FLOOR + 2.2, z1));
    batch.add(this.wood, new THREE.BoxGeometry(0.05, 2.1, doorW - 0.1), mat4(doorX + doorW / 2 + 0.05, ROOM_FLOOR + 1.08, z1 + doorW / 2, 0, 0.3));
    // The walls are real: posts of collision along every edge but the doorway.
    const post = (x: number, z: number) => this.env.addObstacle(Math.min(ROOM.x2, Math.max(ROOM.x1, Math.floor(x / CS))), Math.min(ROOM.z2, Math.max(ROOM.z1, Math.floor(z / CS))), x, z, 0.3);
    for (let x = x0 + 0.2; x <= x1 - 0.2; x += 0.5) {
      post(x, z0 + 0.05);
      if (Math.abs(x - doorX) > doorW / 2 - 0.1) post(x, z1 - 0.05);
    }
    for (let z = z0 + 0.2; z <= z1 - 0.2; z += 0.5) { post(x0 + 0.05, z); post(x1 - 0.05, z); }
    // Furniture: a bookcase of books nobody wrote, a coffee table, a single chair, the lamp.
    const bx = x0 + 0.5, bz = cz;
    batch.add(this.wood, new THREE.BoxGeometry(0.45, 2.0, 1.8), mat4(bx, ROOM_FLOOR + 1.0, bz));
    const books = this.mat("books", () => new THREE.MeshStandardMaterial({ color: 0x5b2a1e, roughness: 0.8 }));
    for (let shelf = 0; shelf < 4; shelf++) batch.add(books, new THREE.BoxGeometry(0.3, 0.32, 1.6), mat4(bx + 0.1, ROOM_FLOOR + 0.3 + shelf * 0.46, bz));
    this.env.addObstacle(ROOM.x1, ROOM.z1 + 1, bx, bz, 0.6);
    batch.add(this.wood, new THREE.BoxGeometry(1.1, 0.06, 0.7), mat4(cx + 1, ROOM_FLOOR + 0.45, cz - 1.5));
    for (const [ox, oz] of [[-0.5, -0.3], [0.5, -0.3], [-0.5, 0.3], [0.5, 0.3]]) batch.add(this.wood, new THREE.BoxGeometry(0.05, 0.45, 0.05), mat4(cx + 1 + ox, ROOM_FLOOR + 0.22, cz - 1.5 + oz));
    this.env.addObstacle(ROOM.x1 + 1, ROOM.z1, cx + 1, cz - 1.5, 0.55);
    batch.add(this.wood, new THREE.BoxGeometry(0.5, 0.06, 0.5), mat4(cx - 1.8, ROOM_FLOOR + 0.5, cz - 2.5));
    batch.add(this.wood, new THREE.BoxGeometry(0.5, 0.6, 0.06), mat4(cx - 1.8, ROOM_FLOOR + 0.8, cz - 2.75));
    // A puddle-deep pool over the carpet.
    const puddle = this.glow("puddle", 0x6f8a86, 0.28);
    batch.add(puddle, new THREE.PlaneGeometry(w - 0.4, d - 0.4), mat4(cx, ROOM_FLOOR + 0.04, cz, -Math.PI / 2));
    batch.add(this.glow("tube", 0xf4f1df), new THREE.BoxGeometry(1.2, 0.05, 0.15), mat4(cx, ROOM_CEIL - 0.04, cz));
    this.env.registerLight(ROOM.x1 + 1, ROOM.z1 + 1, cx, ROOM_CEIL - 0.3, cz, 0xf2ecd2, 2.2, 11, 1.4);

    // The rope ladder: hanging from the doorway to the water once let down; a coil by the door until then.
    const ladder = new THREE.Group();
    const rope = this.mat("rope", () => new THREE.MeshStandardMaterial({ color: 0x8a7650, roughness: 1 }));
    const drop = ROOM_FLOOR - SEA_SURFACE + 1.2;
    for (const s of [-0.28, 0.28]) {
      const line = new THREE.Mesh(this.own(new THREE.CylinderGeometry(0.025, 0.025, drop, 5)), rope);
      line.position.set(s, -drop / 2, 0);
      ladder.add(line);
    }
    for (let y = 0.3; y < drop; y += 0.35) {
      const rung = new THREE.Mesh(this.own(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 5)), this.wood);
      rung.rotation.z = Math.PI / 2;
      rung.position.y = -y;
      ladder.add(rung);
    }
    ladder.position.set(doorX, ROOM_FLOOR, z1 + 0.12);
    ladder.visible = false;
    this.root.add(ladder);
    this.ladder = ladder;
    const coil = new THREE.Mesh(this.own(new THREE.TorusGeometry(0.32, 0.12, 6, 14)), rope);
    coil.rotation.x = Math.PI / 2;
    coil.position.set(doorX + 1.3, ROOM_FLOOR + 0.12, z1 - 0.8);
    this.root.add(coil);
    this.ladderCoil = coil;
  }

  private buildPipeRing(batch: Batch, r: () => number) {
    const cx = (PIPE_RING.gx + 0.5) * CS, cz = (PIPE_RING.gz + 0.5) * CS;
    // The plinth and its stone disc.
    batch.add(this.stone, new THREE.CylinderGeometry(5.6, 7.5, 32, 18), mat4(cx, PIPE_RING.floor - 16, cz));
    batch.add(this.stone, new THREE.CylinderGeometry(5.8, 5.8, 0.25, 24), mat4(cx, PIPE_RING.floor - 0.1, cz));
    // The trapdoor in the floor.
    batch.add(this.wood, new THREE.BoxGeometry(1.5, 0.08, 1.5), mat4(cx, PIPE_RING.floor + 0.05, cz));
    batch.add(this.iron, new THREE.BoxGeometry(0.1, 0.1, 0.5), mat4(cx + 0.5, PIPE_RING.floor + 0.12, cz));
    // Pillars, and the giant pipes looping between them.
    for (const [ox, oz] of RING_PILLARS) {
      const px = cx + ox * CS, pz = cz + oz * CS;
      batch.add(this.stone, new THREE.CylinderGeometry(1.1, 1.3, 40, 10), mat4(px, -22, pz));
      this.env.addObstacle(PIPE_RING.gx + ox, PIPE_RING.gz + oz, px, pz, 1.25);
    }
    const ringR = 3 * CS;
    for (let k = 0; k < 3; k++) {
      const y = -3 - k * 5;
      batch.add(this.rust, new THREE.TorusGeometry(ringR, 0.9 - k * 0.15, 8, 40), mat4(cx, y, cz, Math.PI / 2));
    }
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + r() * 0.2;
      batch.add(this.rust, new THREE.CylinderGeometry(0.7, 0.7, 18, 8), mat4(cx + Math.cos(a) * ringR * 1.1, -12, cz + Math.sin(a) * ringR * 1.1, 0.25 * Math.cos(a), 0, 0.25 * Math.sin(a)));
    }
    // The valves, on the pillars facing in, each with a lamp (red: shut, green: turned).
    for (const [vx, vz] of VALVES) {
      const wx = (vx + 0.5) * CS, wz = (vz + 0.5) * CS;
      const toC = Math.atan2(cx - wx, cz - wz);
      const wheel = new THREE.Group();
      const rim = new THREE.Mesh(this.own(new THREE.TorusGeometry(0.42, 0.06, 6, 16)), this.valveRed);
      wheel.add(rim);
      for (let s = 0; s < 3; s++) {
        const spoke = new THREE.Mesh(this.own(new THREE.CylinderGeometry(0.03, 0.03, 0.84, 5)), this.valveRed);
        spoke.rotation.z = (s / 3) * Math.PI;
        wheel.add(spoke);
      }
      wheel.position.set(wx + Math.sin(toC) * 1.35, VALVE_Y, wz + Math.cos(toC) * 1.35);
      wheel.rotation.y = toC;
      this.root.add(wheel);
      this.valveWheels.push(wheel);
      const lamp = new THREE.MeshBasicMaterial({ color: 0xff3a22, toneMapped: false });
      this.own(lamp);
      const bulb = new THREE.Mesh(this.own(new THREE.SphereGeometry(0.1, 8, 6)), lamp);
      bulb.position.set(wheel.position.x, VALVE_Y + 0.75, wheel.position.z);
      this.root.add(bulb);
      this.valveLamps.push(lamp);
    }
  }

  private buildIslands(batch: Batch, r: () => number) {
    ISLANDS.forEach((isl, i) => {
      const cx = (isl.gx + 0.5) * CS, cz = (isl.gz + 0.5) * CS;
      const rad = (isl.r + 0.6) * CS;
      batch.add(this.wetRock, rockBox(rad * 2, 10, rad * 2, 2.2, r), mat4(cx, ISLAND_FLOOR - 5, cz, 0, r() * 3));
      batch.add(this.rock, new THREE.CylinderGeometry(rad * 0.92, rad, 0.4, 12), mat4(cx, ISLAND_FLOOR - 0.2, cz));
      if (i !== 0) return;
      // Fort Surrender: broken furniture lashed together with tar.
      for (let k = 0; k < 9; k++) {
        const a = (k / 9) * Math.PI * 2;
        batch.add(this.wood, new THREE.BoxGeometry(0.12, 1.6 + r() * 0.9, 0.5), mat4(cx + Math.cos(a) * 3.2, ISLAND_FLOOR + 0.9, cz + Math.sin(a) * 3.2, (r() - 0.5) * 0.4, a, (r() - 0.5) * 0.3));
        if (k % 2 === 0) batch.add(this.tar, new THREE.SphereGeometry(0.22, 6, 5), mat4(cx + Math.cos(a) * 3.2, ISLAND_FLOOR + 0.6 + r(), cz + Math.sin(a) * 3.2));
      }
      batch.add(this.wood, new THREE.BoxGeometry(3.4, 0.08, 2.6), mat4(cx, ISLAND_FLOOR + 2.1, cz, 0.18, 0.4, 0));
      batch.add(this.wood, new THREE.BoxGeometry(0.9, 0.5, 0.6), mat4(cx - 1, ISLAND_FLOOR + 0.25, cz + 0.6, 0, 0.3));
      this.env.addObstacle(isl.gx, isl.gz, cx - 1, cz + 0.6, 0.5);
    });
  }

  /** Bones, skeletons and rusted metal on the seabed, deeper = more of them. */
  private buildRemains(batch: Batch, r: () => number) {
    let placed = 0;
    forEachDeepCell((gx, gz, cell) => {
      if (cell.kind !== "sea" || cell.floor > -9) return;
      batch.chunk = `sea${gx >> 4},${gz >> 4}`;
      const chance = cell.floor < -20 ? 0.09 : 0.04;
      if (r() > chance || placed > 120) return;
      placed++;
      const x = (gx + r()) * CS, z = (gz + r()) * CS, y = cell.floor;
      const kind = r();
      if (kind < 0.45) this.humanoidSkeleton(batch, x, y, z, r() * 6.28, r);
      else if (kind < 0.6 && cell.floor < -16) this.fishSkeleton(batch, x, y, z, r() * 6.28, 2 + r() * 3);
      else if (kind < 0.85) for (let k = 0; k < 4; k++) batch.add(this.bone, new THREE.CylinderGeometry(0.04, 0.05, 0.4 + r() * 0.4, 5), mat4(x + (r() - 0.5) * 1.5, y + 0.05, z + (r() - 0.5) * 1.5, Math.PI / 2, r() * 6, 0));
      else batch.add(this.rust, rockBox(1.2 + r(), 0.3, 0.8 + r(), 0.3, r), mat4(x, y + 0.1, z, r() * 0.3, r() * 6, 0));
    });
  }

  /** A drowned humanoid: large jaw, long teeth, flipper feet (the wiki's Twilight skeletons). */
  private humanoidSkeleton(batch: Batch, x: number, y: number, z: number, yaw: number, r: () => number) {
    const g = new THREE.Group();
    const parts: [THREE.BufferGeometry, number, number, number, number, number, number][] = [
      [new THREE.SphereGeometry(0.16, 8, 6), 0, 0.12, 0.85, 0, 0, 0], // skull
      [new THREE.BoxGeometry(0.22, 0.06, 0.26), 0, 0.05, 1.05, 0.3, 0, 0], // the big jaw
      [new THREE.CylinderGeometry(0.03, 0.03, 0.7, 5), 0, 0.06, 0.4, Math.PI / 2, 0, 0], // spine
      [new THREE.CylinderGeometry(0.025, 0.025, 0.6, 5), 0.25, 0.05, 0.45, Math.PI / 2, 0, 0.5],
      [new THREE.CylinderGeometry(0.025, 0.025, 0.6, 5), -0.25, 0.05, 0.45, Math.PI / 2, 0, -0.5],
      [new THREE.CylinderGeometry(0.03, 0.03, 0.8, 5), 0.12, 0.05, -0.35, Math.PI / 2, 0, 0.1],
      [new THREE.CylinderGeometry(0.03, 0.03, 0.8, 5), -0.12, 0.05, -0.35, Math.PI / 2, 0, -0.1],
      [new THREE.BoxGeometry(0.22, 0.02, 0.32), 0.15, 0.02, -0.85, 0, 0.3, 0], // flipper feet
      [new THREE.BoxGeometry(0.22, 0.02, 0.32), -0.15, 0.02, -0.85, 0, -0.3, 0],
    ];
    for (let rib = 0; rib < 5; rib++) parts.push([new THREE.TorusGeometry(0.16, 0.012, 4, 10, Math.PI), 0, 0.06, 0.6 - rib * 0.08, Math.PI / 2, 0, 0]);
    const base = new THREE.Matrix4().compose(P.set(x, y + 0.02, z), Q.setFromEuler(E.set(0, yaw, (r() - 0.5) * 0.3)), S.set(1, 1, 1));
    for (const [geo, px, py, pz, rx2, ry2, rz2] of parts) {
      const local = new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx2, ry2, rz2)), new THREE.Vector3(1, 1, 1));
      batch.add(this.bone, geo, base.clone().multiply(local));
      geo.dispose();
    }
    void g;
  }

  /** A fish skeleton too large to have been a fish. */
  private fishSkeleton(batch: Batch, x: number, y: number, z: number, yaw: number, size: number) {
    const base = new THREE.Matrix4().compose(P.set(x, y + size * 0.15, z), Q.setFromEuler(E.set(0, yaw, 0.15)), S.set(size, size, size));
    const add = (geo: THREE.BufferGeometry, px: number, py: number, pz: number, rx2 = 0, ry2 = 0, rz2 = 0) => {
      const local = new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx2, ry2, rz2)), new THREE.Vector3(1, 1, 1));
      batch.add(this.bone, geo, base.clone().multiply(local));
      geo.dispose();
    };
    add(new THREE.CylinderGeometry(0.03, 0.02, 2.2, 5), 0, 0, 0, Math.PI / 2);
    add(new THREE.ConeGeometry(0.25, 0.5, 6), 0, 0, 1.25, Math.PI / 2);
    for (let k = 0; k < 9; k++) add(new THREE.TorusGeometry(0.28 - k * 0.022, 0.012, 4, 10, Math.PI), 0, 0, 0.8 - k * 0.18, 0, Math.PI / 2, 0);
  }

  private buildSump(batch: Batch, r: () => number) {
    const z0 = SUMP.gz * CS, z1 = (SUMP.gz + 1) * CS;
    const x0 = SUMP.x1 * CS, x1 = (SUMP.x2 + 1) * CS;
    const len = x1 - x0, mid = (x0 + x1) / 2;
    const h = SUMP.roof - SUMP.floor;
    batch.add(this.wetRock, rockBox(len, 0.8, CS, 0.3, r), mat4(mid, SUMP.floor - 0.4, (z0 + z1) / 2));
    batch.add(this.wetRock, rockBox(len, 1.2, CS + 1, 0.4, r), mat4(mid, SUMP.roof + 0.6, (z0 + z1) / 2));
    batch.add(this.wetRock, rockBox(len, h + 2, 0.8, 0.4, r), mat4(mid, (SUMP.floor + SUMP.roof) / 2, z0 - 0.4));
    batch.add(this.wetRock, rockBox(len, h + 2, 0.8, 0.4, r), mat4(mid, (SUMP.floor + SUMP.roof) / 2, z1 + 0.4));
    // Rock mass over the tunnel's ocean end, up to the mountain's flank.
    batch.add(this.wetRock, rockBox(3 * CS, 9, CS + 2, 1.2, r), mat4(x0 + 1.5 * CS, SUMP.roof + 4.5, (z0 + z1) / 2));
    // The gate: an iron grate across the tunnel that slides up into the roof.
    const gate = new THREE.Group();
    for (let k = -4; k <= 4; k++) {
      const bar = new THREE.Mesh(this.own(new THREE.CylinderGeometry(0.06, 0.06, h, 6)), this.iron);
      bar.position.set(0, h / 2, k * 0.42);
      gate.add(bar);
    }
    for (const y of [0.4, h / 2, h - 0.3]) {
      const rail = new THREE.Mesh(this.own(new THREE.BoxGeometry(0.1, 0.1, CS)), this.iron);
      rail.position.y = y;
      gate.add(rail);
    }
    gate.position.set((SUMP_GATE.gx + 0.5) * CS, SUMP.floor, (SUMP_GATE.gz + 0.5) * CS);
    this.root.add(gate);
    this.gate = gate;
    // Its two wheels.
    for (const wheel of [SUMP_WHEEL_SEA, SUMP_WHEEL_CAVE]) {
      const g = new THREE.Mesh(this.own(new THREE.TorusGeometry(0.4, 0.06, 6, 16)), this.valveRed);
      const wall = wheel === SUMP_WHEEL_SEA ? z0 + 0.1 : (SUMP_WHEEL_CAVE.gz) * CS + 0.1;
      g.position.set((wheel.gx + 0.5) * CS, wheel.y + 1.1, wall);
      this.root.add(g);
    }
  }

  // ---------------------------------------------------------------------
  // Level 8: the caves
  // ---------------------------------------------------------------------

  private buildCaves(batch: Batch, r: () => number) {
    const pool = this.own(createWaterMaterial("clear"));
    pool.side = THREE.DoubleSide;
    forEachDeepCell((gx, gz, cell) => {
      if (cell.half !== 8 || cell.kind === "tunnel") return;
      batch.chunk = `${gx >> 3},${gz >> 3}`;
      const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
      const top = CAVE_Y + caveHeight(cell);
      // Floor (stairs: a ramp; gallery: down in its trench).
      if (cell.stair) {
        const s = cell.stair;
        const rise = s.to - s.from;
        batch.add(this.rock, new THREE.BoxGeometry(CS, 0.4, Math.hypot(CS, rise)), mat4(x, (s.from + s.to) / 2 - 0.2, z, -Math.atan2(rise, CS) * s.dz, 0, 0));
      } else {
        batch.add(cell.kind === "pool" ? this.wetRock : this.rock, rockBox(CS, 0.6, CS, 0.18, r), mat4(x, cell.floor - 0.3, z));
      }
      // Roof: the gallery's low one, everywhere else the cave's.
      const roof = cell.kind === "gallery" ? cell.ceil : top;
      batch.add(this.rock, rockBox(CS, 0.8, CS, 0.6, r), mat4(x, roof + 0.4, z));
      // Walls toward the rock.
      for (const [dx, dz] of DIRS) {
        const n = deepCellAt(gx + dx, gz + dz);
        if (n && n.half === 8 && n.kind !== "tunnel") {
          // A gallery cell beside a taller one still needs the wall above its roof.
          const nTop = n.kind === "gallery" ? n.ceil : CAVE_Y + caveHeight(n);
          if (nTop < roof - 0.2) batch.add(this.rock, rockBox(CS, roof - nTop, 0.8, 0.5, r), mat4(x + dx * CS / 2, (roof + nTop) / 2, z + dz * CS / 2, 0, dx !== 0 ? Math.PI / 2 : 0));
          continue;
        }
        if (n && n.kind === "tunnel") {
          // The sump surfaces through the pool's west wall: leave its mouth open below the roof.
          batch.add(this.wetRock, rockBox(CS, top - SUMP.roof, 0.9, 0.5, r), mat4(x + dx * CS / 2, (top + SUMP.roof) / 2, z, 0, Math.PI / 2));
          continue;
        }
        const bottom = Math.min(cell.floor, cell.stair ? Math.min(cell.stair.from, cell.stair.to) : cell.floor) - 0.6;
        batch.add(this.rock, rockBox(CS, roof - bottom, 1.1, 0.7, r), mat4(x + dx * (CS / 2 + 0.3), (roof + bottom) / 2, z + dz * (CS / 2 + 0.3), 0, dx !== 0 ? Math.PI / 2 : 0));
      }
      if (cell.kind === "pool") batch.add(pool, new THREE.PlaneGeometry(CS, CS), mat4(x, CAVE_POOL_SURFACE, z, -Math.PI / 2));
      // Stalagspikes, growing every which way; more of them in the big chambers.
      const n = cell.kind === "hive" ? 3 : cell.kind === "camp" || cell.kind === "pool" ? 0 : 1;
      for (let k = 0; k < n; k++) {
        if (r() > 0.55) continue;
        const len = 0.6 + r() * (cell.kind === "hive" ? 3.5 : 1.6);
        const fromRoof = r() < 0.6;
        const px = x + (r() - 0.5) * CS * 0.8, pz = z + (r() - 0.5) * CS * 0.8;
        // Off the walking line: spikes at the cell edges, never mid-road.
        const ex = Math.sign(px - x) * Math.max(Math.abs(px - x), 1.3), ez = Math.sign(pz - z) * Math.max(Math.abs(pz - z), 1.3);
        const y = fromRoof ? roof - len / 2 : cell.floor + len / 2;
        batch.add(this.rock, new THREE.ConeGeometry(0.12 + r() * 0.2, len, 6), mat4(x + ex, y, z + ez, fromRoof ? Math.PI : 0, 0, (r() - 0.5) * 0.9));
      }
      // Glowing bacteria on the lane's walls and the stream down its middle.
      if (cell.kind === "lane") {
        batch.add(this.glow("stream", 0x29d8c9, 0.85), new THREE.PlaneGeometry(CS, 0.9), mat4(x, CAVE_Y + 0.03, z, -Math.PI / 2));
        for (let k = 0; k < 6; k++) batch.add(this.glow("bacteria", 0x6ff7d8), new THREE.SphereGeometry(0.04 + r() * 0.05, 5, 4), mat4(x + (r() - 0.5) * CS, CAVE_Y + 0.5 + r() * 3.5, z + (r() < 0.5 ? -1 : 1) * (CS * 1.5 - 0.6)));
      }
      if (cell.kind === "gas") {
        const haze = this.glow("gas", 0x8fb34a, 0.12);
        batch.add(haze, new THREE.PlaneGeometry(CS, 2.4), mat4(x, CAVE_Y + 1.2, z, 0, r() * 3));
      }
    });
    batch.chunk = "";
    // A few cold bioluminescent lights along the lane (pooled, like every lamp).
    for (const gx of [69, 73, 77, 81]) this.env.registerLight(gx, 24, (gx + 0.5) * CS, CAVE_Y + 1.2, 24.5 * CS, 0x3fe6d0, 1.4, 9, 1.6);
    // The tide: one water sheet over the gallery and its stairs, raised and lowered by the director.
    const tideGeo = this.own(new THREE.PlaneGeometry(3 * CS, 11 * CS));
    const tide = new THREE.Mesh(tideGeo, pool);
    tide.rotation.x = -Math.PI / 2;
    tide.position.set(79.5 * CS, CAVE_Y - 0.2, 47.5 * CS);
    this.root.add(tide);
    this.tideWater = tide;
  }

  private buildCamp(batch: Batch) {
    const cx = 64.5 * CS, cz = 10.5 * CS;
    const canvas = this.mat("tent", () => new THREE.MeshStandardMaterial({ color: 0x4f5a3a, roughness: 1, side: THREE.DoubleSide }));
    batch.add(canvas, new THREE.ConeGeometry(2.6, 2.6, 4), mat4(cx + 4, CAVE_Y + 1.3, cz + 1, 0, Math.PI / 4));
    this.env.addObstacle(66, 11, cx + 4, cz + 1, 1.8);
    for (const [ox, oz] of [[-3, 1.5], [-2.2, 2], [6, -1.4]]) {
      batch.add(this.wood, new THREE.BoxGeometry(0.8, 0.6, 0.6), mat4(cx + ox, CAVE_Y + 0.3, cz + oz));
      this.env.addObstacle(Math.floor((cx + ox) / CS), Math.floor((cz + oz) / CS), cx + ox, cz + oz, 0.5);
    }
    // The sign.
    const sign = this.mat("camp_sign", () => {
      const tex = canvasTexture(512, 128, (g) => {
        g.fillStyle = "#22301e"; g.fillRect(0, 0, 512, 128);
        g.fillStyle = "#e7e2c8"; g.font = "bold 46px Courier New, monospace"; g.textAlign = "center";
        g.fillText("HOLLOW NEST", 256, 58);
        g.font = "26px Courier New, monospace"; g.fillText("M.E.G. · 9ª ESTRADA", 256, 100);
      });
      this.env.kit.track(tex);
      return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 });
    });
    batch.add(sign, new THREE.PlaneGeometry(2.6, 0.65), mat4(cx, CAVE_Y + 3.4, 8 * CS + 0.6));
    // The field radio on its crate, and the charging bench.
    const rx = (RADIO_SPOT.gx + 0.5) * CS, rz = (RADIO_SPOT.gz + 0.5) * CS;
    batch.add(this.wood, new THREE.BoxGeometry(0.9, 0.8, 0.6), mat4(rx, CAVE_Y + 0.4, rz));
    batch.add(this.iron, new THREE.BoxGeometry(0.55, 0.35, 0.3), mat4(rx, CAVE_Y + 0.98, rz));
    batch.add(this.iron, new THREE.CylinderGeometry(0.01, 0.01, 0.9, 4), mat4(rx + 0.2, CAVE_Y + 1.6, rz, 0, 0, 0.15));
    this.env.addObstacle(RADIO_SPOT.gx, RADIO_SPOT.gz, rx, rz, 0.5);
    const lamp = new THREE.MeshBasicMaterial({ color: 0x551111, toneMapped: false });
    this.own(lamp);
    const bulb = new THREE.Mesh(this.own(new THREE.SphereGeometry(0.05, 6, 5)), lamp);
    bulb.position.set(rx - 0.18, CAVE_Y + 1.1, rz + 0.16);
    this.root.add(bulb);
    this.radioLamp = lamp;
    const hx = (CHARGER_SPOT.gx + 0.5) * CS, hz = (CHARGER_SPOT.gz + 0.5) * CS;
    batch.add(this.wood, new THREE.BoxGeometry(1.4, 0.75, 0.5), mat4(hx, CAVE_Y + 0.37, hz));
    for (let k = 0; k < 4; k++) batch.add(this.glow("charge", 0x7bff7b), new THREE.BoxGeometry(0.12, 0.05, 0.2), mat4(hx - 0.45 + k * 0.3, CAVE_Y + 0.78, hz));
    this.env.addObstacle(CHARGER_SPOT.gx, CHARGER_SPOT.gz, hx, hz, 0.6);
    // A lantern: the only warm light in Level 8.
    batch.add(this.glow("lantern", 0xffc77a), new THREE.SphereGeometry(0.12, 8, 6), mat4(cx, CAVE_Y + 2.2, cz));
    this.env.registerLight(64, 10, cx, CAVE_Y + 2.3, cz, 0xffb766, 2.4, 14, 1.3);
  }

  private buildInstruments(batch: Batch) {
    INSTRUMENTS.forEach((ins) => {
      const x = (ins.gx + 0.5) * CS, z = (ins.gz + 0.5) * CS;
      const glow = new THREE.MeshBasicMaterial({ color: 0x223344, toneMapped: false });
      this.own(glow);
      this.instrumentGlow.push(glow);
      this.instrumentFlash.push(0);
      switch (ins.kind) {
        case "chimes":
          for (let k = 0; k < 7; k++) batch.add(this.stone, new THREE.CylinderGeometry(0.05, 0.08, 0.8 + k * 0.25, 6), mat4(x - 0.9 + k * 0.3, CAVE_Y + 3.8 - (0.8 + k * 0.25) / 2, z));
          break;
        case "drum":
          batch.add(this.stone, new THREE.CylinderGeometry(0.8, 0.9, 0.7, 14), mat4(x, CAVE_Y + 0.35, z));
          break;
        case "pipe":
          for (let k = 0; k < 4; k++) batch.add(this.stone, new THREE.CylinderGeometry(0.16, 0.18, 1.4 + k * 0.6, 8), mat4(x - 0.5 + k * 0.33, CAVE_Y + (1.4 + k * 0.6) / 2, z));
          break;
        case "string":
          batch.add(this.stone, new THREE.BoxGeometry(0.2, 2.4, 1.6), mat4(x, CAVE_Y + 1.2, z));
          for (let k = 0; k < 6; k++) batch.add(this.bone, new THREE.CylinderGeometry(0.01, 0.01, 2, 3), mat4(x + 0.12, CAVE_Y + 1.2, z - 0.6 + k * 0.24));
          break;
      }
      const marker = new THREE.Mesh(this.own(new THREE.SphereGeometry(0.09, 6, 5)), glow);
      marker.position.set(x, CAVE_Y + 0.9, z + 0.9);
      this.root.add(marker);
      this.env.addObstacle(ins.gx, ins.gz, x, z, 0.8);
    });
  }

  private buildHive(batch: Batch, r: () => number) {
    const web = this.mat("web", () => {
      const tex = canvasTexture(128, 128, (g) => {
        g.clearRect(0, 0, 128, 128);
        g.strokeStyle = "rgba(230,230,220,0.7)"; g.lineWidth = 1;
        for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * 64, 64 + Math.sin(a) * 64); g.stroke(); }
        for (let ring = 8; ring < 64; ring += 7) { g.beginPath(); g.arc(64, 64, ring, 0, Math.PI * 2); g.stroke(); }
      }, false);
      this.env.kit.track(tex);
      return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    });
    const sac = this.mat("egg_sac", () => new THREE.MeshStandardMaterial({ color: 0xd8d2b8, roughness: 0.6 }));
    for (const [gx, gz] of NESTS) {
      const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
      for (let k = 0; k < 4; k++) batch.add(web, new THREE.PlaneGeometry(3, 3), mat4(x + (r() - 0.5) * 3, CAVE_Y + 2 + r() * 4, z + (r() - 0.5) * 3, r() * 3, r() * 3, 0));
      for (let k = 0; k < 6; k++) batch.add(sac, new THREE.SphereGeometry(0.18 + r() * 0.12, 7, 5), mat4(x + (r() - 0.5) * 1.6, CAVE_Y + 0.2, z + (r() - 0.5) * 1.6, 0, 0, 0, 1, 1.3, 1));
    }
    // Floating rocks, from pebbles to boulders, hanging in the chamber's air.
    for (let k = 0; k < 28; k++) {
      const x = (68 + r() * 22) * CS, z = (53 + r() * 15) * CS;
      const s = 0.3 + r() * r() * 2.4;
      batch.add(this.rock, new THREE.DodecahedronGeometry(s, 0), mat4(x, CAVE_Y + 3 + r() * 6, z, r() * 3, r() * 3, r() * 3));
    }
  }

  private buildTar(batch: Batch, r: () => number) {
    const handMat = this.tar;
    for (const [gx, gz] of TAR_CELLS) {
      const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
      batch.add(this.tar, new THREE.CylinderGeometry(1.7, 1.8, 0.1, 16), mat4(x, CAVE_Y + 0.03, z));
      // Hands of tar, reaching up and sinking back.
      for (let k = 0; k < 2; k++) {
        const hand = new THREE.Group();
        const arm = new THREE.Mesh(this.own(new THREE.CylinderGeometry(0.07, 0.1, 1.0, 6)), handMat);
        arm.position.y = 0.5;
        hand.add(arm);
        for (let f = 0; f < 4; f++) {
          const finger = new THREE.Mesh(this.own(new THREE.CylinderGeometry(0.018, 0.024, 0.22, 4)), handMat);
          finger.position.set(-0.06 + f * 0.04, 1.08, 0);
          finger.rotation.z = (f - 1.5) * 0.18;
          hand.add(finger);
        }
        const baseY = CAVE_Y - 0.9;
        hand.position.set(x + (r() - 0.5) * 2, baseY, z + (r() - 0.5) * 2);
        this.root.add(hand);
        this.hands.push({ obj: hand, baseY, phase: r() * 6.28 });
      }
    }
  }

  /** The 9th Road: numbered markers on the ceiling (some out of sequence) and the light guides. */
  private buildRoad(batch: Batch, r: () => number) {
    const numbers = ROAD_MARKERS.map((_, i) => i + 1);
    // Markers are known to be out of order: swap a couple, by seed.
    for (let k = 0; k < 2; k++) {
      const a = 2 + Math.floor(r() * (numbers.length - 4));
      [numbers[a], numbers[a + 1]] = [numbers[a + 1], numbers[a]];
    }
    ROAD_MARKERS.forEach(([gx, gz], i) => {
      const cell = deepCellAt(gx, gz);
      if (!cell) return;
      const n = numbers[i];
      const plate = this.mat(`marker_${n}`, () => {
        const tex = canvasTexture(128, 128, (g) => {
          g.fillStyle = "#d8cf9f"; g.fillRect(0, 0, 128, 128);
          g.strokeStyle = "#3a2a10"; g.lineWidth = 8; g.strokeRect(6, 6, 116, 116);
          g.fillStyle = "#3a2a10"; g.font = "bold 60px Courier New, monospace"; g.textAlign = "center"; g.textBaseline = "middle";
          g.fillText(String(n), 64, 58);
          g.font = "bold 18px Courier New, monospace"; g.fillText("9ª", 64, 104);
        });
        this.env.kit.track(tex);
        return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, emissive: 0x2a2410, side: THREE.DoubleSide });
      });
      const roof = cell.kind === "gallery" ? cell.ceil : CAVE_Y + caveHeight(cell);
      batch.add(plate, new THREE.PlaneGeometry(0.9, 0.9), mat4((gx + 0.5) * CS, roof - 0.05, (gz + 0.5) * CS, Math.PI / 2));
    });
    const guideTex = canvasTexture(64, 64, (g) => {
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.3, "rgba(190,255,240,0.6)"); grad.addColorStop(1, "rgba(120,255,220,0)");
      g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    });
    this.own(guideTex);
    for (const gd of LIGHT_GUIDES) {
      const m = new THREE.SpriteMaterial({ map: guideTex, color: gd.lure ? 0xfff2b0 : 0xb8fff0, transparent: true, depthWrite: false, toneMapped: false });
      this.own(m);
      const s = new THREE.Sprite(m);
      s.scale.setScalar(0.5);
      const x = (gd.gx + 0.5) * CS, z = (gd.gz + 0.5) * CS;
      s.position.set(x, CAVE_Y + 1.8, z);
      this.root.add(s);
      this.guides.push({ sprite: s, baseX: x, baseZ: z, y: CAVE_Y + 1.8, phase: r() * 6.28, lure: !!gd.lure });
    }
  }

  private buildExit(batch: Batch) {
    const x = (CAVE_EXIT.gx + 0.5) * CS, z = (CAVE_EXIT.gz + 0.5) * CS;
    // A plain wooden door in the rock at the road's end, light under it.
    batch.add(this.wood, new THREE.BoxGeometry(1.1, 2.1, 0.08), mat4(x, CAVE_Y + 1.05, z + CS / 2 - 0.2));
    batch.add(this.glow("exit_light", 0xffe1a8), new THREE.BoxGeometry(1.1, 0.03, 0.3), mat4(x, CAVE_Y + 0.02, z + CS / 2 - 0.35));
    this.env.registerLight(CAVE_EXIT.gx, CAVE_EXIT.gz, x, CAVE_Y + 1, z + 1, 0xffd9a0, 1.6, 8, 1.6);
  }

  // ---------------------------------------------------------------------
  // Moving parts
  // ---------------------------------------------------------------------

  setLadder(down: boolean) {
    if (this.ladder) this.ladder.visible = down;
    if (this.ladderCoil) this.ladderCoil.visible = !down;
  }

  setSumpOpen(open: boolean) { this.gateWant = open; }

  setValves(turned: ReadonlySet<number>) {
    this.valveLamps.forEach((lamp, i) => lamp.color.setHex(turned.has(i) ? 0x3dff8a : 0xff3a22));
  }

  setRadio(on: boolean) { this.radioLamp?.color.setHex(on ? 0x3dff6a : 0x551111); }

  /** World Y of the gallery's water (null: drained). */
  setTide(level: number | null) {
    if (!this.tideWater) return;
    this.tideWater.visible = level !== null;
    if (level !== null) this.tideWater.position.y = Math.min(level, GALLERY_ROOF - 0.02) + 0.01;
  }

  /** A rock instrument just rang: it glows for a moment. */
  flashInstrument(index: number) {
    if (index >= 0 && index < this.instrumentFlash.length) this.instrumentFlash[index] = 1;
  }

  /** Spins a valve wheel a little (it's being turned). */
  turnValve(index: number, delta: number) {
    const w = this.valveWheels[index];
    if (w) w.rotateZ(delta * 4);
  }

  update(delta: number) {
    this.clock += delta;
    // The gate slides up into the roof over two seconds.
    const want = this.gateWant ? 1 : 0;
    if (this.gate && this.gateOpen !== want) {
      this.gateOpen = Math.max(0, Math.min(1, this.gateOpen + Math.sign(want - this.gateOpen) * delta * 0.5));
      this.gate.position.y = SUMP.floor + this.gateOpen * (SUMP.roof - SUMP.floor - 0.2);
    }
    for (const g of this.guides) {
      const t = this.clock * 0.5 + g.phase;
      g.sprite.position.set(g.baseX + Math.sin(t) * (g.lure ? 2.2 : 1.2), g.y + Math.sin(t * 1.7) * 0.25, g.baseZ + Math.cos(t * 0.8) * (g.lure ? 1.6 : 0.8));
      (g.sprite.material as THREE.SpriteMaterial).opacity = 0.65 + 0.35 * Math.sin(t * 3);
    }
    for (const h of this.hands) {
      const s = Math.max(0, Math.sin(this.clock * 0.6 + h.phase));
      h.obj.position.y = h.baseY + s * 1.0;
      h.obj.rotation.z = Math.sin(this.clock * 1.3 + h.phase) * 0.25;
    }
    this.instrumentGlow.forEach((m, i) => {
      const f = this.instrumentFlash[i];
      if (f > 0) this.instrumentFlash[i] = Math.max(0, f - delta * 0.7);
      m.color.setRGB(0.13 + f * 0.6, 0.2 + f * 0.75, 0.27 + f * 0.7);
    });
  }

  dispose() {
    this.root.removeFromParent();
    for (const o of this.owned) o.dispose();
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.matrixAutoUpdate === false) mesh.geometry.dispose();
    });
    this.owned.length = 0;
  }
}
