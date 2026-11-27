/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's residents (plan: levels/deepLayout.ts):
 *
 *  - TINY (Entity 720): the upper ocean's hunter — Daylight and Twilight. It
 *    hunts by ear and is matched only by the Thing; a loud enough noise close
 *    to it (a banged pipe, a slammed valve) stuns it and drives it off.
 *  - THING (the Thing on Level 7): the deep's — Midnight and the top of the
 *    Abyss. Its eyes are made for the dark: a flashlight draws it from far
 *    away, but a beam held on its face up close drives it back.
 *    The two keep out of each other's water, which is why the band where
 *    Twilight meets Midnight is the safest place in the ocean.
 *  - WRANGLER: a serpent with a man's smiling face that burrows through the
 *    rock between the caves and only comes out of it close to its prey. It
 *    feels footsteps; water and Hollow Nest are out of its reach.
 *  - ARACHNID: the hive's spiders. Territorial: each keeps to its nest
 *    (a leash, see WanderingEntity.leash) and none can swim.
 *
 * The swimmers' height is set per frame by DeepDirector (WanderingEntity.swimY),
 * kept within their band; whether one can catch you depends on your depth
 * being in its band too (GameEngine's catch check).
 */

import * as THREE from "three";
import { EntityType } from "../../shared/entityTypes";
import { bake, teeth } from "./anatomy";
import { anatomicalEye } from "./eyes";
import type { MobDefinition, MobSenseCtx } from "./types";
import { TWILIGHT_BOTTOM, deepCellAt, deepInOcean, DEEP_CELL } from "../levels/deepLayout";

const EYE = 1.6;
const dir = new THREE.Vector3();

/** Whether the explorer is looking right at a point (narrow cone). */
function lookedAt(c: MobSenseCtx, x: number, y: number, z: number, cone = 0.9): boolean {
  if (!c.cameraDir) return false;
  dir.set(x - c.playerX, y - (c.playerY ?? EYE), z - c.playerZ).normalize();
  return c.cameraDir.dot(dir) > cone;
}

/** The cell kind under the explorer, on Levels 7 & 8. */
function kindUnder(c: MobSenseCtx) {
  return deepCellAt(Math.floor(c.playerX / DEEP_CELL), Math.floor(c.playerZ / DEEP_CELL))?.kind;
}

export const tiny: MobDefinition = {
  type: EntityType.TINY,
  baseSpeed: 1.2,
  baseHeight: 0,
  strideLength: 2.4,
  stepWeight: 0,
  bobFreq: 1.4, bobAmp: 0.25,
  speechBubbleLocalY: 1.4,
  forcedChaseSpeed: 2.8,
  catchRadius: 2.1,

  build(c) {
    const V = c.V;
    const skin = c.smat("tiny_skin", () => new THREE.MeshStandardMaterial({ color: 0x8c9a94, roughness: 0.45 }));
    const dark = c.smat("tiny_dark", () => new THREE.MeshStandardMaterial({ color: 0x2b3431, roughness: 0.6 }));
    // A long, pale swimmer: a round head too big for it, a torso that becomes a tail, long webbed arms.
    const spine = c.joint("spine", 0, 0, 0);
    bake(c, spine, skin, "tiny_body", (p) => {
      p.blob(V(0, 0, 0.6), 0.55, [1.0, 0.9, 1.05]); // the head
      p.blob(V(0, -0.05, 0), 0.42, [1.1, 0.8, 1.4]);
      p.chain([V(0, -0.05, -0.4), V(0, -0.02, -1.0), V(0, 0.05, -1.6), V(0, 0.1, -2.1)], 0.32, 0.08);
    });
    bake(c, spine, dark, "tiny_fins", (p) => {
      p.blade(V(0, 0.1, -2.0), V(0, 0.45, -2.6), 0.5, 0.02);
      p.blade(V(0, 0.1, -2.0), V(0, -0.3, -2.6), 0.4, 0.02);
      for (let i = 0; i < 6; i++) p.spike(V(0, 0.3 - i * 0.02, -0.2 - i * 0.3), V(0, 0.55 - i * 0.03, -0.35 - i * 0.3), 0.04, 4);
    });
    // Tiny eyes in that huge head (it barely needs them).
    anatomicalEye(c, spine, V(-0.18, 0.12, 1.05), 0.035, 0x111111);
    anatomicalEye(c, spine, V(0.18, 0.12, 1.05), 0.035, 0x111111);
    const jaw = c.joint("jaw", 0, -0.25, 0.75, spine);
    bake(c, jaw, dark, "tiny_jaw", (p) => p.blob(V(0, -0.3, 0.9), 0.32, [1.1, 0.35, 0.8]));
    bake(c, jaw, c.smat("tiny_teeth", () => new THREE.MeshStandardMaterial({ color: 0xe8e2cf, roughness: 0.4 })), "tiny_teeth", (p) => teeth(p, V(0, -0.22, 1.05), 0.22, 0.2, 12, 0.08, true, 0.012));
    for (const s of [-1, 1]) {
      const arm = c.joint(s < 0 ? "armL" : "armR", s * 0.38, -0.05, 0.15, spine);
      c.limbIn(arm, skin, V(s * 0.38, -0.05, 0.15), V(s * 0.95, -0.3, 0.6), 0.09, 0.8);
      bake(c, arm, dark, `tiny_hand_${s}`, (p) => p.blade(V(s * 0.95, -0.3, 0.6), V(s * 1.15, -0.35, 1.0), 0.35, 0.02));
    }
  },

  animate(c) {
    const t = c.time;
    const swim = 0.6 + c.move * 0.8 + (c.chasing ? 0.6 : 0);
    const spine = c.joints.spine;
    if (spine) { spine.rotation.y = Math.sin(t * 2.4 * swim) * 0.12; spine.rotation.x = Math.sin(t * 1.2) * 0.05; }
    const jaw = c.joints.jaw;
    if (jaw) jaw.rotation.x = c.chasing ? 0.35 + Math.sin(t * 7) * 0.12 : 0.05;
    for (const [name, s] of [["armL", -1], ["armR", 1]] as const) {
      const a = c.joints[name];
      if (a) a.rotation.set(Math.sin(t * 2.4 * swim + (s > 0 ? Math.PI : 0)) * 0.5, 0, s * Math.sin(t * 2.4 * swim) * 0.3);
    }
  },

  /**
   * By ear: any noise near the explorer within earshot of it starts a hunt; a
   * long memory keeps it searching. It never leaves its water: someone deeper
   * than the Twilight zone isn't prey (the director keeps it from swimming down).
   */
  sense(c) {
    // Only prey in its own water: not in the caves (their floor is deep, but it isn't the sea), not below the Twilight.
    if (!deepInOcean(c.playerX, c.playerZ) || (c.playerY ?? 0) < TWILIGHT_BOTTOM) return { chasing: false, speed: 1.0, scratch: Math.max(0, c.scratch - c.delta) };
    const bus = c.noiseBus;
    let heard = false;
    if (bus && c.distanceMeters < 34) {
      for (const e of bus.near(c.playerX, c.playerZ, 6)) {
        if (bus.now - e.atS < 1.2 && e.loudness > 0.15) { heard = true; break; }
      }
    }
    const memory = heard ? 5 : Math.max(0, c.scratch - c.delta);
    if (heard || memory > 0 || c.distanceMeters < 5) return { chasing: true, speed: 2.8, scratch: memory, agitated: true };
    return { chasing: false, speed: 1.2, scratch: 0, agitated: false };
  },

  radar: { color: "#9fb8b0", strokeColor: "#4d6b62", labelKey: "radar.tiny" },
};

export const thing: MobDefinition = {
  type: EntityType.THING,
  baseSpeed: 0.9,
  baseHeight: 0,
  strideLength: 3,
  stepWeight: 0,
  bobFreq: 0.7, bobAmp: 0.35,
  speechBubbleLocalY: 2,
  forcedChaseSpeed: 2.6,
  catchRadius: 2.6,

  build(c) {
    const V = c.V;
    const hide = c.smat("thing_hide", () => new THREE.MeshStandardMaterial({ color: 0x14100f, roughness: 0.5 }));
    const lure = c.smat("thing_eye", () => new THREE.MeshBasicMaterial({ color: 0xbfe9ff, toneMapped: false }));
    const spine = c.joint("spine", 0, 0, 0);
    // A vast, dark body; a long jaw of needle teeth; dozens of pale eyes.
    bake(c, spine, hide, "thing_body", (p) => {
      p.blob(V(0, 0, 0), 1.3, [1.0, 0.8, 1.6]);
      p.blob(V(0, -0.2, 1.7), 0.8, [1.1, 0.7, 1.2]);
      p.chain([V(0, 0, -1.5), V(0, 0.15, -3.0), V(0, 0.3, -4.2)], 0.9, 0.15);
      for (const s of [-1, 1]) p.blade(V(s * 1.0, -0.2, 0.2), V(s * 2.6, -0.6, -0.8), 1.4, 0.05);
    });
    const jaw = c.joint("jaw", 0, -0.55, 1.2, spine);
    bake(c, jaw, hide, "thing_jaw", (p) => p.blob(V(0, -0.75, 2.2), 0.6, [1.0, 0.3, 1.5]));
    const fang = c.smat("thing_teeth", () => new THREE.MeshStandardMaterial({ color: 0xd8d4c4, roughness: 0.3 }));
    bake(c, jaw, fang, "thing_lower_teeth", (p) => teeth(p, V(0, -0.6, 2.6), 0.42, 0.9, 16, 0.35, true, 0.03));
    bake(c, spine, fang, "thing_upper_teeth", (p) => teeth(p, V(0, -0.45, 2.55), 0.44, 0.9, 16, 0.4, false, 0.03));
    bake(c, spine, lure, "thing_eyes", (p) => {
      for (let i = 0; i < 26; i++) {
        const a = i * 2.399963, row = (i % 5) / 5;
        p.blob(V(Math.cos(a) * (0.6 + row * 0.5), 0.35 + Math.sin(a) * 0.35, 1.9 - row * 1.4), 0.05 + (i % 3) * 0.02);
      }
    });
  },

  animate(c) {
    const t = c.time;
    const spine = c.joints.spine;
    if (spine) { spine.rotation.y = Math.sin(t * 0.9) * 0.08; spine.rotation.z = Math.sin(t * 0.6) * 0.05; }
    const jaw = c.joints.jaw;
    if (jaw) jaw.rotation.x = c.chasing ? 0.4 + Math.sin(t * 3) * 0.15 : 0.08 + Math.sin(t * 0.5) * 0.04;
  },

  /**
   * By light: a flashlight below the Twilight zone draws it from far away;
   * in the dark it finds only who is right on top of it. A beam held on its
   * eyes up close makes it recoil (scratch counts the recoil down).
   */
  sense(c) {
    const recoil = Math.max(0, c.scratch - c.delta);
    if (!deepInOcean(c.playerX, c.playerZ) || (c.playerY ?? 0) > TWILIGHT_BOTTOM) return { chasing: false, speed: 0.9, scratch: recoil };
    if (c.isFlashlightOn && c.distanceMeters < 10 && lookedAt(c, c.entityPos.x, c.entityPos.y, c.entityPos.z, 0.88)) {
      return { chasing: false, speed: 1.8, scratch: 6, agitated: true };
    }
    if (recoil > 0) return { chasing: false, speed: 1.6, scratch: recoil, agitated: true };
    const sees = c.isFlashlightOn ? c.distanceMeters < 26 : c.distanceMeters < 4;
    return sees ? { chasing: true, speed: 2.6, scratch: 0, agitated: true } : { chasing: false, speed: 0.9, scratch: 0, agitated: false };
  },

  radar: { color: "#bfe9ff", strokeColor: "#3b5f73", labelKey: "radar.thing" },
};

export const wrangler: MobDefinition = {
  type: EntityType.WRANGLER,
  baseSpeed: 1.6,
  baseHeight: 0.9,
  strideLength: 3,
  stepWeight: 0,
  bobFreq: 1, bobAmp: 0.05,
  speechBubbleLocalY: 1.4,
  forcedChaseSpeed: 3.4,
  catchRadius: 1.9,

  build(c) {
    const V = c.V;
    const scale = c.smat("wrangler_scale", () => new THREE.MeshStandardMaterial({ color: 0x3e3329, roughness: 0.7 }));
    const face = c.smat("wrangler_face", () => new THREE.MeshStandardMaterial({ color: 0xc49f86, roughness: 0.55 }));
    const eye = c.smat("wrangler_eye", () => new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
    // A chain of segments behind a human head; each segment its own joint, so it can undulate.
    let parent: THREE.Object3D | undefined;
    for (let i = 0; i < 9; i++) {
      const z = -i * 0.75;
      const seg = c.joint(`seg${i}`, 0, 0, z, parent);
      bake(c, seg, scale, `wrangler_seg${i}`, (p) => p.blob(V(0, 0, z - 0.35), 0.48 - i * 0.03, [1, 0.9, 1.15]));
      parent = seg;
    }
    const head = c.joint("head", 0, 0.15, 0.25, c.joints.seg0);
    bake(c, head, face, "wrangler_head", (p) => {
      p.blob(V(0, 0.25, 0.55), 0.42, [0.85, 1.0, 0.85]);
      p.blob(V(0, 0.05, 0.85), 0.12, [1, 0.8, 1]); // the nose
    });
    // The smile: too wide, too many teeth.
    bake(c, head, c.smat("wrangler_teeth", () => new THREE.MeshStandardMaterial({ color: 0xf2eee0, roughness: 0.3 })), "wrangler_smile", (p) => teeth(p, V(0, -0.08, 0.86), 0.28, 0.12, 14, 0.05, false, 0.012));
    bake(c, head, eye, "wrangler_eyes", (p) => { p.blob(V(-0.14, 0.32, 0.88), 0.07); p.blob(V(0.14, 0.32, 0.88), 0.07); });
  },

  animate(c) {
    const t = c.time * (c.chasing ? 3.4 : 1.8);
    for (let i = 0; i < 9; i++) {
      const seg = c.joints[`seg${i}`];
      if (seg) seg.rotation.y = Math.sin(t - i * 0.7) * 0.28 * (0.4 + c.move * 0.6);
    }
    const head = c.joints.head;
    if (head) head.rotation.set(-c.lookPitch * 0.5, c.lookYaw * 0.6, 0);
  },

  /** It feels footsteps through the rock: running carries far, sneaking barely. Water and the camp end the hunt. */
  sense(c) {
    const kind = kindUnder(c);
    if (kind === "pool" || kind === "gallery" || kind === "camp" || kind === "stairs" || kind === undefined) {
      return { chasing: false, speed: 1.6, scratch: 0, agitated: false };
    }
    const reach = c.playerState === "running" ? 22 : c.playerState === "walking" ? 11 : c.playerState === "crouching" ? 3.5 : 6;
    const memory = c.distanceMeters < reach ? 3 : Math.max(0, c.scratch - c.delta);
    if (memory > 0) return { chasing: true, speed: 3.4, scratch: memory, agitated: true };
    return { chasing: false, speed: 1.6, scratch: 0, agitated: false };
  },

  // It moves through rock: the radar can't tell it from the ground.
  radar: { color: "#a1836c", strokeColor: "#4c3a2a", labelKey: "radar.wrangler" },
};

export const arachnid: MobDefinition = {
  type: EntityType.ARACHNID,
  baseSpeed: 0.8,
  baseHeight: 0.35,
  strideLength: 0.9,
  stepWeight: 0.15,
  bobFreq: 9, bobAmp: 0.015,
  speechBubbleLocalY: 0.6,
  forcedChaseSpeed: 4.2,
  catchRadius: 1.3,

  build(c) {
    const V = c.V;
    const chitin = c.smat("spider_chitin", () => new THREE.MeshStandardMaterial({ color: 0x1b1612, roughness: 0.45 }));
    const eye = c.smat("spider_eye", () => new THREE.MeshBasicMaterial({ color: 0xff3320, toneMapped: false }));
    const body = c.joint("body", 0, 0, 0);
    bake(c, body, chitin, "spider_body", (p) => {
      p.blob(V(0, 0.05, 0.15), 0.22, [1, 0.7, 1.1]);
      p.blob(V(0, 0.12, -0.35), 0.34, [1, 0.85, 1.25]);
      for (let i = 0; i < 2; i++) p.spike(V((i ? 1 : -1) * 0.06, -0.02, 0.33), V((i ? 1 : -1) * 0.04, -0.14, 0.42), 0.03, 4); // fangs
    });
    bake(c, body, eye, "spider_eyes", (p) => { for (let i = 0; i < 8; i++) p.blob(V(-0.09 + (i % 4) * 0.06, 0.13 + Math.floor(i / 4) * 0.04, 0.33), 0.018); });
    for (let i = 0; i < 4; i++) {
      for (const s of [-1, 1]) {
        const z = 0.25 - i * 0.12;
        const hip = c.joint(`leg${i}${s < 0 ? "L" : "R"}`, s * 0.15, 0.05, z, body);
        const knee = V(s * 0.55, 0.32, z + (1.5 - i) * 0.1);
        c.limbIn(hip, chitin, V(s * 0.15, 0.05, z), knee, 0.03, 0.8);
        c.limbIn(hip, chitin, knee, V(s * 0.85, -0.33, z + (1.5 - i) * 0.18), 0.022, 0.5);
      }
    }
  },

  animate(c) {
    const t = c.phase;
    for (let i = 0; i < 4; i++) {
      for (const s of ["L", "R"]) {
        const leg = c.joints[`leg${i}${s}`];
        if (!leg) continue;
        const ph = t + i * 1.5 + (s === "L" ? 0 : Math.PI);
        leg.rotation.set(Math.max(0, Math.sin(ph)) * 0.3 * c.move, Math.cos(ph) * 0.35 * c.move, 0);
      }
    }
    const body = c.joints.body;
    if (body) body.rotation.x = c.observe * -0.25;
  },

  /** Anything that comes near the nest is attacked; nobody in the water is (they can't swim). Its leash keeps it home. */
  sense(c) {
    const kind = kindUnder(c);
    if (kind === "pool" || kind === "gallery" || kind === "stairs") return { chasing: false, speed: 0.8, agitated: false };
    if (c.distanceMeters < 9) return { chasing: true, speed: 4.2, agitated: true };
    return { chasing: false, speed: 0.8, agitated: c.distanceMeters < 14 };
  },

  radar: { color: "#d9452f", strokeColor: "#6b1a10", labelKey: "radar.arachnid" },
};
