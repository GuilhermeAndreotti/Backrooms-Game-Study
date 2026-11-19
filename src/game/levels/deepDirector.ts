/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's game logic that isn't geometry (deepWorld.ts) or a mob's
 * senses (mobs/deepMobs.ts), kept out of GameEngine:
 *
 *  - The two halves at once: which one this explorer is in, the objective for
 *    it, and the field radio that lets the halves hear each other.
 *  - The ocean: breath that runs out faster the deeper you are, the cold, the
 *    zones announced as you sink through them, the dark of Midnight, and the
 *    Abyss — stay too deep and you black out and come to in the caves.
 *  - The caves: a weak flashlight on a draining battery (the camp recharges
 *    it), bad air, the Hands of Tar, and the tide in the gallery.
 *  - The shared puzzle, all room state through the server (deep_action /
 *    deep_state): the rope ladder, the three valves that drain the gallery,
 *    the sump's gate (a wheel on either side), the rock instruments (their
 *    sound travels through the mountain and lures Tiny away from the pipe
 *    ring) and the radio.
 *  - The ocean's hunters, on the world authority: where Tiny and the Thing
 *    swim (each kept to its band), a lure, and a stun from a banged pipe.
 *  - The ways out: the trapdoor in the pipe ring (here) and the 9th Road's end
 *    (an ordinary exit cell, GameEngine's).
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
import {
  CHARGER_SPOT, DEEP_CELL, INSTRUMENTS, LADDER_SPOT, LURE_SPOT, MIDNIGHT_BOTTOM, PIPE_RING, RADIO_SPOT, RING_PILLARS,
  SPAWN_8, SUMP_WHEEL_CAVE, SUMP_WHEEL_SEA, TWILIGHT_BOTTOM, VALVES, VALVE_Y, CAVE_Y,
  deepCellAt, deepZoneAt, setTideLevel, tideLevel, tidePhase, type DeepZone,
} from "./deepLayout";

/** Seconds of air near the surface; each zone below spends it faster. */
const BREATH_SECONDS = 55;
const ZONE_BREATH: Record<DeepZone, number> = { air: 1, daylight: 1, twilight: 1.3, midnight: 1.75, abyss: 3 };
const BREATH_REFILL = 2.6;
const DROWN_SECONDS = 4.5;
/** Seconds you can stay in the Abyss before it takes you. */
const ABYSS_SECONDS = 3;
/** Seconds of flashlight a full battery gives in the caves. */
const BATTERY_SECONDS = 210;
/** Seconds in a tar pool before the hands drag you under. */
const TAR_SECONDS = 2.4;

export type DeepAction = "ladder" | "valve" | "sump" | "instrument" | "radio";

export interface DeepState {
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
  /** The ocean's way out (the trapdoor). */
  escape(): void;
  shake(amount: number): void;
}

interface Atmosphere { ambient: THREE.Color; intensity: number; fog: THREE.Color; density: number }

/** Light and haze per place: the dim natural light over the water, the black deep, the caves. */
const LOOK: Record<"surface" | DeepZone | "cave", { ambient: number; intensity: number; fog: number; density: number }> = {
  surface: { ambient: 0x9aa4a6, intensity: 0.9, fog: 0x4a5558, density: 0.018 },
  air: { ambient: 0x9aa4a6, intensity: 0.9, fog: 0x4a5558, density: 0.018 },
  daylight: { ambient: 0x5f8c96, intensity: 0.7, fog: 0x1f4a52, density: 0.07 },
  twilight: { ambient: 0x2a4a63, intensity: 0.35, fog: 0x0b1f2e, density: 0.1 },
  midnight: { ambient: 0x0a1018, intensity: 0.08, fog: 0x010204, density: 0.14 },
  abyss: { ambient: 0x050608, intensity: 0.03, fog: 0x000000, density: 0.2 },
  cave: { ambient: 0x3a342c, intensity: 0.16, fog: 0x07060a, density: 0.06 },
};

export class DeepDirector {
  private state: DeepState = { ladder: false, valves: [], sumpOpen: false, radio: false, elapsed: 0, lure: 0 };
  breath = 1;
  private drowning = 0;
  private abyssTimer = 0;
  private pulseTimer = 0;
  underwater = 0;
  airDanger = 0;
  private lastDry = new THREE.Vector3();
  private hasDry = false;
  private battery = 1;
  private batteryWarned = 1;
  private tarTimer = 0;
  private gasNotice = 0;
  private readonly seen = new Set<string>();
  private breathShown = false;
  private wasHeld = false;
  private wakeNotice = "";
  private wakeTimer = 0;
  private bangCooldown = 0;
  private rumbleTimer = 0;
  private ambienceTimer = 8;
  private lastObjective: string | null = null;
  private readonly look: Atmosphere;
  /** Valve wheels being cranked (index -> seconds left), predicted locally. */
  private cranking = new Map<number, number>();

  constructor(private readonly world: DeepWorld, private readonly host: DeepHost) {
    host.scene.add(world.root);
    const l = LOOK.surface;
    this.look = { ambient: new THREE.Color(l.ambient), intensity: l.intensity, fog: new THREE.Color(l.fog), density: l.density };
    this.applyState(this.state);
  }

  dispose() {
    this.world.root.removeFromParent();
    this.host.breath(null);
    this.host.objective(null);
    this.host.audio.setUnderwater(0);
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
    this.state = { ...s, valves: [...s.valves] };
    map.deepLadderDown = s.ladder;
    map.deepSumpOpen = s.sumpOpen;
    this.world.setLadder(s.ladder);
    this.world.setSumpOpen(s.sumpOpen);
    this.world.setValves(new Set(s.valves));
    this.world.setRadio(s.radio);
    if (opened) { this.host.notify(t("deep.sumpOpen")); this.host.audio.playGrind("bars", 0, 0.9); }
    if (drained) this.host.notify(t("deep.drained"));
    if (ladder) this.host.notify(t("deep.ladderDown"));
    if (radio) this.host.notify(t("deep.radioOn"));
  }

  /** An instrument rang somewhere in the caves (every client hears the rock carry it). */
  instrumentRang(index: number) {
    this.world.flashInstrument(index);
    const p = this.host.player().position;
    const ins = INSTRUMENTS[index];
    if (!ins) return;
    const x = (ins.gx + 0.5) * DEEP_CELL, z = (ins.gz + 0.5) * DEEP_CELL;
    const d = Math.hypot(p.x - x, p.z - z);
    const inOcean = this.half(p.x, p.z) === 7;
    // In the caves you hear it ring; in the ocean, far off, through the mountain.
    this.host.audio.playTownSound("bell", 0, inOcean ? 0.35 : Math.max(0.15, 1 - d / 60));
    if (inOcean && !this.seen.has("lure")) { this.seen.add("lure"); this.host.notify(t("deep.lureHeard")); }
  }

  get radioOn(): boolean { return this.state.radio; }

  /** Which half a world position is in (undefined: rock). */
  half(x: number, z: number): 7 | 8 | undefined {
    return deepCellAt(Math.floor(x / DEEP_CELL), Math.floor(z / DEEP_CELL))?.half;
  }

  // -------------------------------------------------------------------
  // Per frame
  // -------------------------------------------------------------------

  update(delta: number) {
    const map = this.host.map();
    const player = this.host.player();
    const { x, z } = player.position;
    const eye = player.position.y;
    const gx = Math.floor(x / DEEP_CELL), gz = Math.floor(z / DEEP_CELL);
    const cell = deepCellAt(gx, gz);
    const active = !this.host.inactive();

    // --- The tide (shared clock) and the moving parts ------------------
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

    // --- Where you are -------------------------------------------------
    if (cell && active) this.announce(cell.half, cell.kind, eye, player.submerged);

    // --- Breath --------------------------------------------------------
    const zone = deepZoneAt(eye);
    const under = player.submerged && active;
    if (under) {
      const rate = (player.state === "running" ? 1.5 : player.state === "idle" ? 0.8 : 1) * ZONE_BREATH[zone];
      this.breath = Math.max(0, this.breath - (delta * rate) / BREATH_SECONDS);
    } else {
      this.breath = Math.min(1, this.breath + delta / BREATH_REFILL);
      this.drowning = 0;
    }
    if (under !== this.wasHeld) { this.host.audio.holdBreath(under); this.wasHeld = under; }
    if (!player.swimming && !player.climbing && map.waterSurfaceAt(x, z) === null && cell && cell.kind !== "tar" && cell.kind !== "gas") {
      this.lastDry.set(x, 0, z);
      this.hasDry = true;
    }
    if (under && this.breath <= 0) {
      this.drowning += delta;
      if (this.drowning >= DROWN_SECONDS) this.blackOut("drown");
    }
    // --- The Abyss -----------------------------------------------------
    if (active && zone === "abyss" && cell?.half === 7) {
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

    // --- Cold, bad air, tar --------------------------------------------
    if (active && cell?.half === 7 && map.waterSurfaceAt(x, z) !== null && (player.swimming || player.submerged)) {
      // The water is cold enough to wear you down the longer you stay in it.
      this.host.drainSanity(0.0035 * (zone === "midnight" || zone === "abyss" ? 1.6 : 1) * delta);
    }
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
        this.wake("deep.tarWake", (SPAWN_8.gx + 0.5) * DEEP_CELL, (SPAWN_8.gz + 0.5) * DEEP_CELL, 0.25);
      }
    } else {
      this.tarTimer = Math.max(0, this.tarTimer - delta);
    }

    // --- The battery (caves only: the ocean's dark is the point) --------
    if (cell?.half === 8 && player.isFlashlightOn && active) {
      this.battery = Math.max(0, this.battery - delta / BATTERY_SECONDS);
      for (const mark of [0.5, 0.2, 0]) {
        if (this.battery <= mark && this.batteryWarned > mark) {
          this.batteryWarned = mark;
          this.host.notify(t(mark === 0 ? "deep.batteryDead" : "deep.batteryLow", { n: Math.round(mark * 100) }));
        }
      }
    }

    // --- Under water: picture and sound --------------------------------
    this.underwater += ((player.submerged ? 1 : 0) - this.underwater) * Math.min(1, delta * 8);
    this.host.audio.setUnderwater(this.underwater);
    if (player.submerged && Math.random() < delta * 1.4) {
      const surface = Math.min(player.waterSurface ?? eye + 1, map.ceilingAt(x, z) - 0.05);
      this.host.ripples()?.bubble(x, eye - 0.1, z, surface, 2);
      this.host.noise(x, z, 0.12, "water");
    }

    if (this.wakeTimer > 0) {
      this.wakeTimer -= delta;
      if (this.wakeTimer <= 0 && this.wakeNotice) this.host.notify(t(this.wakeNotice as "deep.wake"));
    }
    if (this.bangCooldown > 0) this.bangCooldown -= delta;

    this.updateLook(delta, cell?.half === 8 ? "cave" : player.submerged ? zone : "surface");
    this.updateWrangler(delta);
    this.updateAmbience(delta, cell?.half ?? 7, player.submerged);
    this.updateObjective(cell?.half ?? 7);
    if (this.host.authority()) this.driveSwimmers(delta);
  }

  /** 0..1: how much of the flashlight works here (a weak lamp in the caves, nothing on a dead battery). */
  flashlightFactor(): { intensity: number; range: number } {
    const p = this.host.player().position;
    if (this.half(p.x, p.z) !== 8) return { intensity: 1, range: 1 };
    if (this.battery <= 0) return { intensity: 0, range: 0.4 };
    // The wiki's 12 lumens instead of 100: a fraction of the beam, flickering as it dies.
    const dying = this.battery < 0.15 && Math.random() < 0.08 ? 0.2 : 1;
    return { intensity: 0.42 * dying, range: 0.55 };
  }

  private announce(half: 7 | 8, kind: string, eye: number, submerged: boolean) {
    const once = (k: string, msg: Parameters<typeof t>[0]) => { if (!this.seen.has(k)) { this.seen.add(k); this.host.notify(t(msg)); } };
    if (half === 7) {
      if (kind === "room") once("room", "deep.room");
      if (submerged) {
        const zone = deepZoneAt(eye);
        if (zone === "twilight") once("twilight", "deep.zoneTwilight");
        if (zone === "midnight") once("midnight", "deep.zoneMidnight");
        if (zone === "abyss") once("abyss", "deep.zoneAbyss");
      } else if (kind === "sea") once("sea", "deep.zoneDaylight");
      if (kind === "island") once("island", "deep.island");
      if (kind === "platform") once("ring", "deep.ring");
    } else {
      once("caves", "deep.caves");
      if (kind === "camp") once("camp", "deep.camp");
      if (kind === "lane") once("lane", "deep.lane");
      if (kind === "hive") once("hive", "deep.hive");
      if (kind === "gallery" || kind === "stairs") once("gallery", "deep.gallery");
    }
  }

  private blackOut(kind: "drown" | "abyss") {
    this.drowning = 0;
    this.breath = 1;
    this.airDanger = 0;
    this.abyssTimer = 0;
    if (kind === "abyss") {
      // The Abyss doesn't kill: you come to somewhere in the caves, far from where you were.
      const spots: [number, number][] = [[63, 26], [79, 33], [71, 24], [79, 38]];
      const [sx, sz] = spots[Math.floor(Math.random() * spots.length)];
      this.wake("deep.abyssWake", (sx + 0.5) * DEEP_CELL, (sz + 0.5) * DEEP_CELL, 0.2);
      unlockAchievement("deep_abyss");
      return;
    }
    const p = this.host.player().position;
    const at = this.hasDry ? this.lastDry : p;
    this.wake("deep.wake", at.x, at.z, 0.18);
  }

  private wake(notice: string, x: number, z: number, loss: number) {
    this.host.rescue(x, z, loss);
    this.wakeNotice = notice;
    this.wakeTimer = 0.9;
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
      if (!this.seen.has("wrangler")) { this.seen.add("wrangler"); this.host.notify(t("deep.wrangler")); }
    }
  }

  private updateAmbience(delta: number, half: 7 | 8, submerged: boolean) {
    this.ambienceTimer -= delta;
    if (this.ambienceTimer > 0) return;
    this.ambienceTimer = 10 + Math.random() * 16;
    const list: ("drip" | "knock" | "creak" | "splash" | "gurgle" | "boom")[] = half === 8 ? ["drip", "drip", "creak", "knock", "gurgle"] : submerged ? ["gurgle", "boom", "creak"] : ["splash", "drip", "boom"];
    this.host.audio.playPoolEvent(list[Math.floor(Math.random() * list.length)], (Math.random() * 2 - 1) * 0.9, 0.3 + Math.random() * 0.35);
  }

  private updateObjective(half: 7 | 8) {
    const s = this.state;
    const drained = s.valves.length >= VALVES.length;
    let key: Parameters<typeof t>[0];
    if (half === 7) key = !s.sumpOpen ? "deep.obj7.sump" : !drained ? "deep.obj7.valves" : "deep.obj7.out";
    else key = !s.sumpOpen ? "deep.obj8.sump" : !drained ? "deep.obj8.tide" : "deep.obj8.road";
    const text = t(key, { valves: s.valves.length });
    if (text !== this.lastObjective) { this.lastObjective = text; this.host.objective(text); }
  }

  private updateLook(delta: number, where: keyof typeof LOOK) {
    const l = LOOK[where];
    const k = Math.min(1, delta * (this.underwater > 0.3 ? 6 : 1.5));
    this.look.ambient.lerp(new THREE.Color(l.ambient), k);
    this.look.intensity += (l.intensity - this.look.intensity) * k;
    this.look.fog.lerp(new THREE.Color(l.fog), k);
    this.look.density += (l.density - this.look.density) * k;
  }

  /** Ambient light, fog colour and density for GameEngine's atmosphere pass. */
  atmosphere(): Readonly<Atmosphere> { return this.look; }

  // -------------------------------------------------------------------
  // The ocean's hunters (world authority)
  // -------------------------------------------------------------------

  private driveSwimmers(delta: number) {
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
    void delta;
  }

  // -------------------------------------------------------------------
  // Interactions (E)
  // -------------------------------------------------------------------

  private near(gx: number, gz: number, reach: number, y?: number, yReach = 2.5): boolean {
    const p = this.host.player();
    const x = (gx + 0.5) * DEEP_CELL, z = (gz + 0.5) * DEEP_CELL;
    if (Math.hypot(p.position.x - x, p.position.z - z) > reach) return false;
    return y === undefined || Math.abs(p.position.y - y) < yReach;
  }

  private valveInReach(): number {
    return VALVES.findIndex(([gx, gz], i) => !this.state.valves.includes(i) && !this.cranking.has(i) && this.near(gx, gz, 3.4, VALVE_Y));
  }

  private pillarInReach(): boolean {
    return RING_PILLARS.some(([ox, oz]) => this.near(PIPE_RING.gx + ox, PIPE_RING.gz + oz, 2.8, VALVE_Y - 3, 6));
  }

  private instrumentInReach(): number {
    return INSTRUMENTS.findIndex((ins) => this.near(ins.gx, ins.gz, 2.6));
  }

  private trapdoorInReach(): boolean {
    return this.near(PIPE_RING.gx, PIPE_RING.gz, 2.4, PIPE_RING.floor + 1, 2.2);
  }

  interactionPrompt(): string | null {
    if (this.host.inactive()) return null;
    if (!this.state.ladder && this.near(LADDER_SPOT.gx, LADDER_SPOT.gz, 2.6)) return t("act.deepLadder");
    if (this.trapdoorInReach()) return t("act.deepTrapdoor");
    if (this.valveInReach() >= 0) return t("act.deepValve");
    if (!this.state.sumpOpen && (this.near(SUMP_WHEEL_SEA.gx, SUMP_WHEEL_SEA.gz, 3, SUMP_WHEEL_SEA.y + 1) || this.near(SUMP_WHEEL_CAVE.gx, SUMP_WHEEL_CAVE.gz, 2.8))) return t("act.deepSump");
    if (this.instrumentInReach() >= 0) return t("act.deepInstrument");
    if (!this.state.radio && this.near(RADIO_SPOT.gx, RADIO_SPOT.gz, 2.4)) return t("act.deepRadio");
    if (this.battery < 0.98 && this.near(CHARGER_SPOT.gx, CHARGER_SPOT.gz, 2.4)) return t("act.deepCharge");
    if (this.bangCooldown <= 0 && this.pillarInReach()) return t("act.deepBang");
    return null;
  }

  interact(): boolean {
    if (this.host.inactive()) return false;
    const p = this.host.player().position;
    if (!this.state.ladder && this.near(LADDER_SPOT.gx, LADDER_SPOT.gz, 2.6)) {
      this.host.audio.playLadderRung();
      this.host.send("ladder");
      return true;
    }
    if (this.trapdoorInReach()) {
      this.host.audio.playGlitchNoclipSound();
      this.host.escape();
      return true;
    }
    const valve = this.valveInReach();
    if (valve >= 0) {
      const [gx, gz] = VALVES[valve];
      this.cranking.set(valve, 1.5);
      this.host.audio.playGrind("shutter", 0, 0.7);
      // Cranking a rusted valve is loud: whatever hunts by ear hears it.
      this.host.noise((gx + 0.5) * DEEP_CELL, (gz + 0.5) * DEEP_CELL, 0.75, "prop");
      this.host.send("valve", valve);
      return true;
    }
    if (!this.state.sumpOpen && (this.near(SUMP_WHEEL_SEA.gx, SUMP_WHEEL_SEA.gz, 3, SUMP_WHEEL_SEA.y + 1) || this.near(SUMP_WHEEL_CAVE.gx, SUMP_WHEEL_CAVE.gz, 2.8))) {
      this.host.audio.playGrind("bars", 0, 0.8);
      this.host.noise(p.x, p.z, 0.8, "prop");
      this.host.send("sump");
      return true;
    }
    const ins = this.instrumentInReach();
    if (ins >= 0) {
      this.host.noise(p.x, p.z, 0.9, "prop");
      this.host.send("instrument", ins);
      return true;
    }
    if (!this.state.radio && this.near(RADIO_SPOT.gx, RADIO_SPOT.gz, 2.4)) {
      this.host.audio.playTerminalBeep(true);
      this.host.send("radio");
      return true;
    }
    if (this.battery < 0.98 && this.near(CHARGER_SPOT.gx, CHARGER_SPOT.gz, 2.4)) {
      this.battery = 1;
      this.batteryWarned = 1;
      this.host.audio.playTerminalBeep(true);
      this.host.notify(t("deep.charged"));
      return true;
    }
    if (this.bangCooldown <= 0 && this.pillarInReach()) {
      // A blow on the giant pipe: loud enough to stun Tiny if it's close.
      this.bangCooldown = 6;
      this.host.audio.playKingThud(1, 0);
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
