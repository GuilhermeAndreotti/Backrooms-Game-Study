/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Low-sanity hallucinations — purely local and different for every explorer,
 * so "what are *you* seeing?" becomes a real question in a co-op group. None
 * of this touches replicated state (it can't desync anything) and none of it
 * can hurt you; it only lies.
 *
 *  - A teammate who isn't there: a full copy of a real teammate's explorer —
 *    their suit, face, wardrobe and name tag — standing at the edge of your
 *    light, watching. Look straight at it for a moment, or get close, and it
 *    is gone. (Below ~35% sanity.)
 *  - Phantom radar blips: a contact that drifts toward you and vanishes.
 *  - Phantom footsteps behind you, and teammates' voices cutting in and out
 *    (the host applies Voip.setDistortion with `voiceDistortion`).
 *
 * Uses Math.random on purpose: these are per-client by design.
 */

import * as THREE from "three";

export interface HallucinationTeammate {
  id: string;
  name: string;
  build(): THREE.Group;
}

export interface HallucinationHost {
  scene: THREE.Scene;
  camera: THREE.Camera;
  /** World XZ of the local explorer. */
  player(): { x: number; z: number; floorY: number };
  /** Real teammates on this level to impersonate (empty when playing alone). */
  teammates(): HallucinationTeammate[];
  /** Whether an explorer could stand at this world position. */
  walkable(x: number, z: number): boolean;
  /** Whether there's a clear line of sight between two points (cheap grid test). */
  sightClear(ax: number, az: number, bx: number, bz: number): boolean;
  /** Frees an avatar built by a teammate's build() (and removes it from the scene). */
  dispose(group: THREE.Group): void;
  footsteps(pan: number): void;
  whisper(pan: number): void;
}

export interface RadarPhantom {
  x: number;
  z: number;
}

/** Sanity below which each effect may start. */
const FAKE_TEAMMATE_SANITY = 0.35;
const PHANTOM_BLIP_SANITY = 0.5;
const FOOTSTEP_SANITY = 0.45;

interface FakeTeammate {
  group: THREE.Group;
  /** Seconds the player has kept it in the middle of their view. */
  stared: number;
  life: number;
}

const scratchDir = new THREE.Vector3();
const scratchTo = new THREE.Vector3();

export class Hallucinations {
  private fake: FakeTeammate | null = null;
  private fakeCooldown = 25;
  private blipCooldown = 12;
  private stepCooldown = 15;
  public phantoms: (RadarPhantom & { vx: number; vz: number; life: number })[] = [];
  /** 0..1: how badly teammates' voices break up right now. */
  public voiceDistortion = 0;

  constructor(private readonly host: HallucinationHost) {}

  /** Call every frame with the local explorer's sanity (0..1) and whether they're alive and embodied. */
  update(delta: number, sanity: number, active: boolean) {
    const insanity = active ? Math.max(0, 1 - sanity) : 0;
    this.voiceDistortion = active ? Math.max(0, Math.min(1, (0.5 - sanity) / 0.4)) : 0;
    if (!active) {
      this.clear();
      return;
    }
    this.updateFake(delta, sanity);
    this.updatePhantoms(delta, sanity, insanity);
    this.updateFootsteps(delta, sanity);
  }

  private updateFake(delta: number, sanity: number) {
    const p = this.host.player();
    if (this.fake) {
      const f = this.fake;
      f.life -= delta;
      const dx = f.group.position.x - p.x, dz = f.group.position.z - p.z;
      const dist = Math.hypot(dx, dz);
      // It always faces you.
      f.group.rotation.y = Math.atan2(-dx, -dz);
      this.host.camera.getWorldDirection(scratchDir);
      scratchTo.set(dx, 0, dz).normalize();
      const looking = scratchDir.x * scratchTo.x + scratchDir.z * scratchTo.z > 0.93;
      f.stared = looking ? f.stared + delta : Math.max(0, f.stared - delta * 0.5);
      if (f.stared > 0.7 || dist < 4 || f.life <= 0 || sanity > FAKE_TEAMMATE_SANITY + 0.1) this.removeFake();
      return;
    }
    if (sanity >= FAKE_TEAMMATE_SANITY) return;
    this.fakeCooldown -= delta;
    if (this.fakeCooldown > 0) return;
    // Lower sanity, more often (every ~20-45 s).
    this.fakeCooldown = 20 + 25 * (sanity / FAKE_TEAMMATE_SANITY) + Math.random() * 10;
    const mates = this.host.teammates();
    if (mates.length === 0) return;
    const mate = mates[Math.floor(Math.random() * mates.length)];
    const spot = this.pickSpot(p.x, p.z, 9, 16);
    if (!spot) return;
    const group = mate.build();
    group.position.set(spot.x, p.floorY, spot.z);
    group.userData.hallucination = true;
    this.host.scene.add(group);
    this.fake = { group, stared: 0, life: 14 };
  }

  /** A walkable spot `min..max` m away with a clear line of sight from the player, preferring off to the side. */
  private pickSpot(px: number, pz: number, min: number, max: number): { x: number; z: number } | null {
    this.host.camera.getWorldDirection(scratchDir);
    for (let i = 0; i < 24; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = min + Math.random() * (max - min);
      const x = px + Math.cos(ang) * r, z = pz + Math.sin(ang) * r;
      // Right in front is too obvious; behind is never seen. The edge of view is where it belongs.
      const facing = (Math.cos(ang) * scratchDir.x + Math.sin(ang) * scratchDir.z) / Math.max(1e-6, Math.hypot(scratchDir.x, scratchDir.z));
      if (facing > 0.9 || facing < 0.1) continue;
      if (this.host.walkable(x, z) && this.host.sightClear(px, pz, x, z)) return { x, z };
    }
    return null;
  }

  private updatePhantoms(delta: number, sanity: number, insanity: number) {
    const p = this.host.player();
    for (const ph of this.phantoms) {
      ph.x += ph.vx * delta;
      ph.z += ph.vz * delta;
      ph.life -= delta;
    }
    this.phantoms = this.phantoms.filter((ph) => ph.life > 0 && Math.hypot(ph.x - p.x, ph.z - p.z) > 2.5);
    if (sanity >= PHANTOM_BLIP_SANITY) return;
    this.blipCooldown -= delta * (0.5 + insanity);
    if (this.blipCooldown > 0) return;
    this.blipCooldown = 10 + Math.random() * 12;
    const ang = Math.random() * Math.PI * 2;
    const r = 14 + Math.random() * 8;
    const x = p.x + Math.cos(ang) * r, z = p.z + Math.sin(ang) * r;
    const speed = 1.5 + Math.random() * 1.5;
    this.phantoms.push({ x, z, vx: -Math.cos(ang) * speed, vz: -Math.sin(ang) * speed, life: 4 + Math.random() * 3 });
  }

  private updateFootsteps(delta: number, sanity: number) {
    if (sanity >= FOOTSTEP_SANITY) return;
    this.stepCooldown -= delta;
    if (this.stepCooldown > 0) return;
    this.stepCooldown = 14 + Math.random() * 16;
    const pan = Math.random() < 0.5 ? -0.7 : 0.7;
    if (Math.random() < 0.65) this.host.footsteps(pan);
    else this.host.whisper(pan);
  }

  private removeFake() {
    if (!this.fake) return;
    this.host.dispose(this.fake.group);
    this.fake = null;
  }

  clear() {
    this.removeFake();
    this.phantoms = [];
    this.voiceDistortion = 0;
  }

  dispose() {
    this.clear();
  }
}
