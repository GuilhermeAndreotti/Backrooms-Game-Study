/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Draws traces of earlier expeditions (src/shared/traces.ts): a dropped,
 * dirty yellow pack with a dead flashlight beside it, where some explorer —
 * from any room, any time — died on this level. Maps differ per seed, so each
 * trace is snapped to the nearest cell an explorer could stand on.
 * Walking up to one tells you whose it was and what got them.
 *
 * Built from a couple of shared geometries/materials (no lights), so a level's
 * handful of packs costs next to nothing.
 */

import * as THREE from "three";
import { pbr } from "../pbr/material";
import { t } from "../../i18n";
import type { Trace } from "../../shared/traces";

export interface TraceHost {
  scene: THREE.Scene;
  /** The current map's grid dimensions (read live: the map changes every level). */
  grid(): { cellSize: number; gridSize: number };
  walkable(gx: number, gz: number): boolean;
  floorAt(x: number, z: number): number;
  notify(text: string): void;
}

const READ_RADIUS = 2.2;

let sharedGeo: { bag: THREE.BufferGeometry; flap: THREE.BufferGeometry; torch: THREE.BufferGeometry } | null = null;
let sharedMat: { bag: THREE.Material; strap: THREE.Material; torch: THREE.Material } | null = null;

function assets() {
  if (!sharedGeo) {
    sharedGeo = {
      bag: new THREE.BoxGeometry(0.42, 0.26, 0.3),
      flap: new THREE.BoxGeometry(0.44, 0.05, 0.2),
      torch: new THREE.CylinderGeometry(0.03, 0.035, 0.24, 8),
    };
  }
  if (!sharedMat) {
    sharedMat = {
      bag: pbr("fabric", pbr("leather", pbr("darkMetal", new THREE.MeshStandardMaterial({ color: 0x8a7425, roughness: 0.9 })))),
      strap: pbr("leather", new THREE.MeshStandardMaterial({ color: 0x2b2620, roughness: 0.8 })),
      torch: pbr("darkMetal", new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.4, metalness: 0.6 })),
    };
  }
  return { geo: sharedGeo, mat: sharedMat };
}

interface Marker {
  group: THREE.Group;
  trace: Trace;
  read: boolean;
}

export class TraceMarkers {
  private markers: Marker[] = [];
  private level = -1;

  constructor(private readonly host: TraceHost) {}

  /** Replaces the markers with `traces` for `level` (ignored if the explorer has moved on since). */
  apply(level: number, currentLevel: number, traces: Trace[]) {
    if (level !== currentLevel) return;
    this.clear();
    this.level = level;
    const { geo, mat } = assets();
    const taken = new Set<string>();
    for (const tr of traces) {
      const cell = this.snap(tr.x, tr.z, taken);
      if (!cell) continue;
      taken.add(`${cell[0]},${cell[1]}`);
      const cs = this.host.grid().cellSize;
      // Somewhere inside the cell, not dead centre, deterministically per trace.
      const jitter = ((tr.at % 997) / 997 - 0.5) * cs * 0.4;
      const x = (cell[0] + 0.5) * cs + jitter, z = (cell[1] + 0.5) * cs - jitter;
      const group = new THREE.Group();
      const bag = new THREE.Mesh(geo.bag, mat.bag);
      bag.position.y = 0.13;
      bag.rotation.z = 0.25;
      const flap = new THREE.Mesh(geo.flap, mat.strap);
      flap.position.set(0, 0.27, -0.04);
      flap.rotation.z = 0.25;
      const torch = new THREE.Mesh(geo.torch, mat.torch);
      torch.rotation.z = Math.PI / 2;
      torch.position.set(0.38, 0.035, 0.18);
      group.add(bag, flap, torch);
      group.rotation.y = (tr.at % 628) / 100;
      group.position.set(x, this.host.floorAt(x, z), z);
      group.userData.trace = true;
      this.host.scene.add(group);
      this.markers.push({ group, trace: tr, read: false });
    }
  }

  private snap(x: number, z: number, taken: Set<string>): [number, number] | null {
    const { cellSize: cs, gridSize: n } = this.host.grid();
    const gx0 = Math.max(2, Math.min(n - 3, Math.floor(x / cs)));
    const gz0 = Math.max(2, Math.min(n - 3, Math.floor(z / cs)));
    for (let r = 0; r < 8; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const gx = gx0 + dx, gz = gz0 + dz;
          if (gx < 2 || gz < 2 || gx >= n - 2 || gz >= n - 2 || taken.has(`${gx},${gz}`)) continue;
          if (this.host.walkable(gx, gz)) return [gx, gz];
        }
      }
    }
    return null;
  }

  /** Call every frame with the local explorer's position. */
  update(px: number, pz: number) {
    for (const m of this.markers) {
      if (m.read) continue;
      if (Math.hypot(m.group.position.x - px, m.group.position.z - pz) < READ_RADIUS) {
        m.read = true;
        this.host.notify(t(`trace.${m.trace.cause}` as "trace.sanity", { name: m.trace.name }));
      }
    }
  }

  clear() {
    for (const m of this.markers) this.host.scene.remove(m.group);
    this.markers = [];
    this.level = -1;
  }
}
