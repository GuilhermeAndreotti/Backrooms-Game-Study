/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's light, haze and sky, following where this explorer is:
 *
 *  - Over the ocean it's broad day: a blue sky with a high sun (TownSky's
 *    dome and lights, with a sea preset), a pale horizon haze the water melts
 *    into, and long views (the camera's far plane opens up).
 *  - Under it, the light is a function of depth: bright turquoise just under
 *    the surface, blue through the Twilight, a deep navy in the Midnight —
 *    dark, not black — and close to black in the Abyss. The sun fades out
 *    with it.
 *  - The caves are dim and warm: lanterns, fungus and an earthy haze, no sun.
 *
 * Purely cosmetic and local. GameEngine reads atmosphere() each frame for its
 * ambient light and fog.
 */

import * as THREE from "three";
import { waterUniforms } from "../Water";
import { TownSky, type SkyLook } from "./townSky";
import { SEA_SURFACE } from "./deepLayout";

export interface Atmosphere { ambient: THREE.Color; intensity: number; fog: THREE.Color; density: number }

/** Where the viewer is, as far as the light is concerned. */
export interface DeepPlace {
  half: 7 | 8;
  /** Eye height (world Y). */
  eye: number;
  submerged: boolean;
}

interface Look { ambient: number; intensity: number; fog: number; density: number; sun: number; fill: number }

const C = (hex: number) => new THREE.Color(hex);
const dir = (azimuth: number, elevation: number) =>
  new THREE.Vector3(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation)).normalize();

/**
 * The sky over Level 7: a clear, bright day. The painted ridges and the ground
 * below the horizon are the horizon's haze (no hills at sea, and the far water
 * past the camera's far plane must melt into the fog).
 */
const SKY_SEA: SkyLook = {
  top: C(0x3a82d8), horizon: C(0xd6ebf5), ground: C(0xd6ebf5), hills: C(0xd6ebf5),
  sunDir: dir(0.9, 0.95), sunColor: C(0xfff3d8), sun: 1, moon: 0, stars: 0, clouds: 0.3, cloudColor: C(0xffffff),
  light: 1.7, fill: 0.9, fillSky: C(0xd8ecff), fillGround: C(0x48aebe),
};

/** Over the water (and in the entrance room): daylight. */
const ABOVE: Look = { ambient: 0xe8f0f4, intensity: 0.55, fog: 0xd6ebf5, density: 0.0055, sun: 1.7, fill: 0.9 };

/** Under the sea, by eye depth (world Y). Between stops the look blends. */
const UNDER: [number, Look][] = [
  [0, { ambient: 0xc4f2f4, intensity: 1.15, fog: 0x4cc2d0, density: 0.026, sun: 1.5, fill: 1.0 }],
  [-5, { ambient: 0x86cadb, intensity: 0.95, fog: 0x2b93ab, density: 0.032, sun: 0.95, fill: 0.65 }],
  [-13, { ambient: 0x4686ad, intensity: 0.65, fog: 0x155a80, density: 0.042, sun: 0.35, fill: 0.28 }],
  [-32, { ambient: 0x21405f, intensity: 0.38, fog: 0x071c30, density: 0.06, sun: 0.03, fill: 0.06 }],
  [-38, { ambient: 0x101c2a, intensity: 0.22, fog: 0x020a12, density: 0.085, sun: 0, fill: 0.02 }],
];

/** The caves: lanterns and fungus, warm haze, no sky. Their flooded parts: a lit, greenish blue. */
const CAVE: Look = { ambient: 0xb8a588, intensity: 1.25, fog: 0x3a3024, density: 0.022, sun: 0, fill: 0 };
const CAVE_WATER: Look = { ambient: 0x74b8ae, intensity: 0.7, fog: 0x1f5550, density: 0.05, sun: 0, fill: 0 };

/** Camera far plane over the ocean (inside it, the sky dome) and elsewhere. */
const FAR_OPEN = 320;
const FAR_CLOSED = 60;

/** What the caves' pools mirror: lantern-lit rock. */
const CAVE_REFLECT = C(0x9a8e78);
/** What the sea mirrors at a grazing look: the sky's blue, not its pale horizon (or it reads as white). */
const SEA_REFLECT = C(0x5f9fcf);

const scratch = { a: new THREE.Color(), b: new THREE.Color() };

function underLook(eye: number, out: Look): Look {
  if (eye >= UNDER[0][0]) return Object.assign(out, UNDER[0][1]);
  for (let i = 1; i < UNDER.length; i++) {
    const [y1, l1] = UNDER[i];
    if (eye >= y1) {
      const [y0, l0] = UNDER[i - 1];
      const t = (y0 - eye) / (y0 - y1);
      out.ambient = scratch.a.setHex(l0.ambient).lerp(scratch.b.setHex(l1.ambient), t).getHex();
      out.fog = scratch.a.setHex(l0.fog).lerp(scratch.b.setHex(l1.fog), t).getHex();
      out.intensity = l0.intensity + (l1.intensity - l0.intensity) * t;
      out.density = l0.density + (l1.density - l0.density) * t;
      out.sun = l0.sun + (l1.sun - l0.sun) * t;
      out.fill = l0.fill + (l1.fill - l0.fill) * t;
      return out;
    }
  }
  return Object.assign(out, UNDER[UNDER.length - 1][1]);
}

export class DeepAtmosphere {
  private readonly sky = new TownSky();
  private readonly look: Atmosphere = { ambient: new THREE.Color(ABOVE.ambient), intensity: ABOVE.intensity, fog: new THREE.Color(ABOVE.fog), density: ABOVE.density };
  private sun = ABOVE.sun;
  private fill = ABOVE.fill;
  private readonly target: Look = { ...ABOVE };
  private readonly targetAmbient = new THREE.Color();
  private readonly targetFog = new THREE.Color();
  private readonly skyLook: SkyLook = { ...SKY_SEA };
  private readonly savedReflect = new THREE.Color();

  constructor(scene: THREE.Scene, private readonly camera: THREE.PerspectiveCamera) {
    scene.add(this.sky.root);
    this.savedReflect.copy(waterUniforms.uReflect.value);
    this.setFar(FAR_OPEN);
  }

  dispose() {
    this.sky.dispose();
    waterUniforms.uReflect.value.copy(this.savedReflect);
    this.setFar(45);
  }

  private setFar(far: number) {
    if (this.camera.far === far) return;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  /** Ambient light, fog colour and density for GameEngine's atmosphere pass. */
  atmosphere(): Readonly<Atmosphere> { return this.look; }

  /** Snaps straight to the look for `place` (arriving, or coming to somewhere else). */
  snap(place: DeepPlace, viewer: THREE.Vector3) {
    this.update(1000, place, viewer);
  }

  update(delta: number, place: DeepPlace, viewer: THREE.Vector3) {
    const ocean = place.half === 7;
    const below = place.submerged || (ocean && place.eye < SEA_SURFACE - 0.05);
    let l: Look;
    if (!ocean) l = place.submerged ? CAVE_WATER : CAVE;
    else if (below) l = underLook(place.eye, this.target);
    else l = ABOVE;

    // Diving changes the light at once; climbing out or walking between places, more gently.
    const k = Math.min(1, delta * (below ? 5 : 1.8));
    this.look.ambient.lerp(this.targetAmbient.setHex(l.ambient), k);
    this.look.intensity += (l.intensity - this.look.intensity) * k;
    this.look.fog.lerp(this.targetFog.setHex(l.fog), k);
    this.look.density += (l.density - this.look.density) * k;
    this.sun += (l.sun - this.sun) * k;
    this.fill += (l.fill - this.fill) * k;

    // The sky: seen only from above the water; its sun and fill light everything the day reaches.
    this.skyLook.light = this.sun;
    this.skyLook.fill = this.fill;
    this.sky.update(delta, viewer, this.skyLook);
    this.sky.setDomeVisible(ocean && !below);
    waterUniforms.uReflect.value.copy(ocean ? SEA_REFLECT : CAVE_REFLECT);
    this.setFar(ocean && !below ? FAR_OPEN : ocean ? FAR_CLOSED * 1.5 : FAR_CLOSED);
  }
}
