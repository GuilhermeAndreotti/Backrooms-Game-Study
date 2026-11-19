/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The expedition's route as a graph, shared by the server (which arbitrates
 * every level change) and the client (which labels the exits it shows).
 *
 * Every way out of a level is a *vote*, never a solo jump: an explorer who
 * reaches an exit waits there (spectating) until every living teammate on
 * the level has also picked one. The room then follows the most-voted exit;
 * a tie is settled by a random draw among the tied exits (see tallyExitVotes).
 *
 * The secret doors (the Abandoned Office's door that shouldn't exist, the
 * Poolrooms' and Level 79's way to Level 94) used to send
 * whoever found them on a private detour. They are now just more exits in the
 * vote, so the group always stays on one level.
 */

import {
  ABANDONED_OFFICE_LEVEL,
  LEVEL_G,
  OLD_TOWN_LEVEL,
  POOLROOMS_LEVEL,
  SPACE_LEVEL,
  nextMainLevel,
} from "../game/levels/constants";

/** A secret door: on `from`, it leads to `to`; leaving `to` by its own exit then goes to `returnTo` (null: `to` is an ending). */
export interface SecretEdge {
  from: number;
  to: number;
  returnTo: number | null;
}

export const SECRET_EDGES: readonly SecretEdge[] = [
  // Level G rejoins the route right after the office it was hidden in.
  { from: ABANDONED_OFFICE_LEVEL, to: LEVEL_G, returnTo: nextMainLevel(ABANDONED_OFFICE_LEVEL) },
  // Level 94 is the alternative ending.
  { from: POOLROOMS_LEVEL, to: OLD_TOWN_LEVEL, returnTo: null },
  { from: SPACE_LEVEL, to: OLD_TOWN_LEVEL, returnTo: null },
];

export interface RouteState {
  /** Where the current level's main exit leads instead of the main route (set while on a secret detour). */
  detourReturn: number | null;
  secretRoutes: boolean;
}

/** The level the current level's ordinary exit leads to, or null when that exit ends the expedition. */
export function mainExitOf(level: number, route: RouteState): number | null {
  if (route.detourReturn !== null) return route.detourReturn;
  const next = nextMainLevel(level);
  if (next !== null) return next;
  // A secret level entered some other way (the lobby's level picker): its exit
  // still rejoins the route where its secret door would have sent the group.
  return SECRET_EDGES.find((e) => e.to === level)?.returnTo ?? null;
}

/** Every level the group may vote to go to from `level`. */
export function exitOptions(level: number, route: RouteState): number[] {
  const out: number[] = [];
  const main = mainExitOf(level, route);
  if (main !== null) out.push(main);
  if (route.secretRoutes) {
    for (const edge of SECRET_EDGES) if (edge.from === level && !out.includes(edge.to)) out.push(edge.to);
  }
  return out;
}

/** The detour state the room is in after moving `from` -> `to`. */
export function detourAfter(from: number, to: number): number | null {
  const edge = SECRET_EDGES.find((e) => e.from === from && e.to === to);
  return edge ? edge.returnTo : null;
}

export interface ExitTally {
  /** Level -> number of votes, for every level anyone voted for. */
  votes: Record<string, number>;
  /** The levels sharing the highest vote count (more than one: a tie). */
  leaders: number[];
}

/** Counts votes (null = no vote yet) and finds the leading exit(s). */
export function tallyExitVotes(choices: (number | null)[]): ExitTally {
  const votes: Record<string, number> = {};
  for (const c of choices) if (c !== null) votes[String(c)] = (votes[String(c)] ?? 0) + 1;
  let best = 0;
  for (const n of Object.values(votes)) best = Math.max(best, n);
  const leaders = Object.keys(votes).filter((k) => votes[k] === best).map(Number).sort((a, b) => a - b);
  return { votes, leaders };
}

/** Picks the winner of a tally: the leader, or a draw among tied leaders using `random` (0..1). */
export function pickExit(tally: ExitTally, random: () => number): number | null {
  if (tally.leaders.length === 0) return null;
  if (tally.leaders.length === 1) return tally.leaders[0];
  return tally.leaders[Math.min(tally.leaders.length - 1, Math.floor(random() * tally.leaders.length))];
}
