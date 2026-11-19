/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The tension director: a level-wide pacing brain that runs only on the
 * level's world authority (like the monsters themselves) and decides *when*
 * the Backrooms push and when they let the group breathe — so the same seed
 * plays differently depending on how the group actually behaves, instead of
 * every scare sitting at a fixed spot someone can memorise.
 *
 * It reads a tension estimate (how close the nearest hunting entity is, how
 * shaken the group is) and cycles through:
 *
 *  - BUILD: quiet. The longer it stays quiet, the closer it gets to a push.
 *  - PUSH: an idle entity far from everyone is moved, out of sight, to the
 *    group's path — preferring the cells the group keeps walking through
 *    (the VisitTracker: the Backrooms learn your routes).
 *  - PEAK: something is hunting someone. Once a peak has lasted long enough…
 *  - RELAX: the hunt slows down (dynamics.pace < 1) and no pushes happen for
 *    a while, so a chase doesn't snowball into an unwinnable one.
 *
 * Teleports only ever target cells at least MIN_PUSH_CELLS from every
 * explorer and with no line of sight to any of them, so nobody sees a monster
 * pop in. Replicas just see the entity's new streamed position.
 */

import type { VisitTracker } from "./visitTracker";
import type { WorldDynamics } from "./dynamics";

export interface DirectorTarget {
  x: number;
  z: number;
  /** 0..1 */
  sanity: number;
}

export interface DirectorEntity {
  x: number;
  z: number;
  chasing: boolean;
  teleport(gx: number, gz: number): void;
}

export interface DirectorWorld {
  cellSize: number;
  gridSize: number;
  /** Whether this level's monsters may stand on that cell (walkable, and within their part of the level). */
  allowCell(gx: number, gz: number): boolean;
  sightClear(ax: number, az: number, bx: number, bz: number): boolean;
}

type Phase = "build" | "peak" | "relax";

/** Seconds of quiet before a push, randomised within this range (restless anomaly: halved). */
const BUILD_S: [number, number] = [55, 95];
const PEAK_MAX_S = 28;
const RELAX_S = 22;
const RELAX_PACE = 0.8;
/** No push may land closer than this to any explorer, nor further than PUSH_MAX_CELLS from its target. */
const MIN_PUSH_CELLS = 9;
const PUSH_MAX_CELLS = 18;
/** An entity counts as "idle and far" past this distance (m) from every explorer. */
const IDLE_FAR_M = 26;
/** A hunting entity within this distance (m) of someone is a peak. */
const PEAK_NEAR_M = 14;

export class TensionDirector {
  private phase: Phase = "build";
  private timer = 0;
  private buildFor = 70;
  /** Smoothed 0..1, for the HUD/debug and the phase machine. */
  public tension = 0;

  constructor(private readonly random: () => number = Math.random) {
    this.reset(false);
  }

  reset(restless: boolean) {
    this.phase = "build";
    this.timer = 0;
    this.tension = 0;
    this.buildFor = this.rollBuild(restless);
  }

  private rollBuild(restless: boolean): number {
    const s = BUILD_S[0] + this.random() * (BUILD_S[1] - BUILD_S[0]);
    return restless ? s * 0.5 : s;
  }

  update(delta: number, dyn: WorldDynamics, targets: DirectorTarget[], entities: DirectorEntity[], world: DirectorWorld, visits: VisitTracker | null) {
    if (targets.length === 0) return;
    // Raw tension: the nearest hunting entity, and how shaken the group is on average.
    let nearestHunt = Infinity;
    for (const e of entities) {
      if (!e.chasing) continue;
      for (const t of targets) nearestHunt = Math.min(nearestHunt, Math.hypot(e.x - t.x, e.z - t.z));
    }
    const shaken = 1 - targets.reduce((s, t) => s + t.sanity, 0) / targets.length;
    const huntTension = nearestHunt < PEAK_NEAR_M ? 1 - nearestHunt / PEAK_NEAR_M * 0.5 : 0;
    const raw = Math.max(huntTension, shaken * 0.6);
    this.tension += (raw - this.tension) * Math.min(1, delta * 0.8);

    this.timer += delta;
    const restless = dyn.anomalies.restless;
    switch (this.phase) {
      case "build":
        dyn.pace = 1;
        if (nearestHunt < PEAK_NEAR_M) { this.enter("peak"); break; }
        // A shaken group gets a longer breather before the next push.
        if (this.timer >= this.buildFor * (1 + shaken * 0.6)) {
          this.push(targets, entities, world, visits);
          this.timer = 0;
          this.buildFor = this.rollBuild(restless);
        }
        break;
      case "peak":
        dyn.pace = 1;
        if (nearestHunt >= PEAK_NEAR_M * 1.5) this.enter("build");
        else if (this.timer >= PEAK_MAX_S) this.enter("relax");
        break;
      case "relax":
        dyn.pace = RELAX_PACE;
        if (this.timer >= RELAX_S) { dyn.pace = 1; this.enter("build"); }
        break;
    }
  }

  private enter(phase: Phase) {
    this.phase = phase;
    this.timer = 0;
  }

  /** Moves one idle, far-away entity onto the group's path, unseen. Returns whether it did. */
  private push(targets: DirectorTarget[], entities: DirectorEntity[], world: DirectorWorld, visits: VisitTracker | null): boolean {
    const far = entities.filter((e) => !e.chasing && targets.every((t) => Math.hypot(e.x - t.x, e.z - t.z) > IDLE_FAR_M));
    if (far.length === 0) return false;
    const entity = far[Math.floor(this.random() * far.length)];
    // The explorer it comes for: whoever is furthest from every other monster (the one who feels safest).
    let mark = targets[0];
    let markScore = -Infinity;
    for (const t of targets) {
      let d = Infinity;
      for (const e of entities) d = Math.min(d, Math.hypot(e.x - t.x, e.z - t.z));
      if (d > markScore) { markScore = d; mark = t; }
    }
    const cs = world.cellSize;
    const mgx = Math.floor(mark.x / cs), mgz = Math.floor(mark.z / cs);
    const ok = (gx: number, gz: number) => {
      if (gx < 2 || gz < 2 || gx >= world.gridSize - 2 || gz >= world.gridSize - 2 || !world.allowCell(gx, gz)) return false;
      const wx = (gx + 0.5) * cs, wz = (gz + 0.5) * cs;
      for (const t of targets) {
        if (Math.hypot(gx - Math.floor(t.x / cs), gz - Math.floor(t.z / cs)) < MIN_PUSH_CELLS) return false;
        if (world.sightClear(t.x, t.z, wx, wz)) return false;
      }
      return Math.hypot(gx - mgx, gz - mgz) <= PUSH_MAX_CELLS;
    };
    // Learned routes first: the cells the group keeps walking through.
    if (visits) {
      for (const c of visits.mostVisited(30, mgx, mgz, MIN_PUSH_CELLS)) {
        if (ok(c.gx, c.gz)) { entity.teleport(c.gx, c.gz); return true; }
      }
    }
    for (let i = 0; i < 60; i++) {
      const ang = this.random() * Math.PI * 2;
      const r = MIN_PUSH_CELLS + this.random() * (PUSH_MAX_CELLS - MIN_PUSH_CELLS);
      const gx = Math.round(mgx + Math.cos(ang) * r), gz = Math.round(mgz + Math.sin(ang) * r);
      if (ok(gx, gz)) { entity.teleport(gx, gz); return true; }
    }
    return false;
  }
}
