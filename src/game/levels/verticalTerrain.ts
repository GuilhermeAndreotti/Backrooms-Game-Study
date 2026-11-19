/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Real vertical terrain — per-cell floors, water surfaces, roofs dipping into
 * the water, stairs and ladders — behind one interface, so ProceduralMap and
 * the player's swimming/climbing body don't care which level provides it.
 * The Poolrooms' Parts 2–3 (poolLayout.ts) and Levels 7 & 8 (deepLayout.ts)
 * both implement it; every other level has none (flat floors, the old rules).
 */

import { POOL_CELL, poolCellAt, poolLadderFrom, poolStairHeight } from "./poolLayout";
import { DEEP_CELL, ROPE_LADDER, deepCellAt, deepStairHeight, type DeepLadder } from "./deepLayout";

export interface TerrainCell {
  /** Top of the floor here (m); a stair cell's is computed by stairHeight(). */
  floor: number;
  /** Water surface, or null where it's dry. */
  water: number | null;
  /** Underside of a roof over the water; Infinity where it's open above. */
  ceil: number;
  stair?: unknown;
  /** A monster's footing over a drowned corridor (the Poolrooms' Part 3 deck). */
  deck?: number;
}

export interface TerrainLadder {
  x: number; z: number;
  dx: number; dz: number;
  top: number;
}

export interface VerticalTerrain {
  cellAt(gx: number, gz: number): TerrainCell | undefined;
  /** Floor of a stair cell at a world position. */
  stairHeight(cell: TerrainCell, gx: number, gz: number, wx: number, wz: number): number;
  /** Ladders you can climb from (gx, gz). */
  laddersFrom(gx: number, gz: number): TerrainLadder[];
}

/** Floor under a world position on a terrain cell (stairs included). */
export function terrainFloor(t: VerticalTerrain, cell: TerrainCell, gx: number, gz: number, wx: number, wz: number): number {
  return cell.stair ? t.stairHeight(cell, gx, gz, wx, wz) : cell.floor;
}

export const POOL_TERRAIN: VerticalTerrain = {
  cellAt: (gx, gz) => poolCellAt(gx, gz),
  stairHeight: (cell, gx, gz, wx, wz) => poolStairHeight(cell as Parameters<typeof poolStairHeight>[0], gx, gz, wx, wz),
  laddersFrom: (gx, gz) => poolLadderFrom(gx, gz),
};

/**
 * Levels 7 & 8. The rope ladder from the ocean up into the entrance room
 * only exists once someone has let it down (room state, see DeepDirector).
 */
export function deepTerrain(ladderDown: () => boolean): VerticalTerrain {
  const ladders: DeepLadder[] = [ROPE_LADDER];
  return {
    cellAt: (gx, gz) => deepCellAt(gx, gz),
    stairHeight: (cell, gx, gz, wx, wz) => deepStairHeight(cell as Parameters<typeof deepStairHeight>[0], gx, gz, wx, wz),
    laddersFrom: (gx, gz) => (ladderDown() ? ladders.filter((l) => l.x === gx && l.z === gz) : []),
  };
}

// Both layouts use the map's 4 m cells; stairs and ladders assume it.
if (POOL_CELL !== DEEP_CELL) throw new Error("vertical terrain layouts must share the map's cell size");
