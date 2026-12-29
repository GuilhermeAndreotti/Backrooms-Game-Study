/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Level 8, "Cave Systems": the cave half's geometry (plan: deepLayout.ts).
 * Karst rock cell by cell, the M.E.G. camp, the rock instruments, the hive,
 * the tar, the 9th Road with its lanterns and light guides, and the locked
 * door at its end (the instruments, rung in the order of the camp's note,
 * open it). The caves are dim, not black: the M.E.G. strung lanterns along the
 * road, and fungus and bacteria glow on the walls.
 *
 * Builds into the shared batch; returns the parts that move.
 */

import * as THREE from "three";
import { t } from "../../i18n";
import { createWaterMaterial } from "../Water";
import { canvasTexture, mat4, rockBox, type DeepKit } from "./deepKit";
import { buildCaveShell, caveRoof } from "./deepCaveMesh";
import {
  CAVE_EXIT, CAVE_POOL_SURFACE, CAVE_Y, CHARGER_SPOT, DEEP_CELL, INSTRUMENTS, LIGHT_GUIDES, NESTS, NOTE_SPOT, RADIO_SPOT,
  ROAD_MARKERS, SPAWN_8, SUMP, TAR_CELLS, deepCellAt, deepChimeOrder, forEachDeepCell, type DeepCell,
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
  /** The door at the road's end, hinged on its west jamb. */
  door: THREE.Object3D;
}

type InstrumentKind = (typeof INSTRUMENTS)[number]["kind"];
const INSTRUMENT_NAME: Record<InstrumentKind, "deep.ins.chimes" | "deep.ins.drum" | "deep.ins.pipe" | "deep.ins.string"> = {
  chimes: "deep.ins.chimes", drum: "deep.ins.drum", pipe: "deep.ins.pipe", string: "deep.ins.string",
};

/** An instrument's name in the current language (the note and the plaques use it). */
export function instrumentName(index: number): string {
  const ins = INSTRUMENTS[index];
  return ins ? t(INSTRUMENT_NAME[ins.kind]) : "?";
}

const FUNGUS = [0x7ff5d0, 0xffc46b, 0xb18cff, 0x8fe3ff];

export function buildCaves(k: DeepKit): CaveParts {
  const tideWater = buildRock(k);
  const radioLamp = buildCamp(k);
  const instrumentGlow = buildInstruments(k);
  buildHive(k);
  const hands = buildTar(k);
  const guides = buildRoad(k);
  const door = buildExit(k);
  k.batch.chunk = "";
  return { tideWater, radioLamp, guides, hands, instrumentGlow, door };
}

/**
 * The rock (one organic shell, deepCaveMesh.ts), the floors under it (flat where
 * you walk, reaching under the walls), rubble at the walls' feet, spikes on the
 * roofs, the pool, the lane's stream, the fungus. Returns the tide's water sheet.
 */
function buildRock(k: DeepKit): THREE.Mesh {
  const { batch, mats, r } = k;
  for (const geo of buildCaveShell(k.env.seed)) {
    k.own(geo);
    const mesh = new THREE.Mesh(geo, mats.rock);
    mesh.matrixAutoUpdate = false;
    k.root.add(mesh);
  }
  const pool = k.own(createWaterMaterial("clear"));
  const isCave = (c: DeepCell | undefined) => !!c && (c.half === 8 || c.kind === "tunnel");
  forEachDeepCell((gx, gz, cell) => {
    if (!isCave(cell) || (cell.kind === "tunnel" && gx < 55)) return;
    batch.chunk = `${gx >> 3},${gz >> 3}`;
    const x = (gx + 0.5) * CS, z = (gz + 0.5) * CS;
    const roof = cell.kind === "tunnel" ? SUMP.roof : caveRoof(cell);
    const floorMat = cell.kind === "pool" || cell.kind === "tunnel" || cell.kind === "gallery" ? mats.wetRock : mats.caveFloor;
    // Floor: the cell, plus a margin under the rock wherever a wall stands (the walls curve out past the cell's edge).
    const open = DIRS.map(([dx, dz]) => isCave(deepCellAt(gx + dx, gz + dz)));
    const m = 1.4;
    const w0 = open[2] ? 0 : m, w1 = open[3] ? 0 : m, d0 = open[0] ? 0 : m, d1 = open[1] ? 0 : m;
    const fw = CS + w0 + w1, fd = CS + d0 + d1, fx = x + (w1 - w0) / 2, fz = z + (d1 - d0) / 2;
    if (cell.stair) {
      const s = cell.stair;
      const rise = s.to - s.from;
      batch.add(floorMat, new THREE.BoxGeometry(fw, 0.4, Math.hypot(CS, rise)), mat4(fx, (s.from + s.to) / 2 - 0.2, z, -Math.atan2(rise, CS) * s.dz, 0, 0));
    } else {
      batch.add(floorMat, new THREE.PlaneGeometry(fw, fd), mat4(fx, cell.floor, fz, -Math.PI / 2));
    }
    // Pebbles and flat stones scattered over the floor (not in the water).
    if (!cell.stair && cell.water === null) {
      for (let p = 0; p < 5; p++) {
        if (r() > 0.6) continue;
        const s = 0.06 + r() * r() * 0.3;
        batch.add(mats.caveFloor, new THREE.DodecahedronGeometry(s, 0), mat4(x + (r() - 0.5) * CS, cell.floor + s * 0.25, z + (r() - 0.5) * CS, r() * 3, r() * 3, r() * 3, 1, 0.45, 1));
      }
    }
    // Rubble along the foot of each wall, hiding where floor meets rock.
    DIRS.forEach(([dx, dz], d) => {
      if (open[d] || cell.stair) return;
      for (let b = 0; b < 3; b++) {
        if (r() > 0.7) continue;
        const along = (r() - 0.5) * CS;
        const s = 0.25 + r() * r() * 0.7;
        batch.add(floorMat, new THREE.DodecahedronGeometry(s, 0), mat4(x + dx * (CS / 2 + 0.2) + (dz !== 0 ? along : 0), cell.floor + s * 0.3, z + dz * (CS / 2 + 0.2) + (dx !== 0 ? along : 0), r() * 3, r() * 3, r() * 3, 1, 0.6, 1));
      }
      // Fungus at the foot of the wall, glowing.
      if (cell.kind !== "pool" && cell.kind !== "gallery" && cell.kind !== "tunnel" && r() < 0.45) {
        const hue = Math.floor(r() * FUNGUS.length);
        const mat = mats.glow(`fungus${hue}`, FUNGUS[hue]);
        const along = (r() - 0.5) * CS * 0.7;
        const wx = x + dx * (CS / 2 - 0.3) + (dz !== 0 ? along : 0), wz = z + dz * (CS / 2 - 0.3) + (dx !== 0 ? along : 0);
        for (let f = 0; f < 5; f++) {
          const sz = 0.05 + r() * 0.1;
          batch.add(mat, new THREE.SphereGeometry(sz, 6, 4, 0, Math.PI * 2, 0, Math.PI / 2), mat4(wx + (r() - 0.5) * 0.7, cell.floor + r() * 0.15, wz + (r() - 0.5) * 0.7, 0, 0, 0, 1, 0.6, 1));
        }
      }
    });
    if (cell.kind === "tunnel") return;
    // The pool's water reaches in under the rock too (the walls curve out past the cell).
    if (cell.kind === "pool") batch.add(pool, new THREE.PlaneGeometry(fw, fd), mat4(fx, CAVE_POOL_SURFACE, fz, -Math.PI / 2));
    // Stalactites (rooted well up into the roof, which the noise moves about) and the odd stalagmite at the edges.
    const spikes = cell.kind === "hive" ? 3 : cell.kind === "camp" || cell.kind === "pool" ? 0 : 1;
    for (let s = 0; s < spikes; s++) {
      if (r() > 0.6) continue;
      const len = 0.8 + r() * (cell.kind === "hive" ? 3.5 : 1.6);
      const fromRoof = r() < 0.7;
      const px = (r() - 0.5) * CS * 0.8, pz = (r() - 0.5) * CS * 0.8;
      const ex = Math.sign(px || 1) * Math.max(Math.abs(px), 1.3), ez = Math.sign(pz || 1) * Math.max(Math.abs(pz), 1.3);
      const rad = 0.14 + r() * 0.22;
      if (fromRoof) batch.add(mats.rock, new THREE.ConeGeometry(rad, len + 1.2, 7), mat4(x + ex, roof + 0.6 - (len + 1.2) / 2, z + ez, Math.PI, 0, (r() - 0.5) * 0.3));
      else batch.add(mats.rock, new THREE.ConeGeometry(rad * 1.3, len, 7), mat4(x + ex, cell.floor + len / 2 - 0.05, z + ez, 0, 0, (r() - 0.5) * 0.3));
    }
    // Hyperspace Lane: the glowing stream down its middle, bacteria on the walls.
    if (cell.kind === "lane") {
      batch.add(mats.glow("stream", 0x3ff0dc, 0.9), new THREE.PlaneGeometry(CS, 0.9), mat4(x, CAVE_Y + 0.03, z, -Math.PI / 2));
      for (let b = 0; b < 8; b++) batch.add(mats.glow("bacteria", 0x8ffbe2), new THREE.SphereGeometry(0.04 + r() * 0.06, 5, 4), mat4(x + (r() - 0.5) * CS, CAVE_Y + 0.5 + r() * 3.5, z + (r() < 0.5 ? -1 : 1) * (CS * 1.5 - 0.3)));
    }
    if (cell.kind === "gas") batch.add(mats.glow("gas", 0xa6c75a, 0.16), new THREE.PlaneGeometry(CS, 2.4), mat4(x, CAVE_Y + 1.2, z, 0, r() * 3));
  });
  batch.chunk = "";
  // The lane's cold glow, the pool's, the bad air's sickly one (pooled lights, like every lamp).
  for (const gx of [69, 73, 77, 81]) k.env.registerLight(gx, 24, (gx + 0.5) * CS, CAVE_Y + 1.2, 24.5 * CS, 0x46f0da, 2.2, 12, 1.4);
  k.env.registerLight(59, 24, 59.5 * CS, CAVE_POOL_SURFACE + 0.6, 24.5 * CS, 0x6fe8d0, 1.8, 12, 1.4);
  k.env.registerLight(71, 32, 71.5 * CS, CAVE_Y + 2, 32.5 * CS, 0xb6d36a, 1.4, 10, 1.6);
  // The tide: one water sheet over the gallery and its stairs, raised and lowered by the director.
  const tide = new THREE.Mesh(k.own(new THREE.PlaneGeometry(3 * CS + 2.8, 11 * CS)), pool);
  tide.rotation.x = -Math.PI / 2;
  tide.position.set(79.5 * CS, CAVE_Y - 0.2, 47.5 * CS);
  k.root.add(tide);
  return tide;
}

function buildCamp(k: DeepKit): THREE.MeshBasicMaterial {
  const { batch, mats, env } = k;
  const cx = 64.5 * CS, cz = 10.5 * CS;
  // A ridge tent: two canvas slopes over a pole, guy lines, a bedroll showing through the flap.
  const tx = cx + 4, tz = cz + 1, tLen = 3.2, tHalf = 1.25, tH = 1.7;
  const slope = Math.atan2(tH, tHalf), side = Math.hypot(tH, tHalf);
  for (const s of [-1, 1]) batch.add(mats.tent, new THREE.BoxGeometry(tLen, 0.03, side), mat4(tx, CAVE_Y + tH / 2, tz + s * tHalf / 2, s * slope, 0, 0));
  batch.add(mats.wood, new THREE.CylinderGeometry(0.03, 0.03, tLen + 0.3, 6), mat4(tx, CAVE_Y + tH, tz, 0, 0, Math.PI / 2));
  for (const s of [-1, 1]) {
    batch.add(mats.wood, new THREE.CylinderGeometry(0.025, 0.025, tH, 6), mat4(tx + s * (tLen / 2 + 0.1), CAVE_Y + tH / 2, tz));
    batch.add(mats.rope, new THREE.CylinderGeometry(0.008, 0.008, 1.6, 3), mat4(tx + s * (tLen / 2 + 0.75), CAVE_Y + tH / 2, tz, 0, 0, s * 0.9));
  }
  const back = new THREE.BufferGeometry();
  back.setAttribute("position", new THREE.Float32BufferAttribute([-tHalf, 0, 0, tHalf, 0, 0, 0, tH, 0], 3));
  back.computeVertexNormals();
  batch.add(mats.tent, back, mat4(tx + tLen / 2, CAVE_Y, tz, 0, Math.PI / 2, 0));
  batch.add(mats.rope, new THREE.BoxGeometry(2.4, 0.12, 0.8), mat4(tx, CAVE_Y + 0.06, tz));
  env.addObstacle(66, 11, tx, tz, 1.8);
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
  // On two posts by the north wall (the rock behind is too rough to hang it on).
  const signZ = 8 * CS + 1.6;
  batch.add(sign, new THREE.PlaneGeometry(2.6, 0.65), mat4(cx, CAVE_Y + 2.6, signZ));
  for (const s of [-1.25, 1.25]) batch.add(mats.wood, new THREE.BoxGeometry(0.1, 2.9, 0.1), mat4(cx + s, CAVE_Y + 1.45, signZ - 0.06));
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
  // The note: the order to ring the rocks in, pinned to a board on an easel.
  const order = deepChimeOrder(env.seed);
  const note = mats.painted(`chime_note_${order.join("")}`, 256, 320, (g) => {
    g.fillStyle = "#3a2a18"; g.fillRect(0, 0, 256, 320);
    g.fillStyle = "#efe6c8"; g.fillRect(16, 16, 224, 288);
    g.fillStyle = "#2a2014"; g.textAlign = "center";
    g.font = "bold 22px Courier New, monospace"; g.fillText("M.E.G. · 9ª", 128, 50);
    g.font = "15px Courier New, monospace"; g.fillText(t("deep.noteBoard"), 128, 78);
    g.font = "bold 26px Courier New, monospace";
    order.forEach((ins, i) => g.fillText(`${i + 1}. ${instrumentName(ins).toUpperCase()}`, 128, 128 + i * 44));
  }, { emissive: 0x2a2416 });
  const nx = (NOTE_SPOT.gx + 0.5) * CS, nz = (NOTE_SPOT.gz + 0.5) * CS;
  // Facing south, toward the tunnel you come up into the camp by.
  batch.add(note, new THREE.PlaneGeometry(0.8, 1.0), mat4(nx, CAVE_Y + 1.45, nz + 0.03, -0.2, 0, 0));
  for (const s of [-0.35, 0.35]) batch.add(mats.wood, new THREE.BoxGeometry(0.05, 1.9, 0.05), mat4(nx + s, CAVE_Y + 0.95, nz, -0.2, 0, 0));
  env.addObstacle(NOTE_SPOT.gx, NOTE_SPOT.gz, nx, nz, 0.4);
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
    // A plaque on a stake with the rock's name, so the note can be followed.
    const plaque = mats.painted(`ins_plaque_${ins.kind}`, 256, 96, (g) => {
      g.fillStyle = "#d8cf9f"; g.fillRect(0, 0, 256, 96);
      g.strokeStyle = "#3a2a10"; g.lineWidth = 6; g.strokeRect(4, 4, 248, 88);
      g.fillStyle = "#3a2a10"; g.font = "bold 40px Courier New, monospace"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(instrumentName(INSTRUMENTS.indexOf(ins)).toUpperCase(), 128, 50);
    }, { emissive: 0x3a3218 });
    // In front of the rock, facing the chamber's middle.
    const south = z > 12.5 * CS;
    const pz = z + (south ? -1.3 : 1.3);
    batch.add(mats.wood, new THREE.BoxGeometry(0.05, 1.0, 0.05), mat4(x + 1.1, CAVE_Y + 0.5, pz));
    batch.add(plaque, new THREE.PlaneGeometry(0.8, 0.3), mat4(x + 1.1, CAVE_Y + 1.05, pz + (south ? -0.03 : 0.03), 0, south ? Math.PI : 0, 0));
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
    // The plate hangs face-down on a wire from the roof; a M.E.G. lantern under it (the flooding gallery has the plate only).
    const py = cell.kind === "gallery" ? roof - 0.35 : Math.min(roof - 1.2, CAVE_Y + 3.7);
    batch.add(mats.iron, new THREE.CylinderGeometry(0.01, 0.01, roof + 1.5 - py, 3), mat4(x, (roof + 1.5 + py) / 2, z));
    batch.add(plate, new THREE.PlaneGeometry(0.9, 0.9), mat4(x, py, z, Math.PI / 2));
    if (cell.kind === "gallery") return;
    const ly = py - 0.45;
    batch.add(mats.iron, new THREE.CylinderGeometry(0.008, 0.008, 0.45, 3), mat4(x + 0.3, py - 0.22, z));
    batch.add(mats.glow("road_lantern", 0xffd28a), new THREE.CylinderGeometry(0.09, 0.09, 0.22, 8), mat4(x + 0.3, ly, z));
    env.registerLight(gx, gz, x + 0.3, ly - 0.2, z, 0xffcf8a, 2.4, 13, 1.3);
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

/** The road's end: a rock face across the alcove's mouth with a plain wooden door in it, light behind. Returns the door. */
function buildExit(k: DeepKit): THREE.Object3D {
  const { batch, mats, env, r } = k;
  const x = (CAVE_EXIT.gx + 0.5) * CS, z0 = CAVE_EXIT.gz * CS;
  const roof = CAVE_Y + 5.5, doorW = 1.3, doorH = 2.3;
  const side = (CS - doorW) / 2;
  for (const s of [-1, 1]) batch.add(mats.rock, rockBox(side, roof - CAVE_Y + 0.6, 0.9, 0.3, r), mat4(x + s * (doorW / 2 + side / 2), (roof + CAVE_Y) / 2, z0));
  batch.add(mats.rock, rockBox(doorW, roof - CAVE_Y - doorH, 0.9, 0.2, r), mat4(x, (roof + CAVE_Y + doorH) / 2, z0));
  for (const s of [-1, 1]) batch.add(mats.wood, new THREE.BoxGeometry(0.12, doorH, 1.0), mat4(x + s * (doorW / 2 + 0.06), CAVE_Y + doorH / 2, z0));
  batch.add(mats.wood, new THREE.BoxGeometry(doorW + 0.24, 0.12, 1.0), mat4(x, CAVE_Y + doorH, z0));
  // Light from beyond: under the door while it's shut, through it once it's open.
  batch.add(mats.glow("exit_light", 0xffe1a8), new THREE.PlaneGeometry(CS - 0.6, CS - 0.6), mat4(x, CAVE_Y + 0.02, z0 + CS / 2, -Math.PI / 2));
  env.registerLight(CAVE_EXIT.gx, CAVE_EXIT.gz, x, CAVE_Y + 1.5, z0 + 2, 0xffd9a0, 2.4, 10, 1.4);
  const door = new THREE.Group();
  const leaf = new THREE.Mesh(k.own(new THREE.BoxGeometry(doorW, doorH - 0.05, 0.08)), mats.wood);
  leaf.position.x = doorW / 2;
  door.add(leaf);
  const knob = new THREE.Mesh(k.own(new THREE.SphereGeometry(0.05, 8, 6)), mats.iron);
  knob.position.set(doorW - 0.15, 0, -0.06);
  door.add(knob);
  door.position.set(x - doorW / 2, CAVE_Y + doorH / 2, z0);
  k.root.add(door);
  return door;
}
