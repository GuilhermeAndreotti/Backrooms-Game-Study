/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Level 7, "Thalassophobia": the ocean half's geometry (plan: deepLayout.ts).
 * An endless sea under a day sky (the sky itself is deepAtmosphere.ts'): the
 * surface runs out past the fog, the seabed falls away into the abyss beyond
 * the plan, and to the east a sheer underwater cliff — the mountain the caves
 * are in — with the sump bored through it, behind a locked gate. On a shelf
 * to the south-west, a drowned street of houses; one hides the gate's key.
 *
 * Builds into the shared batch; returns the parts that move.
 */

import * as THREE from "three";
import { createWaterMaterial } from "../Water";
import { mat4, matrix, rockBox, type DeepKit } from "./deepKit";
import { fbm3, makeNoise3 } from "./deepNoise";
import {
  ABYSS_FLOOR, DEEP_CELL, HATCH, HOUSES, HOUSE_CEIL, ISLANDS, ISLAND_FLOOR, OCEAN, PIPE_RING, RING_PILLARS, ROOM, ROOM_CEIL,
  ROOM_FLOOR, SEA_SURFACE, SHELF, SUMP, SUMP_GATE, SUMP_LOCK, VALVES, VALVE_Y,
  deepCellAt, deepKeyHouse, forEachDeepCell, type HouseDoor,
} from "./deepLayout";

const CS = DEEP_CELL;

export interface OceanParts {
  ladder: THREE.Object3D;
  ladderCoil: THREE.Object3D;
  valveWheels: THREE.Object3D[];
  valveLamps: THREE.MeshBasicMaterial[];
  gate: THREE.Object3D;
  /** The padlock on the gate (gone once it's unlocked). */
  padlock: THREE.Object3D;
  /** The gate's key, on a table in one of the drowned houses (gone once someone takes it). */
  key: THREE.Object3D;
}

export function buildOcean(k: DeepKit): OceanParts {
  buildSea(k);
  buildCliff(k);
  const room = buildRoom(k);
  const ring = buildPipeRing(k);
  buildIslands(k);
  buildSeaLife(k);
  buildRemains(k);
  const key = buildHouses(k);
  k.batch.chunk = "";
  const sump = buildSump(k);
  return { ...room, ...ring, ...sump, key };
}

/** The surface (far past the plan), the seabed height field, and the abyss floor beyond. */
function buildSea(k: DeepKit) {
  const { batch, mats, r } = k;
  const x0 = OCEAN.x1 * CS, z0 = OCEAN.z1 * CS;
  const w = (OCEAN.x2 - OCEAN.x1 + 1) * CS, d = (OCEAN.z2 - OCEAN.z1 + 1) * CS;
  const cx = x0 + w / 2, cz = z0 + d / 2;

  // One sheet of water, seen from above and below, out to the horizon.
  const water = new THREE.Mesh(k.own(new THREE.PlaneGeometry(1400, 1400)), k.own(createWaterMaterial("ocean")));
  water.rotation.x = -Math.PI / 2;
  water.position.set(cx, SEA_SURFACE, cz);
  water.renderOrder = 2;
  k.root.add(water);

  // The seabed over every ocean cell — the mountain, the shelf, the trench to the sump, the abyss — at
  // three samples a cell, smoothly interpolated between the plan's cell floors and roughened with noise
  // (not on the shelf's street or the ring's plinth, which are built flat).
  const noise = makeNoise3(k.env.seed ^ 0x5eab);
  const cellFloor = (gx: number, gz: number): number | null => {
    const c = deepCellAt(gx, gz);
    if (!c || c.half !== 7) return null;
    if (c.kind === "tunnel") return c.ceil;
    if (c.kind === "island") return -4; // under the island's own rock
    if (c.kind === "room") return null; // the room's column stands there
    return c.floor;
  };
  const floorAt = (x: number, z: number): number => {
    const fx = x / CS - 0.5, fz = z / CS - 0.5;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    let sum = 0, wsum = 0;
    for (const [ox, oz, w] of [[0, 0, (1 - tx) * (1 - tz)], [1, 0, tx * (1 - tz)], [0, 1, (1 - tx) * tz], [1, 1, tx * tz]] as const) {
      const h = cellFloor(ix + ox, iz + oz);
      if (h !== null && w > 0) { sum += h * w; wsum += w; }
    }
    const base = wsum > 0 ? sum / wsum : ABYSS_FLOOR;
    const gx = Math.floor(x / CS), gz = Math.floor(z / CS);
    const flat = (gx >= SHELF.x1 && gx <= SHELF.x2 && gz >= SHELF.z1 + 1 && gz <= SHELF.z2 - 1) || Math.hypot(gx - PIPE_RING.gx, gz - PIPE_RING.gz) < 2;
    const amp = flat ? 0.12 : base > -6 ? 0.6 : 2.2;
    return base + (fbm3(noise, x * 0.05, 0, z * 0.05, 3) - 0.5) * amp * 2;
  };
  const sub = 3;
  const nx = (OCEAN.x2 - OCEAN.x1 + 1) * sub, nz = (OCEAN.z2 - OCEAN.z1 + 1) * sub;
  const geo = new THREE.PlaneGeometry(w, d, nx, nz);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setY(i, floorAt(pos.getX(i) + cx, pos.getZ(i) + cz));
  geo.computeVertexNormals();
  batch.add(mats.seabed, geo, mat4(cx, 0, cz));
  // Past the plan the floor keeps going, a little lower, until the dark takes it.
  batch.add(mats.seabed, new THREE.PlaneGeometry(1400, 1400), mat4(cx, ABYSS_FLOOR - 1.9, cz, -Math.PI / 2));
}

/**
 * The mountain's flank: a sheer underwater cliff all along the plan's east
 * edge, its face pushed back into the rock by noise (never out over the water
 * you can swim in), its top a reef a couple of metres under the surface. A
 * hole in it where the sump goes in (the tunnel's own walls frame it).
 */
function buildCliff(k: DeepKit) {
  const { batch, mats } = k;
  const noise = makeNoise3(k.env.seed ^ 0xc1ff);
  const face = (OCEAN.x2 + 1) * CS; // the plan's east edge
  const top = SEA_SURFACE - 2.4, bottom = ABYSS_FLOOR - 4;
  const zA = -120, zB = 340, du = 2, dv = 1.5;
  const holeZ0 = SUMP.gz * CS - 0.4, holeZ1 = (SUMP.gz + 1) * CS + 0.4;
  const nu = Math.round((zB - zA) / du), nv = Math.ceil((top - bottom) / dv);
  const lip = 6; // rows bending back over the top
  const positions: number[] = [];
  const at = (u: number, v: number): [number, number, number] => {
    const z = zA + u * du;
    if (v <= nv) {
      const y = bottom + Math.min(v * dv, top - bottom);
      const dent = 0.3 + fbm3(noise, z * 0.07, y * 0.09, 0, 3) * 4.2 + Math.max(0, (y - top + 6) * 0.25);
      return [face + dent, y, z];
    }
    const t = v - nv;
    const y = top + Math.sin((t / lip) * Math.PI * 0.5) * 0.6 + (fbm3(noise, z * 0.1, 3.3, t) - 0.5) * 0.8;
    return [face + 1.5 + t * 2.4 + fbm3(noise, z * 0.07, top * 0.09, 0, 3) * 2.5, y, z];
  };
  for (let u = 0; u < nu; u++) {
    for (let v = 0; v < nv + lip; v++) {
      const zc = zA + (u + 0.5) * du, yc = bottom + (v + 0.5) * dv;
      if (v < nv && zc > holeZ0 && zc < holeZ1 && yc > SUMP.floor - 0.4 && yc < SUMP.roof + 0.4) continue;
      const p00 = at(u, v), p10 = at(u + 1, v), p01 = at(u, v + 1), p11 = at(u + 1, v + 1);
      positions.push(...p00, ...p10, ...p01, ...p10, ...p11, ...p01);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  batch.chunk = "cliff";
  batch.add(mats.seaRock, g);
  batch.chunk = "";
}

function buildRoom(k: DeepKit): Pick<OceanParts, "ladder" | "ladderCoil"> {
  const { batch, mats, env } = k;
  const x0 = ROOM.x1 * CS, z0 = ROOM.z1 * CS, x1 = (ROOM.x2 + 1) * CS, z1 = (ROOM.z2 + 1) * CS;
  const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const h = ROOM_CEIL - ROOM_FLOOR;
  const doorX = (HATCH.gx + 0.5) * CS, doorW = 1.6, doorH = 2.2;
  const side = (w - doorW) / 2;
  const wp = mats.wallpaper, con = mats.concrete;

  // Inside: carpet, ceiling, wallpaper (the south wall has the doorway onto the drop).
  batch.add(mats.carpet, new THREE.PlaneGeometry(w, d), mat4(cx, ROOM_FLOOR + 0.01, cz, -Math.PI / 2));
  batch.add(con, new THREE.PlaneGeometry(w, d), mat4(cx, ROOM_CEIL, cz, Math.PI / 2));
  batch.add(wp, new THREE.PlaneGeometry(w, h), mat4(cx, ROOM_FLOOR + h / 2, z0 + 0.02));
  batch.add(wp, new THREE.PlaneGeometry(d, h), mat4(x0 + 0.02, ROOM_FLOOR + h / 2, cz, 0, Math.PI / 2));
  batch.add(wp, new THREE.PlaneGeometry(d, h), mat4(x1 - 0.02, ROOM_FLOOR + h / 2, cz, 0, -Math.PI / 2));
  batch.add(wp, new THREE.PlaneGeometry(side, h), mat4(x0 + side / 2, ROOM_FLOOR + h / 2, z1 - 0.02, 0, Math.PI));
  batch.add(wp, new THREE.PlaneGeometry(side, h), mat4(x1 - side / 2, ROOM_FLOOR + h / 2, z1 - 0.02, 0, Math.PI));
  batch.add(wp, new THREE.PlaneGeometry(doorW, h - doorH), mat4(doorX, ROOM_FLOOR + doorH + (h - doorH) / 2, z1 - 0.02, 0, Math.PI));

  // Outside: a concrete shell, and the column it stands on, all the way down into the dark.
  const t = 0.25, oh = h + 0.55, oy = ROOM_FLOOR - 0.3 + oh / 2;
  batch.add(con, new THREE.PlaneGeometry(w + 2 * t, oh), mat4(cx, oy, z0 - t, 0, Math.PI));
  batch.add(con, new THREE.PlaneGeometry(d + 2 * t, oh), mat4(x0 - t, oy, cz, 0, -Math.PI / 2));
  batch.add(con, new THREE.PlaneGeometry(d + 2 * t, oh), mat4(x1 + t, oy, cz, 0, Math.PI / 2));
  const oside = side + t;
  batch.add(con, new THREE.PlaneGeometry(oside, oh), mat4(x0 - t + oside / 2, oy, z1 + t));
  batch.add(con, new THREE.PlaneGeometry(oside, oh), mat4(x1 + t - oside / 2, oy, z1 + t));
  const lintel = ROOM_CEIL + 0.25 - (ROOM_FLOOR + doorH);
  batch.add(con, new THREE.PlaneGeometry(doorW, lintel), mat4(doorX, ROOM_FLOOR + doorH + lintel / 2, z1 + t));
  batch.add(con, new THREE.PlaneGeometry(w + 2 * t, d + 2 * t), mat4(cx, ROOM_CEIL + 0.25, cz, -Math.PI / 2));
  batch.add(con, new THREE.BoxGeometry(w + 2 * t, ROOM_FLOOR - 0.3 + 44, d + 2 * t), mat4(cx, (ROOM_FLOOR - 0.3 - 44) / 2, cz));

  // The door frame (deep enough to close the gap between the walls) and the door, swung open over the drop.
  const fz = z1 + t / 2;
  batch.add(mats.wood, new THREE.BoxGeometry(0.12, doorH, t + 0.1), mat4(doorX - doorW / 2, ROOM_FLOOR + doorH / 2, fz));
  batch.add(mats.wood, new THREE.BoxGeometry(0.12, doorH, t + 0.1), mat4(doorX + doorW / 2, ROOM_FLOOR + doorH / 2, fz));
  batch.add(mats.wood, new THREE.BoxGeometry(doorW + 0.24, 0.12, t + 0.1), mat4(doorX, ROOM_FLOOR + doorH, fz));
  batch.add(mats.wood, new THREE.BoxGeometry(doorW + 0.1, 0.06, t + 0.1), mat4(doorX, ROOM_FLOOR + 0.03, fz));
  batch.add(mats.wood, new THREE.BoxGeometry(0.05, doorH - 0.1, doorW - 0.1), mat4(doorX + doorW / 2 + 0.05, ROOM_FLOOR + doorH / 2, z1 + t + doorW / 2, 0, 0.3));

  // The walls are real: posts of collision along every edge but the doorway.
  const post = (x: number, z: number) => env.addObstacle(Math.min(ROOM.x2, Math.max(ROOM.x1, Math.floor(x / CS))), Math.min(ROOM.z2, Math.max(ROOM.z1, Math.floor(z / CS))), x, z, 0.3);
  for (let x = x0 + 0.2; x <= x1 - 0.2; x += 0.5) {
    post(x, z0 + 0.05);
    if (Math.abs(x - doorX) > doorW / 2 - 0.1) post(x, z1 - 0.05);
  }
  for (let z = z0 + 0.2; z <= z1 - 0.2; z += 0.5) { post(x0 + 0.05, z); post(x1 - 0.05, z); }

  // Furniture: a bookcase of books nobody wrote, a coffee table, a single chair, a standing lamp.
  const bx = x0 + 0.5, bz = cz;
  batch.add(mats.wood, new THREE.BoxGeometry(0.45, 2.0, 1.8), mat4(bx, ROOM_FLOOR + 1.0, bz));
  for (let shelf = 0; shelf < 4; shelf++) batch.add(mats.books, new THREE.BoxGeometry(0.3, 0.32, 1.6), mat4(bx + 0.1, ROOM_FLOOR + 0.3 + shelf * 0.46, bz));
  env.addObstacle(ROOM.x1, ROOM.z1 + 1, bx, bz, 0.6);
  batch.add(mats.wood, new THREE.BoxGeometry(1.1, 0.06, 0.7), mat4(cx + 1, ROOM_FLOOR + 0.45, cz - 1.5));
  for (const [ox, oz] of [[-0.5, -0.3], [0.5, -0.3], [-0.5, 0.3], [0.5, 0.3]]) batch.add(mats.wood, new THREE.BoxGeometry(0.05, 0.45, 0.05), mat4(cx + 1 + ox, ROOM_FLOOR + 0.22, cz - 1.5 + oz));
  env.addObstacle(ROOM.x1 + 1, ROOM.z1, cx + 1, cz - 1.5, 0.55);
  batch.add(mats.wood, new THREE.BoxGeometry(0.5, 0.06, 0.5), mat4(cx - 1.8, ROOM_FLOOR + 0.5, cz - 2.5));
  batch.add(mats.wood, new THREE.BoxGeometry(0.5, 0.6, 0.06), mat4(cx - 1.8, ROOM_FLOOR + 0.8, cz - 2.75));
  const lampX = x1 - 0.7, lampZ = z0 + 0.7;
  batch.add(mats.iron, new THREE.CylinderGeometry(0.02, 0.02, 1.5, 5), mat4(lampX, ROOM_FLOOR + 0.75, lampZ));
  batch.add(mats.glow("lampshade", 0xffe6b0), new THREE.CylinderGeometry(0.16, 0.24, 0.28, 10, 1, true), mat4(lampX, ROOM_FLOOR + 1.55, lampZ));
  // A puddle-deep sheen of water over the carpet.
  batch.add(mats.glow("puddle", 0x9cc6c4, 0.14), new THREE.PlaneGeometry(w - 0.4, d - 0.4), mat4(cx, ROOM_FLOOR + 0.04, cz, -Math.PI / 2));
  batch.add(mats.glow("tube", 0xfffbea), new THREE.BoxGeometry(1.2, 0.05, 0.15), mat4(cx, ROOM_CEIL - 0.04, cz));
  env.registerLight(ROOM.x1 + 1, ROOM.z1 + 1, cx, ROOM_CEIL - 0.3, cz, 0xfff2d8, 2.6, 12, 1.2);

  // The rope ladder: hanging from the doorway to the water once let down; a coil by the door until then.
  const ladder = new THREE.Group();
  const drop = ROOM_FLOOR - SEA_SURFACE + 1.2;
  for (const s of [-0.28, 0.28]) {
    const line = new THREE.Mesh(k.own(new THREE.CylinderGeometry(0.025, 0.025, drop, 5)), mats.rope);
    line.position.set(s, -drop / 2, 0);
    ladder.add(line);
  }
  const rungGeo = k.own(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 5));
  for (let y = 0.3; y < drop; y += 0.35) {
    const rung = new THREE.Mesh(rungGeo, mats.wood);
    rung.rotation.z = Math.PI / 2;
    rung.position.y = -y;
    ladder.add(rung);
  }
  ladder.position.set(doorX, ROOM_FLOOR, z1 + t + 0.08);
  ladder.visible = false;
  k.root.add(ladder);
  const coil = new THREE.Mesh(k.own(new THREE.TorusGeometry(0.32, 0.12, 6, 14)), mats.rope);
  coil.rotation.x = Math.PI / 2;
  coil.position.set(doorX + 1.3, ROOM_FLOOR + 0.12, z1 - 0.8);
  k.root.add(coil);
  return { ladder, ladderCoil: coil };
}

function buildPipeRing(k: DeepKit): Pick<OceanParts, "valveWheels" | "valveLamps"> {
  const { batch, mats, env, r } = k;
  const cx = (PIPE_RING.gx + 0.5) * CS, cz = (PIPE_RING.gz + 0.5) * CS;
  // The plinth and its stone disc.
  batch.add(mats.stone, new THREE.CylinderGeometry(5.6, 7.5, 32, 18), mat4(cx, PIPE_RING.floor - 16, cz));
  batch.add(mats.stone, new THREE.CylinderGeometry(5.8, 5.8, 0.25, 24), mat4(cx, PIPE_RING.floor - 0.1, cz));
  // Pillars, and the giant pipes looping between them.
  for (const [ox, oz] of RING_PILLARS) {
    const px = cx + ox * CS, pz = cz + oz * CS;
    batch.add(mats.stone, new THREE.CylinderGeometry(1.1, 1.3, 40, 10), mat4(px, -22, pz));
    env.addObstacle(PIPE_RING.gx + ox, PIPE_RING.gz + oz, px, pz, 1.25);
  }
  const ringR = 3 * CS;
  for (let i = 0; i < 3; i++) batch.add(mats.rust, new THREE.TorusGeometry(ringR, 0.9 - i * 0.15, 8, 40), mat4(cx, -3 - i * 5, cz, Math.PI / 2));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + r() * 0.2;
    batch.add(mats.rust, new THREE.CylinderGeometry(0.7, 0.7, 18, 8), mat4(cx + Math.cos(a) * ringR * 1.1, -12, cz + Math.sin(a) * ringR * 1.1, 0.25 * Math.cos(a), 0, 0.25 * Math.sin(a)));
  }
  // The valves, on the pillars facing in, each with a lamp (red: shut, green: turned).
  const valveWheels: THREE.Object3D[] = [];
  const valveLamps: THREE.MeshBasicMaterial[] = [];
  const rimGeo = k.own(new THREE.TorusGeometry(0.42, 0.06, 6, 16));
  const spokeGeo = k.own(new THREE.CylinderGeometry(0.03, 0.03, 0.84, 5));
  const bulbGeo = k.own(new THREE.SphereGeometry(0.1, 8, 6));
  for (const [vx, vz] of VALVES) {
    const wx = (vx + 0.5) * CS, wz = (vz + 0.5) * CS;
    const toC = Math.atan2(cx - wx, cz - wz);
    const wheel = new THREE.Group();
    wheel.add(new THREE.Mesh(rimGeo, mats.valveRed));
    for (let s = 0; s < 3; s++) {
      const spoke = new THREE.Mesh(spokeGeo, mats.valveRed);
      spoke.rotation.z = (s / 3) * Math.PI;
      wheel.add(spoke);
    }
    wheel.position.set(wx + Math.sin(toC) * 1.35, VALVE_Y, wz + Math.cos(toC) * 1.35);
    wheel.rotation.y = toC;
    k.root.add(wheel);
    valveWheels.push(wheel);
    const lamp = k.own(new THREE.MeshBasicMaterial({ color: 0xff3a22, toneMapped: false }));
    const bulb = new THREE.Mesh(bulbGeo, lamp);
    bulb.position.set(wheel.position.x, VALVE_Y + 0.75, wheel.position.z);
    k.root.add(bulb);
    valveLamps.push(lamp);
  }
  return { valveWheels, valveLamps };
}

/**
 * A radial mesh around (cx, cz): `rings` from the centre out, each at a radius
 * and height, the radius wobbling with the angle (the same wobble for every
 * ring, so the island's outline is one shape from the beach down).
 */
function ringMesh(cx: number, cz: number, rings: { rad: number; y: number; jitter?: number }[], wobble: (a: number) => number, noise: (x: number, y: number, z: number) => number): THREE.BufferGeometry {
  const N = 48;
  const positions: number[] = [];
  const point = (ri: number, ai: number): [number, number, number] => {
    const ring = rings[ri];
    const a = (ai / N) * Math.PI * 2;
    const rad = ring.rad * wobble(a);
    const x = cx + Math.cos(a) * rad, z = cz + Math.sin(a) * rad;
    const j = ring.jitter ?? 0;
    return [x + (noise(x * 0.3, ring.y * 0.3, z * 0.3) - 0.5) * j, ring.y + (noise(x * 0.4, 7.1, z * 0.4) - 0.5) * j * 0.5, z + (noise(z * 0.3, ring.y * 0.3, x * 0.3) - 0.5) * j];
  };
  for (let ri = 0; ri < rings.length - 1; ri++) {
    for (let ai = 0; ai < N; ai++) {
      const a0 = point(ri, ai), a1 = point(ri, ai + 1), b0 = point(ri + 1, ai), b1 = point(ri + 1, ai + 1);
      // Outward and down: wound so the faces look up and out.
      positions.push(...a0, ...a1, ...b0, ...a1, ...b1, ...b0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * The islands: a flat crown of sand where the plan lets you stand, a short
 * beach into the water, then a rock flank plunging to the seabed. Their
 * outline wobbles; the crown always covers the island's cells.
 */
function buildIslands(k: DeepKit) {
  const { batch, mats, env, r } = k;
  const noise = makeNoise3(env.seed ^ 0x15a7);
  ISLANDS.forEach((isl, i) => {
    batch.chunk = `isl${isl.gx >> 4},${isl.gz >> 4}`;
    const cx = (isl.gx + 0.5) * CS, cz = (isl.gz + 0.5) * CS;
    const R = (isl.r + 0.55) * CS;
    const phase = r() * 10;
    const wobble = (a: number) => 0.94 + noise(Math.cos(a) * 1.6 + phase, Math.sin(a) * 1.6, 3.1) * 0.16;
    const f = ISLAND_FLOOR;
    batch.add(mats.sand, ringMesh(cx, cz, [
      { rad: 0.001, y: f }, { rad: R * 0.35, y: f }, { rad: R * 0.7, y: f }, { rad: R * 0.92, y: f - 0.02 },
      { rad: R * 1.0, y: f - 0.35 }, { rad: R * 1.08, y: f - 0.9 }, { rad: R * 1.15, y: f - 1.7 },
    ], wobble, noise));
    batch.add(mats.islandRock, ringMesh(cx, cz, [
      { rad: R * 1.12, y: f - 1.3, jitter: 0.4 }, { rad: R * 1.22, y: -3.5, jitter: 1.4 }, { rad: R * 1.3, y: -8, jitter: 2.2 },
      { rad: R * 1.42, y: -16, jitter: 2.6 }, { rad: R * 1.55, y: -28, jitter: 3 }, { rad: R * 1.65, y: ABYSS_FLOOR - 3, jitter: 3 },
    ], wobble, noise));
    // Boulders on the crown and at the waterline.
    for (let b = 0; b < 4 + isl.r * 3; b++) {
      const a = r() * Math.PI * 2, d = R * (b < 2 ? 0.45 : 0.85 + r() * 0.25);
      const s = (b < 2 ? 0.9 : 0.5) + r() * 0.8;
      const bx = cx + Math.cos(a) * d, bz = cz + Math.sin(a) * d;
      batch.add(mats.islandRock, boulder(s, noise, r), mat4(bx, f - 0.2 + s * 0.2, bz, 0, r() * 6, 0, 1, 0.7, 1));
      if (b < 2) env.addObstacle(Math.floor(bx / CS), Math.floor(bz / CS), bx, bz, s * 0.8);
    }
    if (isl.r >= 2) batch.add(mats.grass, rockBox(3.4, 0.25, 3.0, 0.3, r, true), mat4(cx - 0.6, f + 0.02, cz + 0.8, 0, r() * 3));
    if (i !== 0) return;
    // Fort Surrender: broken furniture lashed together with tar.
    for (let p = 0; p < 9; p++) {
      const a = (p / 9) * Math.PI * 2;
      batch.add(mats.wood, new THREE.BoxGeometry(0.12, 1.6 + r() * 0.9, 0.5), mat4(cx + Math.cos(a) * 3.2, f + 0.9, cz + Math.sin(a) * 3.2, (r() - 0.5) * 0.4, a, (r() - 0.5) * 0.3));
      if (p % 2 === 0) batch.add(mats.tar, new THREE.SphereGeometry(0.22, 6, 5), mat4(cx + Math.cos(a) * 3.2, f + 0.6 + r(), cz + Math.sin(a) * 3.2));
    }
    batch.add(mats.wood, new THREE.BoxGeometry(3.4, 0.08, 2.6), mat4(cx, f + 2.1, cz, 0.18, 0.4, 0));
    batch.add(mats.wood, new THREE.BoxGeometry(0.9, 0.5, 0.6), mat4(cx - 1, f + 0.25, cz + 0.6, 0, 0.3));
    env.addObstacle(isl.gx, isl.gz, cx - 1, cz + 0.6, 0.5);
  });
}

/** A rounded, lumpy boulder of radius ~s. */
function boulder(s: number, noise: (x: number, y: number, z: number) => number, r: () => number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(s, 1);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const o = r() * 50;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = noise(v.x * 1.3 / s + o, v.y * 1.3 / s, v.z * 1.3 / s);
    v.multiplyScalar(0.75 + n * 0.5);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Kelp on the shallower seabed (the mountain's top, the shelf, the plinth), and boulders strewn everywhere. */
function buildSeaLife(k: DeepKit) {
  const { batch, mats, r } = k;
  const noise = makeNoise3(k.env.seed ^ 0x6e1f);
  let kelp = 0, rocks = 0;
  forEachDeepCell((gx, gz, cell) => {
    if (cell.half !== 7 || (cell.kind !== "sea" && cell.kind !== "platform")) return;
    batch.chunk = `life${gx >> 3},${gz >> 3}`;
    const shallow = cell.floor > -15;
    if (shallow && kelp < 420 && r() < 0.55) {
      for (let b = 0; b < 3 + Math.floor(r() * 4); b++) {
        const x = (gx + r()) * CS, z = (gz + r()) * CS;
        const h = 3 + r() * Math.min(9, -cell.floor - 2);
        const blade = new THREE.PlaneGeometry(0.32 + r() * 0.2, h, 1, 8);
        const pos = blade.getAttribute("position") as THREE.BufferAttribute;
        const tw = r() * 2;
        for (let i = 0; i < pos.count; i++) {
          const y = pos.getY(i) + h / 2, t = y / h;
          // A gentle curl up the blade, and a taper.
          pos.setX(i, pos.getX(i) * (1 - t * 0.5) + Math.sin(t * 3 + tw) * 0.25);
          pos.setZ(i, Math.cos(t * 2.5 + tw) * 0.2);
          pos.setY(i, y);
        }
        blade.computeVertexNormals();
        batch.add(mats.kelp, blade, mat4(x, cell.floor - 0.1, z, 0, r() * 6, 0));
        kelp++;
      }
    }
    if (rocks < 160 && r() < (shallow ? 0.16 : 0.07)) {
      const s = 0.6 + r() * r() * 2.6;
      batch.add(mats.seaRock, boulder(s, noise, r), mat4((gx + 0.2 + r() * 0.6) * CS, cell.floor + s * 0.15, (gz + 0.2 + r() * 0.6) * CS, r(), r() * 6, r(), 1, 0.65, 1));
      rocks++;
    }
  });
  batch.chunk = "";
}

/** Bones, skeletons and rusted metal on the seabed — deeper, more of them. */
function buildRemains(k: DeepKit) {
  const { batch, mats, r } = k;
  let placed = 0;
  forEachDeepCell((gx, gz, cell) => {
    if (cell.kind !== "sea" || cell.floor > -9) return;
    batch.chunk = `sea${gx >> 4},${gz >> 4}`;
    const chance = cell.floor < -20 ? 0.09 : 0.04;
    if (r() > chance || placed > 120) return;
    placed++;
    const x = (gx + r()) * CS, z = (gz + r()) * CS, y = cell.floor;
    const kind = r();
    if (kind < 0.45) humanoidSkeleton(k, x, y, z, r() * 6.28);
    else if (kind < 0.6 && cell.floor < -16) fishSkeleton(k, x, y, z, r() * 6.28, 2 + r() * 3);
    else if (kind < 0.85) for (let b = 0; b < 4; b++) batch.add(mats.bone, new THREE.CylinderGeometry(0.04, 0.05, 0.4 + r() * 0.4, 5), mat4(x + (r() - 0.5) * 1.5, y + 0.05, z + (r() - 0.5) * 1.5, Math.PI / 2, r() * 6, 0));
    else batch.add(mats.rust, rockBox(1.2 + r(), 0.3, 0.8 + r(), 0.3, r), mat4(x, y + 0.1, z, r() * 0.3, r() * 6, 0));
  });
}

/** A drowned humanoid: large jaw, long teeth, flipper feet (the wiki's Twilight skeletons). */
function humanoidSkeleton(k: DeepKit, x: number, y: number, z: number, yaw: number) {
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
  const base = matrix(x, y + 0.02, z, 0, yaw, (k.r() - 0.5) * 0.3);
  for (const [geo, px, py, pz, rx, ry, rz] of parts) k.batch.add(k.mats.bone, geo, base.clone().multiply(matrix(px, py, pz, rx, ry, rz)));
}

/** A fish skeleton too large to have been a fish. */
function fishSkeleton(k: DeepKit, x: number, y: number, z: number, yaw: number, size: number) {
  const base = matrix(x, y + size * 0.15, z, 0, yaw, 0.15, size);
  const add = (geo: THREE.BufferGeometry, px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0) => k.batch.add(k.mats.bone, geo, base.clone().multiply(matrix(px, py, pz, rx, ry, rz)));
  add(new THREE.CylinderGeometry(0.03, 0.02, 2.2, 5), 0, 0, 0, Math.PI / 2);
  add(new THREE.ConeGeometry(0.25, 0.5, 6), 0, 0, 1.25, Math.PI / 2);
  for (let v = 0; v < 9; v++) add(new THREE.TorusGeometry(0.28 - v * 0.022, 0.012, 4, 10, Math.PI), 0, 0, 0.8 - v * 0.18, 0, Math.PI / 2, 0);
}

/**
 * The drowned street: two rows of one-room houses facing each other across it,
 * lamp posts and a sunken car. Each house has a low roof, a doorway, and what
 * was left inside; one has the key on its table. Returns the key.
 */
function buildHouses(k: DeepKit): THREE.Object3D {
  const { batch, mats, env, r } = k;
  const f = SHELF.floor, h = HOUSE_CEIL - f;
  const keyAt = deepKeyHouse(env.seed);
  let key: THREE.Object3D | null = null;
  const siding = [mats.siding(0x8fa39a), mats.siding(0xb39c86), mats.siding(0x8f8aa6)];
  batch.chunk = "houses";
  HOUSES.forEach((house, i) => {
    const x0 = house.gx * CS, z0 = house.gz * CS, cx = x0 + CS / 2, cz = z0 + CS / 2;
    const wall = siding[i % siding.length];
    // Floorboards, ceiling, and a gable roof over it.
    batch.add(mats.drownedWood, new THREE.BoxGeometry(CS - 0.1, 0.1, CS - 0.1), mat4(cx, f + 0.05, cz));
    batch.add(wall, new THREE.BoxGeometry(CS, 0.2, CS), mat4(cx, HOUSE_CEIL + 0.1, cz));
    const ridgeAlongX = house.door === "n" || house.door === "s";
    for (const s of [-1, 1]) {
      const slope = 0.62;
      const m = ridgeAlongX ? mat4(cx, HOUSE_CEIL + 0.85, cz + s * 1.05, s * slope, 0, 0) : mat4(cx + s * 1.05, HOUSE_CEIL + 0.85, cz, 0, 0, -s * slope);
      batch.add(mats.roof, ridgeAlongX ? new THREE.BoxGeometry(CS + 0.5, 0.12, 2.6) : new THREE.BoxGeometry(2.6, 0.12, CS + 0.5), m);
    }
    // Walls (0.2 m, inside the cell's edges), one with the doorway.
    const sides: { side: HouseDoor; x: number; z: number; ry: number }[] = [
      { side: "n", x: cx, z: z0 + 0.1, ry: 0 }, { side: "s", x: cx, z: z0 + CS - 0.1, ry: 0 },
      { side: "w", x: x0 + 0.1, z: cz, ry: Math.PI / 2 }, { side: "e", x: x0 + CS - 0.1, z: cz, ry: Math.PI / 2 },
    ];
    const doorW = 1.5, doorH = 2.5;
    for (const sd of sides) {
      const along = (o: number) => (sd.ry === 0 ? [sd.x + o, sd.z] : [sd.x, sd.z + o]) as [number, number];
      if (sd.side !== house.door) {
        batch.add(wall, new THREE.BoxGeometry(CS, h, 0.2), mat4(sd.x, f + h / 2, sd.z, 0, sd.ry));
        // A window, its glass long gone: a dark frame.
        const [wx, wz] = along(0);
        batch.add(mats.drownedWood, new THREE.BoxGeometry(1.0, 0.8, 0.26), mat4(wx, f + 1.7, wz, 0, sd.ry));
      } else {
        const side = (CS - doorW) / 2;
        for (const s of [-1, 1]) {
          const [wx, wz] = along(s * (doorW / 2 + side / 2));
          batch.add(wall, new THREE.BoxGeometry(side, h, 0.2), mat4(wx, f + h / 2, wz, 0, sd.ry));
          const [jx, jz] = along(s * (doorW / 2 + 0.05));
          batch.add(mats.drownedWood, new THREE.BoxGeometry(0.1, doorH, 0.28), mat4(jx, f + doorH / 2, jz, 0, sd.ry));
        }
        const [lx, lz] = along(0);
        batch.add(wall, new THREE.BoxGeometry(doorW, h - doorH, 0.2), mat4(lx, f + doorH + (h - doorH) / 2, lz, 0, sd.ry));
        // The door itself, fallen in.
        batch.add(mats.drownedWood, new THREE.BoxGeometry(doorW - 0.1, 0.06, doorH - 0.2), mat4(lx + (sd.ry === 0 ? 0 : 0.9 * (house.door === "w" ? 1 : -1)), f + 0.15, lz + (sd.ry === 0 ? 0.9 * (house.door === "n" ? 1 : -1) : 0), 0.08, sd.ry, 0));
      }
      // Collision along the wall, leaving the doorway.
      for (let o = -CS / 2 + 0.2; o <= CS / 2 - 0.2; o += 0.5) {
        if (sd.side === house.door && Math.abs(o) < doorW / 2) continue;
        const [px, pz] = along(o);
        env.addObstacle(house.gx, house.gz, px, pz, 0.22);
      }
    }
    // What was left inside: a table, a chair, a toppled shelf, a bed frame (some of it).
    const inward = { n: [0, 1], s: [0, -1], w: [1, 0], e: [-1, 0] }[house.door];
    const tx = cx - inward[0] * 0.9, tz = cz - inward[1] * 0.9;
    batch.add(mats.drownedWood, new THREE.BoxGeometry(1.1, 0.06, 0.8), mat4(tx, f + 0.78, tz, 0, r() * 0.4));
    for (const [ox, oz] of [[-0.45, -0.3], [0.45, -0.3], [-0.45, 0.3], [0.45, 0.3]]) batch.add(mats.drownedWood, new THREE.BoxGeometry(0.06, 0.76, 0.06), mat4(tx + ox, f + 0.38, tz + oz));
    env.addObstacle(house.gx, house.gz, tx, tz, 0.45);
    if (r() < 0.7) batch.add(mats.drownedWood, new THREE.BoxGeometry(0.45, 0.06, 0.45), mat4(tx + 1.0, f + 0.45, tz + 0.3, 0.3, r() * 3, 1.2));
    if (r() < 0.6) batch.add(mats.drownedWood, new THREE.BoxGeometry(0.4, 1.6, 1.0), mat4(cx + inward[1] * 1.3, f + 0.25, cz + inward[0] * 1.3, Math.PI / 2 - 0.15, 0, 0));
    if (r() < 0.5) batch.add(mats.rust, new THREE.BoxGeometry(1.9, 0.35, 0.95), mat4(cx - inward[1] * 1.2, f + 0.2, cz - inward[0] * 1.2));
    if (i === keyAt) {
      // The key: brass, glinting on the table. Its glow is what you look for through the doorways.
      const g = new THREE.Group();
      const brass = mats.glow("key", 0xffd36a);
      const ring = new THREE.Mesh(k.own(new THREE.TorusGeometry(0.07, 0.022, 6, 14)), brass);
      ring.rotation.x = Math.PI / 2;
      g.add(ring);
      const shaft = new THREE.Mesh(k.own(new THREE.BoxGeometry(0.26, 0.03, 0.03)), brass);
      shaft.position.x = 0.19;
      g.add(shaft);
      for (const bx of [0.27, 0.31]) {
        const bit = new THREE.Mesh(k.own(new THREE.BoxGeometry(0.025, 0.03, 0.07)), brass);
        bit.position.set(bx, 0, 0.04);
        g.add(bit);
      }
      const halo = new THREE.Mesh(k.own(new THREE.SphereGeometry(0.28, 10, 8)), k.own(new THREE.MeshBasicMaterial({ color: 0xffd36a, transparent: true, opacity: 0.18, depthWrite: false, toneMapped: false })));
      halo.position.x = 0.12;
      g.add(halo);
      g.position.set(tx, f + 0.84, tz);
      g.rotation.y = r() * 6;
      k.root.add(g);
      key = g;
    }
  });
  // The street: lamp posts down the middle, a car on its side.
  const sz = (HOUSES[0].gz + HOUSES[3].gz + 1) / 2 * CS;
  for (let x = (SHELF.x1 + 2) * CS; x < (SHELF.x2 - 1) * CS; x += 10) {
    const lean = (r() - 0.5) * 0.3;
    batch.add(mats.rust, new THREE.CylinderGeometry(0.07, 0.09, 4.2, 6), mat4(x, SHELF.floor + 2.1, sz + (r() - 0.5), lean, 0, lean));
    batch.add(mats.rust, new THREE.BoxGeometry(0.5, 0.25, 0.3), mat4(x, SHELF.floor + 4.2, sz, lean, 0, lean));
  }
  const carX = (SHELF.x1 + 7.3) * CS;
  batch.add(mats.rust, new THREE.BoxGeometry(3.8, 1.2, 1.7), mat4(carX, SHELF.floor + 0.85, sz + 1.2, 0, 0.4, Math.PI / 2 - 0.1));
  batch.add(mats.rust, new THREE.BoxGeometry(2.0, 0.9, 1.5), mat4(carX - 0.6, SHELF.floor + 1.7, sz + 1.0, 0, 0.4, Math.PI / 2 - 0.1));
  return key ?? new THREE.Group();
}

/** The flooded sump from the mountain's flank to the caves' pool, its gate, and the gate's lock. */
function buildSump(k: DeepKit): Pick<OceanParts, "gate" | "padlock"> {
  const { batch, mats, r } = k;
  const z0 = SUMP.gz * CS, z1 = (SUMP.gz + 1) * CS;
  // The sea's end of it: past the cell where the caves' rock shell takes over (deepCaveMesh.ts), with a little overlap.
  const x0 = SUMP.x1 * CS, x1 = 55 * CS + 1.5;
  const len = x1 - x0, mid = (x0 + x1) / 2, zc = (z0 + z1) / 2;
  const h = SUMP.roof - SUMP.floor;
  batch.add(mats.wetRock, rockBox(len, 0.8, CS, 0.3, r), mat4(mid, SUMP.floor - 0.4, zc));
  batch.add(mats.wetRock, rockBox(len, 1.2, CS + 1, 0.4, r), mat4(mid, SUMP.roof + 0.6, zc));
  batch.add(mats.wetRock, rockBox(len, h + 2, 0.8, 0.4, r), mat4(mid, (SUMP.floor + SUMP.roof) / 2, z0 - 0.4));
  batch.add(mats.wetRock, rockBox(len, h + 2, 0.8, 0.4, r), mat4(mid, (SUMP.floor + SUMP.roof) / 2, z1 + 0.4));
  // Rock over the tunnel's ocean end, up to the mountain's flank; a ring of warning lamps at the mouth.
  batch.add(mats.seaRock, rockBox(3 * CS, 9, CS + 2, 1.2, r), mat4(x0 + 1.5 * CS, SUMP.roof + 4.5, zc));
  for (const dz of [-1.6, 1.6]) batch.add(mats.glow("sump_lamp", 0xffb347), new THREE.SphereGeometry(0.12, 8, 6), mat4(x0 + 0.3, SUMP.roof - 0.3, zc + dz));
  k.env.registerLight(SUMP.x1, SUMP.gz, x0 + 1, SUMP.roof - 0.6, zc, 0xffc070, 1.6, 10, 1.4);

  // The gate: an iron grate across the tunnel that slides up into the roof.
  const gate = new THREE.Group();
  const barGeo = k.own(new THREE.CylinderGeometry(0.06, 0.06, h, 6));
  const railGeo = k.own(new THREE.BoxGeometry(0.1, 0.1, CS));
  for (let b = -4; b <= 4; b++) {
    const bar = new THREE.Mesh(barGeo, mats.iron);
    bar.position.set(0, h / 2, b * 0.42);
    gate.add(bar);
  }
  for (const y of [0.4, h / 2, h - 0.3]) {
    const rail = new THREE.Mesh(railGeo, mats.iron);
    rail.position.y = y;
    gate.add(rail);
  }
  gate.position.set((SUMP_GATE.gx + 0.5) * CS, SUMP.floor, (SUMP_GATE.gz + 0.5) * CS);
  k.root.add(gate);

  // The lock: a plate on the tunnel's north wall with a keyhole, a padlock chained across it.
  const lx = (SUMP_LOCK.gx + 0.5) * CS, ly = SUMP_LOCK.y + 1.1;
  batch.add(mats.iron, new THREE.BoxGeometry(0.9, 0.9, 0.1), mat4(lx, ly, z0 + 0.05));
  batch.add(mats.glow("keyhole", 0xffb347), new THREE.BoxGeometry(0.06, 0.16, 0.02), mat4(lx, ly, z0 + 0.11));
  const padlock = new THREE.Group();
  const body = new THREE.Mesh(k.own(new THREE.BoxGeometry(0.34, 0.3, 0.14)), mats.valveRed);
  padlock.add(body);
  const shackle = new THREE.Mesh(k.own(new THREE.TorusGeometry(0.12, 0.03, 6, 12, Math.PI)), mats.iron);
  shackle.position.y = 0.15;
  padlock.add(shackle);
  padlock.position.set(lx, ly - 0.25, z0 + 0.22);
  k.root.add(padlock);
  return { gate, padlock };
}
