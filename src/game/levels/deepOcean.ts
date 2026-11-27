/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Level 7, "Thalassophobia": the ocean half's geometry (plan: deepLayout.ts).
 * An endless sea under a day sky (the sky itself is deepAtmosphere.ts'): the
 * surface runs out past the fog, the seabed falls away into the abyss beyond
 * the plan, and to the east a sheer underwater cliff — the mountain the caves
 * are in — with the sump bored through it.
 *
 * Builds into the shared batch; returns the parts that move.
 */

import * as THREE from "three";
import { createWaterMaterial } from "../Water";
import { mat4, matrix, rockBox, type DeepKit } from "./deepKit";
import {
  ABYSS_FLOOR, DEEP_CELL, HATCH, ISLANDS, ISLAND_FLOOR, OCEAN, PIPE_RING, RING_PILLARS, ROOM, ROOM_CEIL, ROOM_FLOOR,
  SEA_SURFACE, SUMP, SUMP_GATE, SUMP_WHEEL_CAVE, SUMP_WHEEL_SEA, VALVES, VALVE_Y, CAVE_Y,
  deepCellAt, forEachDeepCell,
} from "./deepLayout";

const CS = DEEP_CELL;

export interface OceanParts {
  ladder: THREE.Object3D;
  ladderCoil: THREE.Object3D;
  valveWheels: THREE.Object3D[];
  valveLamps: THREE.MeshBasicMaterial[];
  gate: THREE.Object3D;
}

export function buildOcean(k: DeepKit): OceanParts {
  buildSea(k);
  buildCliff(k);
  const room = buildRoom(k);
  const ring = buildPipeRing(k);
  buildIslands(k);
  buildRemains(k);
  k.batch.chunk = "";
  const gate = buildSump(k);
  return { ...room, ...ring, gate };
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

  // The seabed over every ocean cell: the mountain, the trench to the sump, the abyss.
  const nx = OCEAN.x2 - OCEAN.x1 + 1, nz = OCEAN.z2 - OCEAN.z1 + 1;
  const geo = new THREE.PlaneGeometry(w, d, nx, nz);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const height = (gx: number, gz: number): number | null => {
    const c = deepCellAt(gx, gz);
    if (!c || c.half !== 7) return null;
    if (c.kind === "tunnel") return c.ceil;
    if (c.kind === "island") return null; // the island's rock column stands there
    if (c.kind === "room") return null; // so does the room's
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
    pos.setY(i, n ? sum / n + (r() - 0.5) * 0.35 : ABYSS_FLOOR);
  }
  geo.computeVertexNormals();
  batch.add(mats.seabed, geo, mat4(cx, 0, cz));
  // Past the plan the floor keeps going, a little lower, until the dark takes it.
  batch.add(mats.seabed, new THREE.PlaneGeometry(1400, 1400), mat4(cx, ABYSS_FLOOR - 1.9, cz, -Math.PI / 2));
}

/**
 * The mountain's flank: a sheer underwater cliff all along the east, its top a
 * reef just under the surface. 12 m deep, so it stops short of the caves' pool.
 */
function buildCliff(k: DeepKit) {
  const { batch, mats, r } = k;
  const face = (OCEAN.x2 + 1) * CS; // the plan's east edge
  const top = SEA_SURFACE - 2.4, bottom = ABYSS_FLOOR - 4;
  const holeZ0 = SUMP.gz * CS - 0.3, holeZ1 = (SUMP.gz + 1) * CS + 0.3;
  for (let z = -120; z < 340; z += 9) {
    const z1 = z + 9;
    if (z1 > holeZ0 && z < holeZ1) continue;
    const h = top - bottom + (r() - 0.5) * 2;
    batch.add(mats.seaRock, rockBox(12, h, 10, 2.6, r), mat4(face + 7.4, bottom + h / 2, z + 4.5, 0, (r() - 0.5) * 0.08, 0));
  }
  // Around the sump's mouth: above it, below it, and its sides.
  const zc = (holeZ0 + holeZ1) / 2, zw = holeZ1 - holeZ0;
  batch.add(mats.seaRock, rockBox(12, top - SUMP.roof, zw + 2, 1.2, r), mat4(face + 7.4, (top + SUMP.roof) / 2, zc));
  batch.add(mats.seaRock, rockBox(12, SUMP.floor - bottom, zw + 2, 1.2, r), mat4(face + 7.4, (SUMP.floor + bottom) / 2, zc));
  for (const s of [-1, 1]) {
    const zs = s < 0 ? holeZ0 - 2.5 : holeZ1 + 2.5;
    batch.add(mats.seaRock, rockBox(12, top - bottom, 5, 1.2, r), mat4(face + 7.4, (top + bottom) / 2, zs));
  }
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
  // The plinth and its stone disc, the trapdoor in it.
  batch.add(mats.stone, new THREE.CylinderGeometry(5.6, 7.5, 32, 18), mat4(cx, PIPE_RING.floor - 16, cz));
  batch.add(mats.stone, new THREE.CylinderGeometry(5.8, 5.8, 0.25, 24), mat4(cx, PIPE_RING.floor - 0.1, cz));
  batch.add(mats.wood, new THREE.BoxGeometry(1.5, 0.08, 1.5), mat4(cx, PIPE_RING.floor + 0.05, cz));
  batch.add(mats.iron, new THREE.BoxGeometry(0.1, 0.1, 0.5), mat4(cx + 0.5, PIPE_RING.floor + 0.12, cz));
  batch.add(mats.glow("trapdoor_seam", 0xffe2a0), new THREE.BoxGeometry(1.52, 0.02, 0.04), mat4(cx, PIPE_RING.floor + 0.1, cz + 0.74));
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

/** Each island cell a column of rock with a level cap of sand on top (you stand at ISLAND_FLOOR). */
function buildIslands(k: DeepKit) {
  const { batch, mats, env, r } = k;
  forEachDeepCell((gx, gz, cell) => {
    if (cell.kind !== "island") return;
    batch.chunk = `isl${gx >> 4},${gz >> 4}`;
    const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
    // Down past the seabed, whatever its depth here.
    batch.add(mats.seaRock, rockBox(CS + 0.3, 46, CS + 0.3, 0.5, r, true), mat4(x, ISLAND_FLOOR - 0.25 - 23, z));
    batch.add(mats.sand, rockBox(CS + 0.1, 0.3, CS + 0.1, 0.12, r, true), mat4(x, ISLAND_FLOOR - 0.15, z));
  });
  ISLANDS.forEach((isl, i) => {
    batch.chunk = `isl${isl.gx >> 4},${isl.gz >> 4}`;
    const cx = (isl.gx + 0.5) * CS, cz = (isl.gz + 0.5) * CS;
    // A low hump of rock and a tuft of grass in the middle.
    batch.add(mats.seaRock, rockBox(2.2, 1.2, 1.8, 0.5, r), mat4(cx + 1.6, ISLAND_FLOOR + 0.3, cz - 1.4, 0, r() * 3));
    env.addObstacle(isl.gx, isl.gz, cx + 1.6, cz - 1.4, 0.9);
    if (isl.r >= 2) batch.add(mats.grass, rockBox(3.4, 0.25, 3.0, 0.3, r, true), mat4(cx - 0.6, ISLAND_FLOOR + 0.02, cz + 0.8, 0, r() * 3));
    if (i !== 0) return;
    // Fort Surrender: broken furniture lashed together with tar.
    for (let p = 0; p < 9; p++) {
      const a = (p / 9) * Math.PI * 2;
      batch.add(mats.wood, new THREE.BoxGeometry(0.12, 1.6 + r() * 0.9, 0.5), mat4(cx + Math.cos(a) * 3.2, ISLAND_FLOOR + 0.9, cz + Math.sin(a) * 3.2, (r() - 0.5) * 0.4, a, (r() - 0.5) * 0.3));
      if (p % 2 === 0) batch.add(mats.tar, new THREE.SphereGeometry(0.22, 6, 5), mat4(cx + Math.cos(a) * 3.2, ISLAND_FLOOR + 0.6 + r(), cz + Math.sin(a) * 3.2));
    }
    batch.add(mats.wood, new THREE.BoxGeometry(3.4, 0.08, 2.6), mat4(cx, ISLAND_FLOOR + 2.1, cz, 0.18, 0.4, 0));
    batch.add(mats.wood, new THREE.BoxGeometry(0.9, 0.5, 0.6), mat4(cx - 1, ISLAND_FLOOR + 0.25, cz + 0.6, 0, 0.3));
    env.addObstacle(isl.gx, isl.gz, cx - 1, cz + 0.6, 0.5);
  });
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

/** The flooded sump from the mountain's flank to the caves' pool, its gate, and the gate's two wheels. */
function buildSump(k: DeepKit): THREE.Object3D {
  const { batch, mats, r } = k;
  const z0 = SUMP.gz * CS, z1 = (SUMP.gz + 1) * CS;
  const x0 = SUMP.x1 * CS, x1 = (SUMP.x2 + 1) * CS;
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

  // Its two wheels: on the tunnel's north wall (sea side), on the hall's west wall (cave side).
  const wheelGeo = k.own(new THREE.TorusGeometry(0.4, 0.06, 6, 16));
  const sea = new THREE.Mesh(wheelGeo, mats.valveRed);
  sea.position.set((SUMP_WHEEL_SEA.gx + 0.5) * CS, SUMP_WHEEL_SEA.y + 1.1, z0 + 0.12);
  k.root.add(sea);
  const cave = new THREE.Mesh(wheelGeo, mats.valveRed);
  cave.position.set(SUMP_WHEEL_CAVE.gx * CS + 0.12, CAVE_Y + 1.1, (SUMP_WHEEL_CAVE.gz + 0.5) * CS);
  cave.rotation.y = Math.PI / 2;
  k.root.add(cave);
  batch.add(mats.iron, new THREE.BoxGeometry(0.1, 0.9, 0.9), mat4(SUMP_WHEEL_CAVE.gx * CS + 0.05, CAVE_Y + 1.1, (SUMP_WHEEL_CAVE.gz + 0.5) * CS));
  return gate;
}
