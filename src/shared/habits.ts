/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * "The Backrooms learn": a slow-moving profile of how this group plays —
 * how much it runs, sneaks, keeps its lights on, hides and talks. The level's
 * world authority accumulates it from what it already simulates against (the
 * AI targets) and streams it to the server every few seconds; the server keeps
 * it for the room (so it survives authority hand-offs and level changes) and
 * relays it to everyone, so whoever simulates next keeps learning from where
 * the last one stopped. Reset when the room goes back to its lobby.
 *
 * The entities read it through habitSenseScale(): a habit the group leans on
 * makes the matching sense sharper. A group that always sprints is heard from
 * further away; one that always keeps the flashlight on is spotted by it from
 * further away; one that always crouches finds that crouching hides it a bit
 * less. Nothing here is a hard counter — it only nudges the distances the
 * existing per-mob senses already use.
 */

export interface Habits {
  /** Each 0..1: the share of recent time the group spent doing it. */
  run: number;
  crouch: number;
  light: number;
  hide: number;
  talk: number;
}

export const HABIT_KEYS = ["run", "crouch", "light", "hide", "talk"] as const;

export function emptyHabits(): Habits {
  return { run: 0, crouch: 0, light: 0, hide: 0, talk: 0 };
}

/** Accepts only five finite 0..1 numbers; anything else falls back to `current`. */
export function sanitizeHabits(value: unknown, current: Habits): Habits {
  if (!value || typeof value !== "object") return current;
  const v = value as Record<string, unknown>;
  const out = { ...current };
  for (const k of HABIT_KEYS) {
    const n = v[k];
    if (typeof n === "number" && Number.isFinite(n)) out[k] = Math.max(0, Math.min(1, n));
  }
  return out;
}

/** Seconds over which a habit is averaged: roughly "the last few minutes". */
const HABIT_WINDOW_S = 150;

/** Folds one frame of observations (each 0..1, the share of explorers doing it) into the profile. */
export function accumulateHabits(h: Habits, sample: Habits, delta: number): void {
  const a = Math.min(1, delta / HABIT_WINDOW_S);
  for (const k of HABIT_KEYS) h[k] += (sample[k] - h[k]) * a;
}

/**
 * Below this share a habit doesn't count; at 1 it gives the full boost. The
 * boost is a multiplier on how far a sense reaches (≥ 1).
 */
const HABIT_FLOOR = 0.35;
const HABIT_MAX_BOOST = 0.45;

function boost(share: number): number {
  return 1 + HABIT_MAX_BOOST * Math.max(0, (share - HABIT_FLOOR) / (1 - HABIT_FLOOR));
}

/**
 * How much further than usual an entity notices this explorer, given what the
 * explorer is doing right now and what the group habitually does.
 */
export function habitSenseScale(h: Habits, now: { running: boolean; crouching: boolean; flashlight: boolean }): number {
  let s = 1;
  if (now.running) s = Math.max(s, boost(h.run));
  if (now.flashlight) s = Math.max(s, boost(h.light));
  // Sneaking stays the best way to go unheard: the counter-boost is half as strong.
  if (now.crouching) s = Math.max(s, 1 + (boost(h.crouch) - 1) * 0.5);
  return s;
}

/** The habit the group leans on hardest (for the HUD's "they are learning" hint), or null if none stands out. */
export function dominantHabit(h: Habits): keyof Habits | null {
  let best: keyof Habits | null = null;
  let bestV = 0.45;
  for (const k of HABIT_KEYS) if (h[k] > bestV) { best = k; bestV = h[k]; }
  return best;
}
