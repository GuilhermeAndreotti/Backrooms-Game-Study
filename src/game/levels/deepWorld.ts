/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's geometry (plan: deepLayout.ts), built whole rather than per
 * cell — like Level 94 — and merged per material, so the whole ocean and every
 * cave costs a few dozen draw calls. The halves are built by deepOcean.ts and
 * deepCaves.ts out of deepKit.ts; this class owns the result and drives its
 * moving parts (DeepDirector calls update()/set*()).
 *
 * Seeded (`seed`) set dressing only: nothing here affects collision except the
 * obstacles registered for furniture, pillars and fixtures.
 */

import * as THREE from "three";
import { Batch, DeepMaterials, rng, type DeepBuildEnv, type DeepKit } from "./deepKit";
import { buildOcean, type OceanParts } from "./deepOcean";
import { buildCaves, type CaveParts } from "./deepCaves";
import { GALLERY_ROOF, SUMP } from "./deepLayout";

export type { DeepBuildEnv } from "./deepKit";

export class DeepWorld {
  readonly root = new THREE.Group();
  private readonly owned: (THREE.Material | THREE.Texture | THREE.BufferGeometry)[] = [];
  private readonly ocean: OceanParts;
  private readonly caves: CaveParts;
  /** The room's seed (which house holds the key, the instruments' order). */
  readonly seed: number;
  private gateOpen = 0;
  private gateWant = false;
  private doorOpen = 0;
  private doorWant = false;
  private readonly instrumentFlash: number[];
  private clock = 0;

  constructor(env: DeepBuildEnv) {
    this.seed = env.seed;
    const kit: DeepKit = {
      batch: new Batch(),
      root: this.root,
      mats: new DeepMaterials(env.kit),
      env,
      r: rng(env.seed ^ 0x7e8a),
      own: (x) => { this.owned.push(x); return x; },
    };
    this.ocean = buildOcean(kit);
    this.caves = buildCaves(kit);
    kit.batch.flush(this.root);
    this.instrumentFlash = this.caves.instrumentGlow.map(() => 0);
  }

  // ---------------------------------------------------------------------
  // Room state
  // ---------------------------------------------------------------------

  setLadder(down: boolean) {
    this.ocean.ladder.visible = down;
    this.ocean.ladderCoil.visible = !down;
  }

  setSumpOpen(open: boolean) {
    this.gateWant = open;
    this.ocean.padlock.visible = !open;
  }

  /** The key has been taken from its table. */
  setKeyTaken(taken: boolean) { this.ocean.key.visible = !taken; }

  /** The door at the road's end swings open. */
  setDoorOpen(open: boolean) { this.doorWant = open; }

  setValves(turned: ReadonlySet<number>) {
    this.ocean.valveLamps.forEach((lamp, i) => lamp.color.setHex(turned.has(i) ? 0x3dff8a : 0xff3a22));
  }

  setRadio(on: boolean) { this.caves.radioLamp.color.setHex(on ? 0x3dff6a : 0x551111); }

  /** World Y of the gallery's water (null: drained). */
  setTide(level: number | null) {
    const tide = this.caves.tideWater;
    tide.visible = level !== null;
    if (level !== null) tide.position.y = Math.min(level, GALLERY_ROOF - 0.02) + 0.01;
  }

  /** A rock instrument just rang: it glows for a moment. */
  flashInstrument(index: number) {
    if (index >= 0 && index < this.instrumentFlash.length) this.instrumentFlash[index] = 1;
  }

  /** Spins a valve wheel a little (it's being turned). */
  turnValve(index: number, delta: number) {
    this.ocean.valveWheels[index]?.rotateZ(delta * 4);
  }

  // ---------------------------------------------------------------------
  // Per frame
  // ---------------------------------------------------------------------

  update(delta: number) {
    this.clock += delta;
    // The gate slides up into the roof over two seconds.
    const want = this.gateWant ? 1 : 0;
    if (this.gateOpen !== want) {
      this.gateOpen = Math.max(0, Math.min(1, this.gateOpen + Math.sign(want - this.gateOpen) * delta * 0.5));
      this.ocean.gate.position.y = SUMP.floor + this.gateOpen * (SUMP.roof - SUMP.floor - 0.2);
    }
    const door = this.doorWant ? 1 : 0;
    if (this.doorOpen !== door) {
      this.doorOpen = Math.max(0, Math.min(1, this.doorOpen + Math.sign(door - this.doorOpen) * delta * 0.6));
      this.caves.door.rotation.y = -this.doorOpen * 1.7 * (1 - 0.5 * (1 - this.doorOpen)); // swings in, slowing
    }
    // The key turns slowly on its table, glinting.
    if (this.ocean.key.visible) this.ocean.key.rotation.y += delta * 0.6;
    for (const g of this.caves.guides) {
      const t = this.clock * 0.5 + g.phase;
      g.sprite.position.set(g.baseX + Math.sin(t) * (g.lure ? 2.2 : 1.2), g.y + Math.sin(t * 1.7) * 0.25, g.baseZ + Math.cos(t * 0.8) * (g.lure ? 1.6 : 0.8));
      (g.sprite.material as THREE.SpriteMaterial).opacity = 0.65 + 0.35 * Math.sin(t * 3);
    }
    for (const h of this.caves.hands) {
      const s = Math.max(0, Math.sin(this.clock * 0.6 + h.phase));
      h.obj.position.y = h.baseY + s * 1.0;
      h.obj.rotation.z = Math.sin(this.clock * 1.3 + h.phase) * 0.25;
    }
    this.caves.instrumentGlow.forEach((m, i) => {
      const f = this.instrumentFlash[i];
      if (f > 0) this.instrumentFlash[i] = Math.max(0, f - delta * 0.7);
      m.color.setRGB(0.2 + f * 0.6, 0.33 + f * 0.65, 0.4 + f * 0.6);
    });
  }

  dispose() {
    this.root.removeFromParent();
    // Merged batches own their geometry; materials and textures are the map's (shared kit) or in `owned`.
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.matrixAutoUpdate === false) mesh.geometry.dispose();
    });
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
  }
}
