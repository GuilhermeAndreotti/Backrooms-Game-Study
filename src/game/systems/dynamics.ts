/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The level-wide knobs that make a level play differently from run to run,
 * gathered in one place so WanderingEntity reads them off the map (like the
 * noise bus and the visit tracker) without knowing who sets them:
 *
 *  - `anomalies`: this level's seed-rolled rule changes (src/shared/anomalies.ts);
 *  - `habits`: what the entities have learned about how the group plays
 *    (src/shared/habits.ts);
 *  - `pace`: the director's current speed multiplier (src/game/systems/director.ts),
 *    below 1 while it gives the group a breather.
 *
 * Only the world authority's copy influences the AI; the others still hold it
 * so a hand-off continues seamlessly.
 */

import { NO_ANOMALIES, type ActiveAnomalies } from "../../shared/anomalies";
import { emptyHabits, type Habits } from "../../shared/habits";

export interface WorldDynamics {
  anomalies: ActiveAnomalies;
  habits: Habits;
  pace: number;
}

export function createWorldDynamics(): WorldDynamics {
  return { anomalies: NO_ANOMALIES, habits: emptyHabits(), pace: 1 };
}
