/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's game logic that isn't geometry (deepWorld.ts), light
 * (deepAtmosphere.ts) or a mob's senses (mobs/deepMobs.ts), kept out of
 * GameEngine:
 *
 *  - The two halves in order: everyone starts in the ocean (7), finds the
 *    sump gate's key in the drowned houses, unlocks the gate and swims through
 *    to the caves (8), where the instruments, rung in the order of the camp's
 *    note, open the door at the 9th Road's end. The objective follows that
 *    chain; the field radio lets a group that got split hear each other.
 *  - The ocean: breath that runs out faster the deeper you are, the cold, the
 *    zones announced as you sink through them, and the Abyss — stay too deep
 *    and you black out and come to in the caves.
 *  - The caves: a weak flashlight on a draining battery (the camp recharges
 *    it), bad air, the Hands of Tar, and the tide in the gallery.
 *  - The shared puzzle, all room state through the server (deep_action /
 *    deep_state): the key, the sump's lock, the rock instruments and their
 *    order (their sound also travels through the mountain and lures Tiny),
 *    the door they open, the rope ladder, the three valves that drain the
 *    gallery, and the radio.
 *  - The ocean's hunters, on the world authority: where Tiny and the Thing
 *    swim (each kept to its band), a lure, and a stun from a banged pipe.
 *  - The way out: the alcove behind that door (an ordinary exit cell, GameEngine's).
 */

import * as THREE from "three";
import { t } from "../../i18n";
import { unlockAchievement } from "../../utils/achievements";
import type { AudioManager } from "../AudioManager";
import type { PlayerBodyEvent, PlayerController } from "../PlayerController";
import type { ProceduralMap } from "../ProceduralMap";
import type { NoiseSource } from "../systems/noiseBus";
import type { WanderingEntity } from "../WanderingEntity";
import type { WaterRipples } from "../Water";
import { EntityType } from "../../shared/entityTypes";
import type { DeepWorld } from "./deepWorld";
import { DeepAtmosphere, type Atmosphere, type DeepPlace } from "./deepAtmosphere";
import { instrumentName } from "./deepCaves";
import {
  CAVE_EXIT, CHARGER_SPOT, DEEP_CELL, HOUSES, INSTRUMENTS, LADDER_SPOT, LURE_SPOT, MIDNIGHT_BOTTOM, NOTE_SPOT, PIPE_RING,
  RADIO_SPOT, RING_PILLARS, SHELF, SPAWN_8, SUMP_LOCK, TWILIGHT_BOTTOM, VALVES, VALVE_Y, CAVE_Y,
  deepCellAt, deepChimeOrder, deepKeyHouse, deepZoneAt, setTideLevel, tideLevel, tidePhase, type DeepCell, type DeepZone,
} from "./deepLayout";

/** Seconds of air near the surface; each zone below spends it faster. */
const BREATH_SECONDS = 55;
const ZONE_BREATH: Record<DeepZone, number> = { air: 1, daylight: 1, twilight: 1.3, midnight: 1.75, abyss: 3 };
/** The caves' flooded pool and gallery: cold, but not the deep sea. */
const CAVE_BREATH = 1.2;
const BREATH_REFILL = 2.6;
const DROWN_SECONDS = 4.5;
/** Seconds you can stay in the Abyss before it takes you. */
const ABYSS_SECONDS = 3;
/** Seconds of flashlight a full battery gives in the caves. */
const BATTERY_SECONDS = 360;
/** Seconds in a tar pool before the hands drag you under. */
const TAR_SECONDS = 2.4;
/** Where the Abyss leaves you: cave cells along the 9th Road. */
const ABYSS_WAKE: [number, number][] = [[63, 26], [79, 33], [71, 24], [79, 38]];

export type DeepAction = "key" | "ladder" | "valve" | "sump" | "instrument" | "radio";

export interface DeepState {
  /** The sump gate's key has been found (the group's). */
  key: boolean;
  /** Instruments rung in the right order so far. */
  chimes: number;
  /** The door at the 9th Road's end is open. */
  doorOpen: boolean;
  ladder: boolean;
  valves: number[];
  sumpOpen: boolean;
  radio: boolean;
  /** Seconds since the room entered the level (the tide's clock). */
  elapsed: number;
  /** Seconds left of an instrument's lure. */
  lure: number;
}

export interface DeepHost {
  audio: AudioManager;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  map(): ProceduralMap;
  player(): PlayerController;
  ripples(): WaterRipples | null;
  notify(text: string): void;
  breath(value: number | null): void;
  objective(text: string | null): void;
  noise(x: number, z: number, loudness: number, source: NoiseSource): void;
  /** Out of air, or taken by the Abyss or the tar: lose sanity and come to at (x, z). */
  rescue(x: number, z: number, sanityLoss: number): void;
  drainSanity(amount: number): void;
  inactive(): boolean;
  authority(): boolean;
  entities(): WanderingEntity[];
  send(action: DeepAction, index?: number): void;
  shake(amount: number): void;
}

const cellCenter = (gx: number, gz: number) => ({ x: (gx + 0.5) * DEEP_CELL, z: (gz + 0.5) * DEEP_CELL });

export class DeepDirector {
  private state: DeepState = { key: false, chimes: 0, doorOpen: false, ladder: false, valves: [], sumpOpen: false, radio: false, elapsed: 0, lure: 0 };
  private readonly atmos: DeepAtmosphere;
  private readonly viewer = new THREE.Vector3();
  private readonly place: DeepPlace = { half: 7, eye: 0, submerged: false };
  private placed = false;

  // Breath and the deep
  breath = 1;
  underwater = 0;
  airDanger = 0;
  private drowning = 0;
  private abyssTimer = 0;
  private pulseTimer = 0;
  private breathShown = false;
  private wasHeld = false;
  private readonly lastDry = new THREE.Vector3();
  private hasDry = false;

  // The caves
  private battery = 1;
  private batteryWarned = 1;
  private tarTimer = 0;
  private gasNotice = 0;

  // Notices, sounds, objective
  private readonly seen = new Set<string>();
  private wakeNotice = "";
  private wakeTimer = 0;
  private bangCooldown = 0;
  private rumbleTimer = 0;
  private ambienceTimer = 8;
  private lastObjective: string | null = null;
  /** Valve wheels being cranked (index -> seconds left), predicted locally. */
  private readonly cranking = new Map<number, number>();

  /** The house with the key, and the instruments' order (both from the room's seed). */
  private readonly keyHouse: { gx: number; gz: number };
  private readonly chimeOrder: number[];

  constructor(private readonly world: DeepWorld, private readonly host: DeepHost) {
    host.scene.add(world.root);
    this.keyHouse = HOUSES[deepKeyHouse(world.seed)];
    this.chimeOrder = deepChimeOrder(world.seed);
    this.atmos = new DeepAtmosphere(host.scene, host.camera);
    this.applyState(this.state);
  }

  dispose() {
    this.world.root.removeFromParent();
    this.atmos.dispose();
    this.host.breath(null);
    this.host.objective(null);
    this.host.audio.setUnderwater(0);
    if (this.wasHeld) this.host.audio.holdBreath(false);
  }

  // -------------------------------------------------------------------
  // Room state
  // -------------------------------------------------------------------

  applyState(s: DeepState) {
    const map = this.host.map();
    const opened = s.sumpOpen && !this.state.sumpOpen;
    const drained = s.valves.length >= VALVES.length && this.state.valves.length < VALVES.length;
    const ladder = s.ladder && !this.state.ladder;
    const radio = s.radio && !this.state.radio;
    const keyFound = s.key && !this.state.key;
    const door = s.doorOpen && !this.state.doorOpen;
    const chimed = !s.doorOpen && s.chimes !== this.state.chimes;
    const prevChimes = this.state.chimes;
    this.state = { ...s, valves: [...s.valves] };
    map.deepLadderDown = s.ladder;
    map.deepSumpOpen = s.sumpOpen;
    map.deepDoorOpen = s.doorOpen;
    this.world.setLadder(s.ladder);
    this.world.setSumpOpen(s.sumpOpen);
    this.world.setKeyTaken(s.key);
    this.world.setDoorOpen(s.doorOpen);
    if (keyFound) { this.host.notify(t("deep.keyFound")); this.host.audio.playTerminalBeep(true); }
    if (door) { this.host.notify(t("deep.doorOpen")); this.host.audio.playGrind("shutter", 0, 0.8); }
    else if (chimed) this.host.notify(s.chimes > prevChimes ? t("deep.chimeOk", { n: s.chimes }) : t("deep.chimeWrong"));
    this.world.setValves(new Set(s.valves));
    this.world.setRadio(s.radio);
    if (opened) { this.host.notify(t("deep.sumpOpen")); this.host.audio.playGrind("bars", 0, 0.9); }
    if (drained) this.host.notify(t("deep.drained"));
    if (ladder) this.host.notify(t("deep.ladderDown"));
    if (radio) this.host.notify(t("deep.radioOn"));
  }

  /** An instrument rang somewhere in the caves (every client hears the rock carry it). */
  instrumentRang(index: number) {
    const ins = INSTRUMENTS[index];
    if (!ins) return;
    this.world.flashInstrument(index);
    const p = this.host.player().position;
    const c = cellCenter(ins.gx, ins.gz);
    const inOcean = this.half(p.x, p.z) === 7;
    // In the caves you hear it ring; in the ocean, far off, through the mountain.
    this.host.audio.playTownSound("bell", 0, inOcean ? 0.35 : Math.max(0.15, 1 - Math.hypot(p.x - c.x, p.z - c.z) / 60));
    if (inOcean) this.once("lure", "deep.lureHeard");
  }

  get radioOn(): boolean { return this.state.radio; }

  /** Which half a world position is in (undefined: rock). */
  half(x: number, z: number): 7 | 8 | undefined {
    return deepCellAt(Math.floor(x / DEEP_CELL), Math.floor(z / DEEP_CELL))?.half;
  }

  /** Ambient light, fog colour and density for GameEngine's atmosphere pass. */
  atmosphere(): Readonly<Atmosphere> { return this.atmos.atmosphere(); }

  /** How much of the flashlight works here: a weaker lamp in the caves, nothing on a dead battery. */
  flashlightFactor(): { intensity: number; range: number } {
    const p = this.host.player().position;
    if (this.half(p.x, p.z) !== 8) return { intensity: 1, range: 1 };
    if (this.battery <= 0) return { intensity: 0, range: 0.4 };
    // Flickering as it dies.
    const dying = this.battery < 0.15 && Math.random() < 0.08 ? 0.25 : 1;
    return { intensity: 0.8 * dying, range: 0.85 };
  }

  // -------------------------------------------------------------------
  // Per frame
  // -------------------------------------------------------------------

  update(delta: number) {
    const player = this.host.player();
    const { x, z } = player.position;
    const eye = player.position.y;
    const cell = deepCellAt(Math.floor(x / DEEP_CELL), Math.floor(z / DEEP_CELL));
    const half = cell?.half ?? 7;
    const active = !this.host.inactive();

    this.updateSharedClock(delta);
    if (cell && active) this.announce(cell, eye, player.submerged);
    this.updateBreath(delta, cell, eye, active);
    this.updateHazards(delta, cell, active);
    this.updateBattery(delta, half, active);
    this.updateWater(delta, eye);

    if (this.wakeTimer > 0) {
      this.wakeTimer -= delta;
      if (this.wakeTimer <= 0 && this.wakeNotice) this.host.notify(t(this.wakeNotice as "deep.wake"));
    }
    if (this.bangCooldown > 0) this.bangCooldown -= delta;

    this.place.half = half;
    this.place.eye = eye;
    this.place.submerged = player.submerged;
    this.host.camera.getWorldPosition(this.viewer);
    if (!this.placed) { this.atmos.snap(this.place, this.viewer); this.placed = true; }
    else this.atmos.update(delta, this.place, this.viewer);

    this.updateWrangler(delta);
    this.updateAmbience(delta, half, player.submerged);
    this.updateObjective(half);
    if (this.host.authority()) this.driveSwimmers();
  }

  /** The tide (a shared clock) and the moving parts. */
  private updateSharedClock(delta: number) {
    this.state.elapsed += delta;
    if (this.state.lure > 0) this.state.lure = Math.max(0, this.state.lure - delta);
    const drained = this.state.valves.length >= VALVES.length;
    const level = drained ? null : tideLevel(tidePhase(this.state.elapsed));
    setTideLevel(level);
    this.world.setTide(level);
    this.world.update(delta);
    for (const [i, left] of this.cranking) {
      this.world.turnValve(i, delta);
      if (left - delta <= 0) this.cranking.delete(i); else this.cranking.set(i, left - delta);
    }
  }

  private updateBreath(delta: number, cell: DeepCell | undefined, eye: number, active: boolean) {
    const player = this.host.player();
    const map = this.host.map();
    const { x, z } = player.position;
    const ocean = cell?.half === 7;
    const zone = deepZoneAt(eye);
    const under = player.submerged && active;
    if (under) {
      const pace = player.state === "running" ? 1.5 : player.state === "idle" ? 0.8 : 1;
      const rate = pace * (ocean ? ZONE_BREATH[zone] : CAVE_BREATH);
      this.breath = Math.max(0, this.breath - (delta * rate) / BREATH_SECONDS);
    } else {
      this.breath = Math.min(1, this.breath + delta / BREATH_REFILL);
      this.drowning = 0;
    }
    if (under !== this.wasHeld) { this.host.audio.holdBreath(under); this.wasHeld = under; }
    // The last dry ground you stood on: where running out of air leaves you.
    if (cell && !player.swimming && !player.climbing && map.waterSurfaceAt(x, z) === null && cell.kind !== "tar" && cell.kind !== "gas") {
      this.lastDry.set(x, 0, z);
      this.hasDry = true;
    }
    if (under && this.breath <= 0) {
      this.drowning += delta;
      if (this.drowning >= DROWN_SECONDS) this.blackOut("drown");
    }
    // The Abyss.
    if (active && ocean && zone === "abyss") {
      this.abyssTimer += delta;
      this.host.shake(0.01 + this.abyssTimer * 0.01);
      if (this.abyssTimer >= ABYSS_SECONDS) this.blackOut("abyss");
    } else {
      this.abyssTimer = Math.max(0, this.abyssTimer - delta * 2);
    }
    const low = Math.max(0, 1 - this.breath / 0.35);
    const danger = under ? Math.max(low, this.drowning / DROWN_SECONDS, this.abyssTimer / ABYSS_SECONDS) : this.abyssTimer / ABYSS_SECONDS;
    this.airDanger += (danger - this.airDanger) * Math.min(1, delta * 3);
    if (under && low > 0) {
      this.pulseTimer -= delta;
      if (this.pulseTimer <= 0) { this.host.audio.playDrownPulse(low); this.pulseTimer = 1.25 - low * 0.65; }
    }
    const show = under || this.breath < 0.98;
    if (show || this.breathShown) { this.host.breath(show ? this.breath : null); this.breathShown = show; }
    // The sea is cold enough to wear you down the longer you stay in it.
    if (active && ocean && map.waterSurfaceAt(x, z) !== null && (player.swimming || player.submerged)) {
      this.host.drainSanity(0.0035 * (zone === "midnight" || zone === "abyss" ? 1.6 : 1) * delta);
    }
  }

  /** Bad air and the Hands of Tar. */
  private updateHazards(delta: number, cell: DeepCell | undefined, active: boolean) {
    const player = this.host.player();
    if (active && cell?.kind === "gas") {
      this.host.drainSanity(0.012 * delta);
      player.stamina = Math.max(0, player.stamina - 0.12 * delta);
      this.gasNotice -= delta;
      if (this.gasNotice <= 0) { this.host.notify(t("deep.gas")); this.gasNotice = 12; }
    }
    if (active && cell?.kind === "tar" && player.footY < CAVE_Y + 0.3) {
      this.tarTimer += delta;
      player.stamina = Math.max(0, player.stamina - 0.6 * delta);
      this.host.shake(0.02 * this.tarTimer);
      if (this.tarTimer > 0.4 && this.tarTimer - delta <= 0.4) this.host.notify(t("deep.tarGrab"));
      if (this.tarTimer >= TAR_SECONDS) {
        this.tarTimer = 0;
        this.host.audio.playEntityCatchSound(0.5);
        const at = cellCenter(SPAWN_8.gx, SPAWN_8.gz);
        this.wake("deep.tarWake", at.x, at.z, 0.25);
      }
    } else {
      this.tarTimer = Math.max(0, this.tarTimer - delta);
    }
  }

  /** The flashlight's battery drains in the caves only (the ocean's dark is the point). */
  private updateBattery(delta: number, half: 7 | 8, active: boolean) {
    if (half !== 8 || !active || !this.host.player().isFlashlightOn) return;
    this.battery = Math.max(0, this.battery - delta / BATTERY_SECONDS);
    for (const mark of [0.5, 0.2, 0]) {
      if (this.battery <= mark && this.batteryWarned > mark) {
        this.batteryWarned = mark;
        this.host.notify(t(mark === 0 ? "deep.batteryDead" : "deep.batteryLow", { n: Math.round(mark * 100) }));
      }
    }
  }

  /** Under water: the muffled sound, bubbles, and the noise a diver makes. */
  private updateWater(delta: number, eye: number) {
    const player = this.host.player();
    const map = this.host.map();
    const { x, z } = player.position;
    this.underwater += ((player.submerged ? 1 : 0) - this.underwater) * Math.min(1, delta * 8);
    this.host.audio.setUnderwater(this.underwater);
    if (player.submerged && Math.random() < delta * 1.4) {
      const surface = Math.min(player.waterSurface ?? eye + 1, map.ceilingAt(x, z) - 0.05);
      this.host.ripples()?.bubble(x, eye - 0.1, z, surface, 2);
      this.host.noise(x, z, 0.12, "water");
    }
  }

  private once(key: string, msg: Parameters<typeof t>[0]) {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.host.notify(t(msg));
  }

  private announce(cell: DeepCell, eye: number, submerged: boolean) {
    const kind = cell.kind;
    if (cell.half === 7) {
      if (kind === "room") this.once("room", "deep.room");
      if (submerged) {
        const zone = deepZoneAt(eye);
        if (zone === "twilight") this.once("twilight", "deep.zoneTwilight");
        if (zone === "midnight") this.once("midnight", "deep.zoneMidnight");
        if (zone === "abyss") this.once("abyss", "deep.zoneAbyss");
      } else if (kind === "sea") this.once("sea", "deep.zoneDaylight");
      if (kind === "island") this.once("island", "deep.island");
      if (kind === "platform") this.once("ring", "deep.ring");
      if (kind === "house" || (kind === "sea" && cell.floor === SHELF.floor)) this.once("houses", "deep.houses");
    } else {
      this.once("caves", "deep.caves");
      if (kind === "camp") this.once("camp", "deep.camp");
      if (kind === "lane") this.once("lane", "deep.lane");
      if (kind === "hive") this.once("hive", "deep.hive");
      if (kind === "gallery" || kind === "stairs") this.once("gallery", "deep.gallery");
    }
  }

  private blackOut(kind: "drown" | "abyss") {
    this.drowning = 0;
    this.breath = 1;
    this.airDanger = 0;
    this.abyssTimer = 0;
    if (kind === "abyss" && !this.state.sumpOpen) {
      // Before the way into the caves is open, the Abyss gives you back to the surface.
      const at = this.hasDry ? this.lastDry : this.host.player().position;
      this.wake("deep.abyssSurface", at.x, at.z, 0.2);
      return;
    }
    if (kind === "abyss") {
      // The Abyss doesn't kill: you come to somewhere in the caves, far from where you were.
      const [sx, sz] = ABYSS_WAKE[Math.floor(Math.random() * ABYSS_WAKE.length)];
      const at = cellCenter(sx, sz);
      this.wake("deep.abyssWake", at.x, at.z, 0.2);
      unlockAchievement("deep_abyss");
      return;
    }
    const at = this.hasDry ? this.lastDry : this.host.player().position;
    this.wake("deep.wake", at.x, at.z, 0.18);
  }

  private wake(notice: string, x: number, z: number, loss: number) {
    this.host.rescue(x, z, loss);
    this.wakeNotice = notice;
    this.wakeTimer = 0.9;
    this.placed = false; // somewhere else entirely: snap the light to it
  }

  /** The Wrangler, moving through the rock nearby: the ground trembles and dust falls. */
  private updateWrangler(delta: number) {
    const p = this.host.player().position;
    let nearest = Infinity;
    for (const e of this.host.entities()) {
      if (e.type !== EntityType.WRANGLER) continue;
      nearest = Math.min(nearest, Math.hypot(e.mesh.position.x - p.x, e.mesh.position.z - p.z));
    }
    if (nearest > 16) return;
    const k = 1 - nearest / 16;
    this.host.shake(0.008 * k);
    this.rumbleTimer -= delta;
    if (this.rumbleTimer <= 0) {
      this.rumbleTimer = 2.5 - k * 1.5;
      this.host.audio.playThunder(0.25 + k * 0.5);
      this.once("wrangler", "deep.wrangler");
    }
  }

  private updateAmbience(delta: number, half: 7 | 8, submerged: boolean) {
    this.ambienceTimer -= delta;
    if (this.ambienceTimer > 0) return;
    this.ambienceTimer = 10 + Math.random() * 16;
    const list: ("drip" | "knock" | "creak" | "splash" | "gurgle" | "boom")[] = half === 8 ? ["drip", "drip", "creak", "knock", "gurgle"] : submerged ? ["gurgle", "boom", "creak"] : ["splash", "splash", "drip"];
    this.host.audio.playPoolEvent(list[Math.floor(Math.random() * list.length)], (Math.random() * 2 - 1) * 0.9, 0.3 + Math.random() * 0.35);
  }

  private updateObjective(half: 7 | 8) {
    const s = this.state;
    const drained = s.valves.length >= VALVES.length;
    let key: Parameters<typeof t>[0];
    if (half === 7) key = !s.key ? "deep.obj7.key" : !s.sumpOpen ? "deep.obj7.gate" : "deep.obj7.sump";
    else key = !s.doorOpen ? "deep.obj8.chimes" : !drained ? "deep.obj8.tide" : "deep.obj8.road";
    const text = t(key, { valves: s.valves.length, n: s.chimes });
    if (text !== this.lastObjective) { this.lastObjective = text; this.host.objective(text); }
  }

  // -------------------------------------------------------------------
  // The ocean's hunters (world authority)
  // -------------------------------------------------------------------

  private driveSwimmers() {
    const map = this.host.map();
    const bus = map.noiseBus;
    const t0 = this.state.elapsed;
    for (const e of this.host.entities()) {
      if (e.type !== EntityType.TINY && e.type !== EntityType.THING) continue;
      const pos = e.mesh.position;
      const floor = map.getFloorHeightAt(pos.x, pos.z);
      const tiny = e.type === EntityType.TINY;
      // Each keeps to its own band of water: Tiny above Twilight's floor, the Thing below it.
      const top = tiny ? -1.2 : TWILIGHT_BOTTOM - 1.5;
      const bottom = Math.max(floor + 1.4, tiny ? TWILIGHT_BOTTOM + 1.2 : MIDNIGHT_BOTTOM + 0.5);
      const want = e.chasingNow ? e.targetY - 0.4 : (top + bottom) / 2 + Math.sin(t0 * 0.3 + e.netId) * (top - bottom) * 0.3;
      e.swimY = Math.max(Math.min(want, top), Math.min(bottom, top));
      if (!tiny) continue;
      // A loud bang close to Tiny stuns it and sends it off.
      if (bus && e.calmTimer <= 0) {
        for (const ev of bus.near(pos.x, pos.z, 11)) {
          if (ev.loudness >= 0.95 && bus.now - ev.atS < 0.4) {
            e.calmTimer = 8;
            const away = Math.atan2(pos.z - ev.z, pos.x - ev.x);
            e.goalOverride = [Math.round(pos.x / DEEP_CELL + Math.cos(away) * 10), Math.round(pos.z / DEEP_CELL + Math.sin(away) * 10)];
            break;
          }
        }
      }
      // The instruments' sound, carried through the mountain, draws it away.
      if (this.state.lure > 0) {
        e.goalOverride = [LURE_SPOT.gx, LURE_SPOT.gz];
        e.calmTimer = Math.max(e.calmTimer, Math.min(this.state.lure, 1));
      } else if (e.calmTimer <= 0) {
        e.goalOverride = null;
      }
    }
  }

  // -------------------------------------------------------------------
  // Interactions (E)
  // -------------------------------------------------------------------

  private near(gx: number, gz: number, reach: number, y?: number, yReach = 2.5): boolean {
    const p = this.host.player().position;
    const c = cellCenter(gx, gz);
    if (Math.hypot(p.x - c.x, p.z - c.z) > reach) return false;
    return y === undefined || Math.abs(p.y - y) < yReach;
  }

  private ladderInReach(): boolean { return !this.state.ladder && this.near(LADDER_SPOT.gx, LADDER_SPOT.gz, 2.6); }
  private keyInReach(): boolean { return !this.state.key && this.near(this.keyHouse.gx, this.keyHouse.gz, 2.3, SHELF.floor + 1.2, 2.2); }
  private lockInReach(): boolean { return !this.state.sumpOpen && this.near(SUMP_LOCK.gx, SUMP_LOCK.gz, 3, SUMP_LOCK.y + 1); }
  private noteInReach(): boolean { return this.near(NOTE_SPOT.gx, NOTE_SPOT.gz, 2.4); }
  /** In front of the shut door at the road's end (the cell before the alcove). */
  private doorInReach(): boolean { return !this.state.doorOpen && this.near(CAVE_EXIT.gx, CAVE_EXIT.gz - 1, 2.2); }
  private valveInReach(): number {
    return VALVES.findIndex(([gx, gz], i) => !this.state.valves.includes(i) && !this.cranking.has(i) && this.near(gx, gz, 3.4, VALVE_Y));
  }
  private instrumentInReach(): number { return INSTRUMENTS.findIndex((ins) => this.near(ins.gx, ins.gz, 2.6)); }
  private radioInReach(): boolean { return !this.state.radio && this.near(RADIO_SPOT.gx, RADIO_SPOT.gz, 2.4); }
  private chargerInReach(): boolean { return this.battery < 0.98 && this.near(CHARGER_SPOT.gx, CHARGER_SPOT.gz, 2.4); }
  private pillarInReach(): boolean {
    return this.bangCooldown <= 0 && RING_PILLARS.some(([ox, oz]) => this.near(PIPE_RING.gx + ox, PIPE_RING.gz + oz, 2.8, VALVE_Y - 3, 6));
  }

  interactionPrompt(): string | null {
    if (this.host.inactive()) return null;
    if (this.ladderInReach()) return t("act.deepLadder");
    if (this.keyInReach()) return t("act.deepKey");
    if (this.lockInReach()) return t(this.state.key ? "act.deepSump" : "act.deepLocked");
    if (this.valveInReach() >= 0) return t("act.deepValve");
    if (this.noteInReach()) return t("act.deepNote");
    if (this.doorInReach()) return t("act.deepDoorLocked");
    if (this.instrumentInReach() >= 0) return t("act.deepInstrument");
    if (this.radioInReach()) return t("act.deepRadio");
    if (this.chargerInReach()) return t("act.deepCharge");
    if (this.pillarInReach()) return t("act.deepBang");
    return null;
  }

  interact(): boolean {
    if (this.host.inactive()) return false;
    const p = this.host.player().position;
    const audio = this.host.audio;
    if (this.ladderInReach()) {
      audio.playLadderRung();
      this.host.send("ladder");
      return true;
    }
    if (this.keyInReach()) {
      this.host.send("key");
      return true;
    }
    if (this.lockInReach()) {
      if (!this.state.key) { this.host.notify(t("deep.gateLocked")); return true; }
      audio.playGrind("bars", 0, 0.8);
      this.host.noise(p.x, p.z, 0.8, "prop");
      this.host.send("sump");
      return true;
    }
    if (this.noteInReach()) {
      this.host.notify(t("deep.note", { order: this.chimeOrder.map((i) => instrumentName(i)).join(" → ") }));
      return true;
    }
    if (this.doorInReach()) {
      this.host.notify(t("deep.doorLocked"));
      return true;
    }
    const valve = this.valveInReach();
    if (valve >= 0) {
      const [gx, gz] = VALVES[valve];
      const c = cellCenter(gx, gz);
      this.cranking.set(valve, 1.5);
      audio.playGrind("shutter", 0, 0.7);
      // Cranking a rusted valve is loud: whatever hunts by ear hears it.
      this.host.noise(c.x, c.z, 0.75, "prop");
      this.host.send("valve", valve);
      return true;
    }
    const ins = this.instrumentInReach();
    if (ins >= 0) {
      this.host.noise(p.x, p.z, 0.9, "prop");
      this.host.send("instrument", ins);
      return true;
    }
    if (this.radioInReach()) {
      audio.playTerminalBeep(true);
      this.host.send("radio");
      return true;
    }
    if (this.chargerInReach()) {
      this.battery = 1;
      this.batteryWarned = 1;
      audio.playTerminalBeep(true);
      this.host.notify(t("deep.charged"));
      return true;
    }
    if (this.pillarInReach()) {
      // A blow on the giant pipe: loud enough to stun Tiny if it's close.
      this.bangCooldown = 6;
      audio.playKingThud(1, 0);
      this.host.noise(p.x, p.z, 1, "prop");
      return true;
    }
    return false;
  }

  /** Sound for what the body did in the water (shared with the Poolrooms' conventions). */
  onBodyEvent(kind: PlayerBodyEvent, strength: number) {
    const player = this.host.player();
    const audio = this.host.audio;
    const { x, z } = player.position;
    const surface = player.waterSurface;
    const ripples = this.host.ripples();
    switch (kind) {
      case "stroke":
        audio.playSwimStroke(player.submerged, strength);
        if (!player.submerged && surface !== null) {
          ripples?.spawn(x, z, 0.45 + strength * 0.3, strength > 0.8, surface);
          this.host.noise(x, z, strength > 0.8 ? 0.55 : 0.22, "water");
        }
        break;
      case "dive": audio.playDive(strength); this.host.noise(x, z, 0.25, "water"); break;
      case "surface": {
        const gasp = Math.max(0, 1 - this.breath / 0.5);
        audio.playSurface(gasp);
        if (surface !== null) ripples?.spawn(x, z, 0.6, false, surface);
        this.host.noise(x, z, gasp > 0.3 ? 0.45 + gasp * 0.3 : 0.12, "water");
        break;
      }
      case "splash":
        audio.playSplash(strength);
        if (surface !== null) ripples?.spawn(x, z, Math.min(1.5, strength + 0.3), true, surface);
        this.host.noise(x, z, Math.min(1, 0.5 + strength * 0.35), "water");
        break;
      case "land": audio.playLand(strength, surface !== null); this.host.noise(x, z, Math.min(1, 0.35 + strength * 0.18), "fall"); break;
      case "climb": audio.playLadderRung(); break;
      case "hoist": audio.playHoist(); break;
    }
  }
}
