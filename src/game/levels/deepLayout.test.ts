/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8's plan is walkable/swimmable end to end. Run with:
 *   node --import tsx --test src/game/levels/deepLayout.test.ts
 *
 * A coarse model of the player's body (PlayerController): from a cell you can
 * reach any height between its floor and the top you can get to (a dry floor
 * plus a step; water up to its surface, from where a ledge can be climbed);
 * you can always fall; a cell is enterable when its floor is within that reach
 * and there is headroom under its roof. The rope ladder, the sump's gate and
 * the tide are the variables.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  CAVE_EXIT, CHARGER_SPOT, DEEP_GRID, HATCH, HOUSES, INSTRUMENTS, LADDER_SPOT, NESTS, NOTE_SPOT, PIPE_RING, RADIO_SPOT, ROPE_LADDER,
  SPAWN_7, SPAWN_8, SUMP_GATE, SUMP_LOCK, VALVES, TIDE_HIGH, TIDE_LOW, GALLERY_ROOF, deepChimeOrder, deepKeyHouse,
  deepCellAt, deepCellCenter, deepEntityMayEnter, deepInOcean, setTideLevel, tideLevel, type DeepCell,
} from "./deepLayout";

const STEP = 0.5;
const BODY = 1.7;

function span(c: DeepCell): { lo: number; hi: number } {
  const floors = c.stair ? [c.stair.from, c.stair.to] : [c.floor];
  const lo = Math.min(...floors);
  const hi = c.water === null ? Math.max(...floors) + STEP : Math.max(c.water, Math.max(...floors)) + STEP;
  return { lo, hi };
}

function canEnter(a: DeepCell, b: DeepCell): boolean {
  const A = span(a), B = span(b);
  const bFloorMin = B.lo;
  // You can climb into b if its floor is within your reach in a (or lower: a fall).
  if (bFloorMin > A.hi) return false;
  // Headroom: some height you can occupy in a must fit under b's roof with a body (or a swimmer's) clearance.
  const need = b.water !== null ? 0.9 : BODY;
  return b.ceil - Math.max(bFloorMin, A.lo) >= need || b.ceil === Infinity;
}

function reachable(from: { gx: number; gz: number }, opts: { ladder: boolean; sump: boolean; door?: boolean }): Set<number> {
  const seen = new Set<number>();
  const key = (x: number, z: number) => x * DEEP_GRID + z;
  const stack = [[from.gx, from.gz]];
  seen.add(key(from.gx, from.gz));
  while (stack.length) {
    const [x, z] = stack.pop()!;
    const a = deepCellAt(x, z)!;
    const next: [number, number][] = [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]];
    for (const [nx, nz] of next) {
      if (seen.has(key(nx, nz))) continue;
      const b = deepCellAt(nx, nz);
      if (!b) continue;
      if (!opts.sump && nx === SUMP_GATE.gx && nz === SUMP_GATE.gz) continue;
      if (!opts.door && nx === CAVE_EXIT.gx && nz === CAVE_EXIT.gz) continue;
      const ladder = opts.ladder && x === ROPE_LADDER.x && z === ROPE_LADDER.z && nx === x + ROPE_LADDER.dx && nz === z + ROPE_LADDER.dz;
      if (!ladder && !canEnter(a, b)) continue;
      seen.add(key(nx, nz));
      stack.push([nx, nz]);
    }
  }
  return seen;
}

const has = (set: Set<number>, gx: number, gz: number) => set.has(gx * DEEP_GRID + gz);

test("the ocean half: down from the room, back up only by the rope ladder", () => {
  setTideLevel(null);
  const noLadder = reachable(SPAWN_7, { ladder: false, sump: false });
  assert.ok(has(noLadder, HATCH.gx, HATCH.gz), "the doorway drops into the sea");
  assert.ok(has(noLadder, PIPE_RING.gx, PIPE_RING.gz), "the pipe ring's platform can be reached");
  for (const [gx, gz] of VALVES) assert.ok(has(noLadder, gx, gz), `valve at ${gx},${gz}`);
  assert.ok(has(noLadder, SUMP_LOCK.gx, SUMP_LOCK.gz), "the sump's lock");
  for (const h of HOUSES) assert.ok(has(noLadder, h.gx, h.gz), `the drowned house at ${h.gx},${h.gz}`);
  assert.ok(!has(noLadder, CAVE_EXIT.gx, CAVE_EXIT.gz), "the caves stay shut while the gate is closed");
  // From the water, the room is out of reach without the ladder...
  const fromSea = reachable(HATCH, { ladder: false, sump: false });
  assert.ok(!has(fromSea, LADDER_SPOT.gx, LADDER_SPOT.gz), "no way back up without the ladder");
  const withLadder = reachable(HATCH, { ladder: true, sump: false });
  assert.ok(has(withLadder, LADDER_SPOT.gx, LADDER_SPOT.gz), "the rope ladder leads back into the room");
});

test("the caves half: the 9th Road, with the gallery drained or at low tide", () => {
  setTideLevel(null);
  assert.ok(!has(reachable(SPAWN_8, { ladder: false, sump: false }), CAVE_EXIT.gx, CAVE_EXIT.gz), "the door at the road's end stays shut");
  const drained = reachable(SPAWN_8, { ladder: false, sump: false, door: true });
  for (const spot of [NOTE_SPOT, RADIO_SPOT, CHARGER_SPOT, CAVE_EXIT]) assert.ok(has(drained, spot.gx, spot.gz), `${spot.gx},${spot.gz}`);
  for (const ins of INSTRUMENTS) assert.ok(has(drained, ins.gx, ins.gz) || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => has(drained, ins.gx + dx, ins.gz + dz)), `instrument ${ins.kind}`);
  for (const [gx, gz] of NESTS) assert.ok(has(drained, gx, gz), `nest ${gx},${gz}`);
  setTideLevel(tideLevel(1));
  assert.ok(TIDE_LOW < GALLERY_ROOF - 1, "low tide leaves air under the gallery's roof");
  assert.ok(has(reachable(SPAWN_8, { ladder: false, sump: false, door: true }), CAVE_EXIT.gx, CAVE_EXIT.gz), "crossable at low tide");
  setTideLevel(tideLevel(0));
  assert.ok(TIDE_HIGH > GALLERY_ROOF, "high tide floods the gallery to its roof");
  setTideLevel(null);
});

test("the halves meet through the sump once its gate opens", () => {
  setTideLevel(null);
  const open = reachable(SPAWN_7, { ladder: false, sump: true, door: true });
  assert.ok(has(open, SPAWN_8.gx, SPAWN_8.gz), "ocean -> caves");
  assert.ok(has(open, CAVE_EXIT.gx, CAVE_EXIT.gz), "and on to the caves' way out");
  const back = reachable(SPAWN_8, { ladder: true, sump: true });
  assert.ok(has(back, PIPE_RING.gx, PIPE_RING.gz), "caves -> ocean");
  assert.ok(has(back, LADDER_SPOT.gx, LADDER_SPOT.gz), "and up into the room by the ladder");
});

test("who may go where", () => {
  assert.ok(deepEntityMayEnter("TINY", PIPE_RING.gx + 3, PIPE_RING.gz + 2));
  assert.ok(!deepEntityMayEnter("TINY", SPAWN_8.gx, SPAWN_8.gz), "swimmers stay in the ocean");
  assert.ok(!deepEntityMayEnter("ARACHNID", 79, 47), "spiders never enter the gallery");
  assert.ok(!deepEntityMayEnter("WRANGLER", 63, 10), "the camp is safe from the Wrangler");
  assert.ok(deepEntityMayEnter("WRANGLER", 75, 40), "the Wrangler burrows through the rock between caves");
  assert.ok(!deepEntityMayEnter("DEATHMOTH", 63, 10), "nothing hunts in the camp");
});

test("the path is 7 then 8: key, gate, instruments, door", () => {
  for (const seed of [1, 42, 9001, 123456789]) {
    assert.ok(deepKeyHouse(seed) >= 0 && deepKeyHouse(seed) < HOUSES.length);
    assert.deepEqual([...deepChimeOrder(seed)].sort(), [0, 1, 2, 3], "every instrument once");
  }
  assert.ok(new Set([1, 2, 3, 4, 5, 6, 7, 8].map(deepKeyHouse)).size > 1, "the key isn't always in the same house");
  setTideLevel(null);
  const sea = reachable(SPAWN_7, { ladder: false, sump: false, door: true });
  assert.ok(!has(sea, SPAWN_8.gx, SPAWN_8.gz), "no way into the caves before the gate is unlocked");
  for (const h of HOUSES) assert.equal(deepCellAt(h.gx, h.gz)?.kind, "house");
  assert.equal(deepCellAt(SUMP_LOCK.gx, SUMP_LOCK.gz)?.kind, "tunnel");
  assert.notEqual(deepCellAt(SUMP_LOCK.gx, SUMP_LOCK.gz - 1)?.kind, "tunnel", "the lock is on the tunnel's north wall");
  assert.ok(!deepEntityMayEnter("TINY", HOUSES[0].gx, HOUSES[0].gz), "Tiny can't follow you into a house");
});

test("which half counts as the ocean (the swimmers' prey)", () => {
  const at = (c: { gx: number; gz: number }) => deepCellCenter(c.gx, c.gz);
  assert.ok(deepInOcean(at(SPAWN_7).x, at(SPAWN_7).z), "the entrance room");
  assert.ok(deepInOcean(at(PIPE_RING).x, at(PIPE_RING).z), "the pipe ring");
  assert.ok(!deepInOcean(at(SPAWN_8).x, at(SPAWN_8).z), "the caves are deep, but not the sea");
  assert.ok(!deepInOcean(at({ gx: 79, gz: 47 }).x, at({ gx: 79, gz: 47 }).z), "nor is the tidal gallery");
});
