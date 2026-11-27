/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Level 8, "Cave Systems": the cave half's geometry (plan: deepLayout.ts).
 * Karst rock cell by cell, the M.E.G. camp, the rock instruments, the hive,
 * the tar, the 9th Road with its lanterns and light guides, and the door at
 * its end. The caves are dim, not black: the M.E.G. strung lanterns along the
 * road, and fungus and bacteria glow on the walls.
 *
 * Builds into the shared batch; returns the parts that move.
 */

import * as THREE from "three";
import { createWaterMaterial } from "../Water";
import { canvasTexture, mat4, rockBox, type DeepKit } from "./deepKit";
import {
  CAVE_EXIT, CAVE_POOL_SURFACE, CAVE_Y, CHARGER_SPOT, DEEP_CELL, INSTRUMENTS, LIGHT_GUIDES, NESTS, RADIO_SPOT,
  ROAD_MARKERS, SPAWN_8, SUMP, TAR_CELLS, deepCellAt, forEachDeepCell, type DeepCell,
} from "./deepLayout";

const CS = DEEP_CELL;
const DIRS: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]];

export interface Guide { sprite: THREE.Sprite; baseX: number; baseZ: number; y: number; phase: number; lure: boolean }
export interface TarHand { obj: THREE.Object3D; baseY: number; phase: number }

export interface CaveParts {
  tideWater: THREE.Mesh;
  radioLamp: THREE.MeshBasicMaterial;
  guides: Guide[];
  hands: TarHand[];
  instrumentGlow: THREE.MeshBasicMaterial[];
}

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

const FUNGUS = [0x7ff5d0, 0xffc46b, 0xb18cff, 0x8fe3ff];

export function buildCaves(k: DeepKit): CaveParts {
  const tideWater = buildRock(k);
  const radioLamp = buildCamp(k);
  const instrumentGlow = buildInstruments(k);
  buildHive(k);
  const hands = buildTar(k);
  const guides = buildRoad(k);
  buildExit(k);
  k.batch.chunk = "";
  return { tideWater, radioLamp, guides, hands, instrumentGlow };
}

/** Floors, roofs and walls cell by cell, the pool, the lane's stream, the fungus. Returns the tide's water sheet. */
function buildRock(k: DeepKit): THREE.Mesh {
  const { batch, mats, r } = k;
  const pool = k.own(createWaterMaterial("clear"));
  forEachDeepCell((gx, gz, cell) => {
    if (cell.half !== 8 || cell.kind === "tunnel") return;
    batch.chunk = `${gx >> 3},${gz >> 3}`;
    const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
    const roof = caveRoof(cell);
    // Floor (stairs: a ramp).
    if (cell.stair) {
      const s = cell.stair;
      const rise = s.to - s.from;
      batch.add(mats.rock, new THREE.BoxGeometry(CS, 0.4, Math.hypot(CS, rise)), mat4(x, (s.from + s.to) / 2 - 0.2, z, -Math.atan2(rise, CS) * s.dz, 0, 0));
    } else {
      batch.add(cell.kind === "pool" ? mats.wetRock : mats.rock, rockBox(CS, 0.6, CS, 0.18, r, true), mat4(x, cell.floor - 0.3, z));
    }
    batch.add(mats.rock, rockBox(CS, 0.8, CS, 0.6, r), mat4(x, roof + 0.4, z));
    // Walls toward the rock, and over a lower neighbour's roof.
    for (const [dx, dz] of DIRS) {
      const n = deepCellAt(gx + dx, gz + dz);
      const ry = dx !== 0 ? Math.PI / 2 : 0;
      if (n && n.half === 8 && n.kind !== "tunnel") {
        const nTop = caveRoof(n);
        if (nTop < roof - 0.2) batch.add(mats.rock, rockBox(CS, roof - nTop, 0.8, 0.5, r), mat4(x + dx * CS / 2, (roof + nTop) / 2, z + dz * CS / 2, 0, ry));
        continue;
      }
      if (n && n.kind === "tunnel") {
        // The sump surfaces through the pool's west wall: its mouth stays open below the tunnel's roof.
        batch.add(mats.wetRock, rockBox(CS, roof - SUMP.roof, 0.9, 0.5, r), mat4(x + dx * CS / 2, (roof + SUMP.roof) / 2, z, 0, ry));
        continue;
      }
      const bottom = (cell.stair ? Math.min(cell.stair.from, cell.stair.to) : cell.floor) - 0.6;
      batch.add(mats.rock, rockBox(CS, roof - bottom, 1.1, 0.7, r), mat4(x + dx * (CS / 2 + 0.3), (roof + bottom) / 2, z + dz * (CS / 2 + 0.3), 0, ry));
      // Fungus at the foot of the wall, glowing.
      if (cell.kind !== "pool" && cell.kind !== "gallery" && !cell.stair && r() < 0.45) {
        const hue = Math.floor(r() * FUNGUS.length);
        const mat = mats.glow(`fungus${hue}`, FUNGUS[hue]);
        const along = (r() - 0.5) * CS * 0.7;
        const wx = x + dx * (CS / 2 - 0.25) + (dz !== 0 ? along : 0), wz = z + dz * (CS / 2 - 0.25) + (dx !== 0 ? along : 0);
        for (let f = 0; f < 4; f++) {
          const s = 0.06 + r() * 0.1;
          batch.add(mat, new THREE.SphereGeometry(s, 6, 4, 0, Math.PI * 2, 0, Math.PI / 2), mat4(wx + (r() - 0.5) * 0.6, cell.floor + r() * 0.5, wz + (r() - 0.5) * 0.6, 0, 0, 0, 1, 0.6, 1));
        }
      }
    }
    if (cell.kind === "pool") batch.add(pool, new THREE.PlaneGeometry(CS, CS), mat4(x, CAVE_POOL_SURFACE, z, -Math.PI / 2));
    // Stalagspikes at the cell edges (never mid-road); more of them in the big chambers.
    const spikes = cell.kind === "hive" ? 3 : cell.kind === "camp" || cell.kind === "pool" ? 0 : 1;
    for (let s = 0; s < spikes; s++) {
      if (r() > 0.55) continue;
      const len = 0.6 + r() * (cell.kind === "hive" ? 3.5 : 1.6);
      const fromRoof = r() < 0.6;
      const px = (r() - 0.5) * CS * 0.8, pz = (r() - 0.5) * CS * 0.8;
      const ex = Math.sign(px || 1) * Math.max(Math.abs(px), 1.3), ez = Math.sign(pz || 1) * Math.max(Math.abs(pz), 1.3);
      const y = fromRoof ? roof - len / 2 : cell.floor + len / 2;
      batch.add(mats.rock, new THREE.ConeGeometry(0.12 + r() * 0.2, len, 6), mat4(x + ex, y, z + ez, fromRoof ? Math.PI : 0, 0, (r() - 0.5) * 0.9));
    }
    // Hyperspace Lane: the glowing stream down its middle, bacteria on the walls.
    if (cell.kind === "lane") {
      batch.add(mats.glow("stream", 0x3ff0dc, 0.9), new THREE.PlaneGeometry(CS, 0.9), mat4(x, CAVE_Y + 0.03, z, -Math.PI / 2));
      for (let b = 0; b < 8; b++) batch.add(mats.glow("bacteria", 0x8ffbe2), new THREE.SphereGeometry(0.04 + r() * 0.06, 5, 4), mat4(x + (r() - 0.5) * CS, CAVE_Y + 0.5 + r() * 3.5, z + (r() < 0.5 ? -1 : 1) * (CS * 1.5 - 0.6)));
    }
    if (cell.kind === "gas") batch.add(mats.glow("gas", 0xa6c75a, 0.16), new THREE.PlaneGeometry(CS, 2.4), mat4(x, CAVE_Y + 1.2, z, 0, r() * 3));
  });
  batch.chunk = "";
  // The lane's cold glow, the pool's, the bad air's sickly one (pooled lights, like every lamp).
  for (const gx of [69, 73, 77, 81]) k.env.registerLight(gx, 24, (gx + 0.5) * CS, CAVE_Y + 1.2, 24.5 * CS, 0x46f0da, 2.2, 12, 1.4);
  k.env.registerLight(59, 24, 59.5 * CS, CAVE_POOL_SURFACE + 0.6, 24.5 * CS, 0x6fe8d0, 1.8, 12, 1.4);
  k.env.registerLight(71, 32, 71.5 * CS, CAVE_Y + 2, 32.5 * CS, 0xb6d36a, 1.4, 10, 1.6);
  // The tide: one water sheet over the gallery and its stairs, raised and lowered by the director.
  const tide = new THREE.Mesh(k.own(new THREE.PlaneGeometry(3 * CS, 11 * CS)), pool);
  tide.rotation.x = -Math.PI / 2;
  tide.position.set(79.5 * CS, CAVE_Y - 0.2, 47.5 * CS);
  k.root.add(tide);
  return tide;
}

function buildCamp(k: DeepKit): THREE.MeshBasicMaterial {
  const { batch, mats, env } = k;
  const cx = 64.5 * CS, cz = 10.5 * CS;
  batch.add(mats.tent, new THREE.ConeGeometry(2.6, 2.6, 4), mat4(cx + 4, CAVE_Y + 1.3, cz + 1, 0, Math.PI / 4));
  env.addObstacle(66, 11, cx + 4, cz + 1, 1.8);
  for (const [ox, oz] of [[-3, 1.5], [-2.2, 2], [6, -1.4]]) {
    batch.add(mats.wood, new THREE.BoxGeometry(0.8, 0.6, 0.6), mat4(cx + ox, CAVE_Y + 0.3, cz + oz));
    env.addObstacle(Math.floor((cx + ox) / CS), Math.floor((cz + oz) / CS), cx + ox, cz + oz, 0.5);
  }
  const sign = mats.painted("camp_sign", 512, 128, (g) => {
    g.fillStyle = "#22301e"; g.fillRect(0, 0, 512, 128);
    g.fillStyle = "#e7e2c8"; g.font = "bold 46px Courier New, monospace"; g.textAlign = "center";
    g.fillText("HOLLOW NEST", 256, 58);
    g.font = "26px Courier New, monospace"; g.fillText("M.E.G. · 9ª ESTRADA", 256, 100);
  }, { emissive: 0x1a2214 });
  batch.add(sign, new THREE.PlaneGeometry(2.6, 0.65), mat4(cx, CAVE_Y + 3.4, 8 * CS + 0.6));
  // The field radio on its crate, and the charging bench.
  const rx = (RADIO_SPOT.gx + 0.5) * CS, rz = (RADIO_SPOT.gz + 0.5) * CS;
  batch.add(mats.wood, new THREE.BoxGeometry(0.9, 0.8, 0.6), mat4(rx, CAVE_Y + 0.4, rz));
  batch.add(mats.iron, new THREE.BoxGeometry(0.55, 0.35, 0.3), mat4(rx, CAVE_Y + 0.98, rz));
  batch.add(mats.iron, new THREE.CylinderGeometry(0.01, 0.01, 0.9, 4), mat4(rx + 0.2, CAVE_Y + 1.6, rz, 0, 0, 0.15));
  env.addObstacle(RADIO_SPOT.gx, RADIO_SPOT.gz, rx, rz, 0.5);
  const lamp = k.own(new THREE.MeshBasicMaterial({ color: 0x551111, toneMapped: false }));
  const bulb = new THREE.Mesh(k.own(new THREE.SphereGeometry(0.05, 6, 5)), lamp);
  bulb.position.set(rx - 0.18, CAVE_Y + 1.1, rz + 0.16);
  k.root.add(bulb);
  const hx = (CHARGER_SPOT.gx + 0.5) * CS, hz = (CHARGER_SPOT.gz + 0.5) * CS;
  batch.add(mats.wood, new THREE.BoxGeometry(1.4, 0.75, 0.5), mat4(hx, CAVE_Y + 0.37, hz));
  for (let i = 0; i < 4; i++) batch.add(mats.glow("charge", 0x7bff7b), new THREE.BoxGeometry(0.12, 0.05, 0.2), mat4(hx - 0.45 + i * 0.3, CAVE_Y + 0.78, hz));
  env.addObstacle(CHARGER_SPOT.gx, CHARGER_SPOT.gz, hx, hz, 0.6);
  // Lanterns: the camp is the warmest, brightest place in Level 8.
  for (const [ox, oz] of [[0, 0], [-4, -1.5], [4.5, 2]]) {
    batch.add(mats.glow("lantern", 0xffc77a), new THREE.SphereGeometry(0.13, 8, 6), mat4(cx + ox, CAVE_Y + 2.2, cz + oz));
    env.registerLight(Math.floor((cx + ox) / CS), Math.floor((cz + oz) / CS), cx + ox, CAVE_Y + 2.3, cz + oz, 0xffb766, 2.8, 14, 1.2);
  }
  return lamp;
}

function buildInstruments(k: DeepKit): THREE.MeshBasicMaterial[] {
  const { batch, mats, env } = k;
  const glows: THREE.MeshBasicMaterial[] = [];
  const markerGeo = k.own(new THREE.SphereGeometry(0.09, 6, 5));
  INSTRUMENTS.forEach((ins) => {
    const x = (ins.gx + 0.5) * CS, z = (ins.gz + 0.5) * CS;
    const glow = k.own(new THREE.MeshBasicMaterial({ color: 0x335566, toneMapped: false }));
    glows.push(glow);
    switch (ins.kind) {
      case "chimes":
        for (let i = 0; i < 7; i++) batch.add(mats.stone, new THREE.CylinderGeometry(0.05, 0.08, 0.8 + i * 0.25, 6), mat4(x - 0.9 + i * 0.3, CAVE_Y + 3.8 - (0.8 + i * 0.25) / 2, z));
        break;
      case "drum":
        batch.add(mats.stone, new THREE.CylinderGeometry(0.8, 0.9, 0.7, 14), mat4(x, CAVE_Y + 0.35, z));
        break;
      case "pipe":
        for (let i = 0; i < 4; i++) batch.add(mats.stone, new THREE.CylinderGeometry(0.16, 0.18, 1.4 + i * 0.6, 8), mat4(x - 0.5 + i * 0.33, CAVE_Y + (1.4 + i * 0.6) / 2, z));
        break;
      case "string":
        batch.add(mats.stone, new THREE.BoxGeometry(0.2, 2.4, 1.6), mat4(x, CAVE_Y + 1.2, z));
        for (let i = 0; i < 6; i++) batch.add(mats.bone, new THREE.CylinderGeometry(0.01, 0.01, 2, 3), mat4(x + 0.12, CAVE_Y + 1.2, z - 0.6 + i * 0.24));
        break;
    }
    const marker = new THREE.Mesh(markerGeo, glow);
    marker.position.set(x, CAVE_Y + 0.9, z + 0.9);
    k.root.add(marker);
    env.addObstacle(ins.gx, ins.gz, x, z, 0.8);
  });
  // The chamber's own glow: crystals in the roof.
  env.registerLight(80, 12, 80.5 * CS, CAVE_Y + 4.5, 12.5 * CS, 0x9fc8ff, 2.2, 16, 1.2);
  return glows;
}

function buildHive(k: DeepKit) {
  const { batch, mats, env, r } = k;
  const web = mats.web();
  for (const [gx, gz] of NESTS) {
    const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
    for (let i = 0; i < 4; i++) batch.add(web, new THREE.PlaneGeometry(3, 3), mat4(x + (r() - 0.5) * 3, CAVE_Y + 2 + r() * 4, z + (r() - 0.5) * 3, r() * 3, r() * 3, 0));
    for (let i = 0; i < 6; i++) batch.add(mats.eggSac, new THREE.SphereGeometry(0.18 + r() * 0.12, 7, 5), mat4(x + (r() - 0.5) * 1.6, CAVE_Y + 0.2, z + (r() - 0.5) * 1.6, 0, 0, 0, 1, 1.3, 1));
    // The eggs glow faintly from inside: you see the nests before you reach them.
    env.registerLight(gx, gz, x, CAVE_Y + 1.2, z, 0xffd9a0, 1.3, 9, 1.6);
  }
  // Floating rocks, from pebbles to boulders, hanging in the chamber's air.
  for (let i = 0; i < 28; i++) {
    const x = (68 + r() * 22) * CS, z = (53 + r() * 15) * CS;
    const s = 0.3 + r() * r() * 2.4;
    batch.add(mats.rock, new THREE.DodecahedronGeometry(s, 0), mat4(x, CAVE_Y + 3 + r() * 6, z, r() * 3, r() * 3, r() * 3));
  }
  // Glow-worms on the high roof: a dim starfield over the chamber.
  for (let i = 0; i < 160; i++) {
    const x = (68 + r() * 23) * CS, z = (53 + r() * 16) * CS;
    batch.add(mats.glow("glowworm", 0x9ff7ff), new THREE.SphereGeometry(0.035 + r() * 0.03, 4, 3), mat4(x, CAVE_Y + 10.6 - r() * 0.5, z));
  }
}

function buildTar(k: DeepKit): TarHand[] {
  const { batch, mats, r } = k;
  const hands: TarHand[] = [];
  const armGeo = k.own(new THREE.CylinderGeometry(0.07, 0.1, 1.0, 6));
  const fingerGeo = k.own(new THREE.CylinderGeometry(0.018, 0.024, 0.22, 4));
  for (const [gx, gz] of TAR_CELLS) {
    const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
    batch.add(mats.tar, new THREE.CylinderGeometry(1.7, 1.8, 0.1, 16), mat4(x, CAVE_Y + 0.03, z));
    // A dull orange sheen marks the edge: tar is hot.
    batch.add(mats.glow("tar_rim", 0xff7a2a, 0.35), new THREE.RingGeometry(1.7, 1.85, 24), mat4(x, CAVE_Y + 0.09, z, -Math.PI / 2));
    // Hands of tar, reaching up and sinking back.
    for (let i = 0; i < 2; i++) {
      const hand = new THREE.Group();
      const arm = new THREE.Mesh(armGeo, mats.tar);
      arm.position.y = 0.5;
      hand.add(arm);
      for (let f = 0; f < 4; f++) {
        const finger = new THREE.Mesh(fingerGeo, mats.tar);
        finger.position.set(-0.06 + f * 0.04, 1.08, 0);
        finger.rotation.z = (f - 1.5) * 0.18;
        hand.add(finger);
      }
      const baseY = CAVE_Y - 0.9;
      hand.position.set(x + (r() - 0.5) * 2, baseY, z + (r() - 0.5) * 2);
      k.root.add(hand);
      hands.push({ obj: hand, baseY, phase: r() * 6.28 });
    }
  }
  return hands;
}

/** The 9th Road: numbered plates on the roof (some out of sequence), a lantern under each, the light guides. */
function buildRoad(k: DeepKit): Guide[] {
  const { batch, mats, env, r } = k;
  const numbers = ROAD_MARKERS.map((_, i) => i + 1);
  // Markers are known to be out of order: swap a couple, by seed.
  for (let s = 0; s < 2; s++) {
    const a = 2 + Math.floor(r() * (numbers.length - 4));
    [numbers[a], numbers[a + 1]] = [numbers[a + 1], numbers[a]];
  }
  ROAD_MARKERS.forEach(([gx, gz], i) => {
    const cell = deepCellAt(gx, gz);
    if (!cell) return;
    const n = numbers[i];
    const plate = mats.painted(`marker_${n}`, 128, 128, (g) => {
      g.fillStyle = "#d8cf9f"; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = "#3a2a10"; g.lineWidth = 8; g.strokeRect(6, 6, 116, 116);
      g.fillStyle = "#3a2a10"; g.font = "bold 60px Courier New, monospace"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(String(n), 64, 58);
      g.font = "bold 18px Courier New, monospace"; g.fillText("9ª", 64, 104);
    }, { emissive: 0x4a4020, side: THREE.DoubleSide });
    const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
    const roof = caveRoof(cell);
    batch.add(plate, new THREE.PlaneGeometry(0.9, 0.9), mat4(x, roof - 0.05, z, Math.PI / 2));
    // A M.E.G. lantern hung under the plate (the gallery's low roof has none: it floods).
    if (cell.kind === "gallery") return;
    const ly = Math.min(roof - 0.9, CAVE_Y + 3.2);
    batch.add(mats.iron, new THREE.CylinderGeometry(0.008, 0.008, roof - ly, 3), mat4(x + 0.6, (roof + ly) / 2, z));
    batch.add(mats.glow("road_lantern", 0xffd28a), new THREE.CylinderGeometry(0.09, 0.09, 0.22, 8), mat4(x + 0.6, ly, z));
    env.registerLight(gx, gz, x + 0.6, ly - 0.2, z, 0xffcf8a, 2.4, 13, 1.3);
  });
  // The arrival hall gets one more, over the pool's edge.
  env.registerLight(SPAWN_8.gx, SPAWN_8.gz - 2, (SPAWN_8.gx + 0.5) * CS, CAVE_Y + 3, (SPAWN_8.gz - 1.5) * CS, 0xffcf8a, 2.2, 13, 1.3);
  const guideTex = k.own(canvasTexture(64, 64, (g) => {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.3, "rgba(190,255,240,0.6)"); grad.addColorStop(1, "rgba(120,255,220,0)");
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  }));
  const guides: Guide[] = [];
  for (const gd of LIGHT_GUIDES) {
    const m = k.own(new THREE.SpriteMaterial({ map: guideTex, color: gd.lure ? 0xfff2b0 : 0xb8fff0, transparent: true, depthWrite: false, toneMapped: false }));
    const s = new THREE.Sprite(m);
    s.scale.setScalar(0.6);
    const x = (gd.gx + 0.5) * CS, z = (gd.gz + 0.5) * CS;
    s.position.set(x, CAVE_Y + 1.8, z);
    k.root.add(s);
    guides.push({ sprite: s, baseX: x, baseZ: z, y: CAVE_Y + 1.8, phase: r() * 6.28, lure: !!gd.lure });
  }
  return guides;
}

function buildExit(k: DeepKit) {
  const { batch, mats, env } = k;
  const x = (CAVE_EXIT.gx + 0.5) * CS, z = (CAVE_EXIT.gz + 0.5) * CS;
  // A plain wooden door in the rock at the road's end, light under it.
  batch.add(mats.wood, new THREE.BoxGeometry(1.1, 2.1, 0.08), mat4(x, CAVE_Y + 1.05, z + CS / 2 - 0.2));
  batch.add(mats.glow("exit_light", 0xffe1a8), new THREE.BoxGeometry(1.1, 0.03, 0.3), mat4(x, CAVE_Y + 0.02, z + CS / 2 - 0.35));
  env.registerLight(CAVE_EXIT.gx, CAVE_EXIT.gz, x, CAVE_Y + 1, z + 1, 0xffd9a0, 2, 10, 1.4);
}
