/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Expedition anomalies: each (room seed, level) pair rolls 0–2 rule changes
 * for that level, so the same level plays differently from room to room —
 * "this time the Hounds hunt by ear", "this time every sound carries twice as
 * far". Pure and seed-derived: every client computes the same list on its own
 * (no protocol needed), shows it on arrival, and the world authority applies
 * the AI-side ones while each client applies its own sanity-side ones.
 *
 * Sense swaps replace a mob's own sense() with a generic perception component
 * (src/game/mobs/perception.ts), but only for mobs that go through the generic
 * sense path — never the bespoke brains (Vigia, Alien, Finger King, the town)
 * and never on the forced-chase levels, where sense() isn't consulted at all.
 */

import { EntityType } from "./entityTypes";
import {
  ELECTRICAL_ROOM_LEVEL,
  LEVEL_1,
  LEVEL_2,
  LOBBY_LEVEL,
  SPACE_LEVEL,
  ABANDONED_OFFICE_LEVEL,
  FUN_LEVEL,
} from "../game/levels/constants";

/** Generic senses a mob can be given instead of its own (see perception.ts). */
export type PerceptionKind = "hearing" | "sight" | "light" | "gazeFreeze" | "gazeTrigger";

export type Anomaly =
  | { kind: "senseSwap"; mob: EntityType; perception: PerceptionKind }
  /** Every mob on the level moves this much faster. */
  | { kind: "swift"; factor: number }
  /** Every noise carries this much further. */
  | { kind: "echo"; factor: number }
  /** Sanity drains this much faster. */
  | { kind: "bleed"; factor: number }
  /** The director (src/game/systems/director.ts) waits less between pushes. */
  | { kind: "restless" };

export interface ActiveAnomalies {
  list: Anomaly[];
  senseSwap: Map<EntityType, PerceptionKind>;
  speed: number;
  noise: number;
  sanityDrain: number;
  restless: boolean;
}

export const NO_ANOMALIES: ActiveAnomalies = { list: [], senseSwap: new Map(), speed: 1, noise: 1, sanityDrain: 1, restless: false };

/** Mobs that go through WanderingEntity's generic sense() path, by level, and what each natively does. */
const SWAPPABLE: Partial<Record<number, { mob: EntityType; native: PerceptionKind }[]>> = {
  [LEVEL_1]: [
    { mob: EntityType.DULLER, native: "sight" },
    { mob: EntityType.CLUMP, native: "hearing" },
    { mob: EntityType.ECO, native: "hearing" },
    { mob: EntityType.OBSERVADOR, native: "gazeTrigger" },
  ],
  [ELECTRICAL_ROOM_LEVEL]: [{ mob: EntityType.HOUND, native: "gazeFreeze" }],
};

/** Levels without anomalies: the tutorial-ish start, the lobby, and the scripted/bespoke set pieces. */
const CALM_LEVELS = new Set<number>([0, LOBBY_LEVEL, ABANDONED_OFFICE_LEVEL, FUN_LEVEL]);

const PERCEPTIONS: PerceptionKind[] = ["hearing", "sight", "light", "gazeFreeze", "gazeTrigger"];

/** Small deterministic PRNG (mulberry32), independent of ProceduralMap's so it can't shift map generation. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rollAnomalies(seed: number, level: number): ActiveAnomalies {
  if (CALM_LEVELS.has(level)) return NO_ANOMALIES;
  const r = rng((seed * 2654435761) ^ (level * 40503) ^ 0xa5a5);
  const list: Anomaly[] = [];
  // About a third of levels stay as designed; the rest get one or two twists.
  const count = r() < 0.3 ? 0 : r() < 0.7 ? 1 : 2;
  const pool: (() => Anomaly | null)[] = [
    () => {
      const mobs = SWAPPABLE[level];
      if (!mobs || mobs.length === 0) return null;
      const pick = mobs[Math.floor(r() * mobs.length)];
      const options = PERCEPTIONS.filter((p) => p !== pick.native);
      return { kind: "senseSwap", mob: pick.mob, perception: options[Math.floor(r() * options.length)] };
    },
    // Level 2 is already an all-out sprint: making it faster would be unfair.
    () => (level === LEVEL_2 ? null : { kind: "swift", factor: 1.18 }),
    () => ({ kind: "echo", factor: 1.6 }),
    () => ({ kind: "bleed", factor: 1.3 }),
    () => (level === SPACE_LEVEL || SWAPPABLE[level] || level === LEVEL_2 ? { kind: "restless" } : null),
  ];
  const used = new Set<string>();
  for (let tries = 0; list.length < count && tries < 12; tries++) {
    const a = pool[Math.floor(r() * pool.length)]();
    if (!a || used.has(a.kind)) continue;
    used.add(a.kind);
    list.push(a);
  }
  return activate(list);
}

function activate(list: Anomaly[]): ActiveAnomalies {
  const out: ActiveAnomalies = { list, senseSwap: new Map(), speed: 1, noise: 1, sanityDrain: 1, restless: false };
  for (const a of list) {
    if (a.kind === "senseSwap") out.senseSwap.set(a.mob, a.perception);
    else if (a.kind === "swift") out.speed *= a.factor;
    else if (a.kind === "echo") out.noise *= a.factor;
    else if (a.kind === "bleed") out.sanityDrain *= a.factor;
    else out.restless = true;
  }
  return out;
}
