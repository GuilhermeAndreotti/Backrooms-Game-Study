/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Run with: node --import tsx --test src/shared/route.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { detourAfter, exitOptions, mainExitOf, pickExit, tallyExitVotes } from "./route";
import { rollAnomalies } from "./anomalies";
import { TraceStore } from "../server/traces";
import { TRACES_SENT } from "./traces";
import { ABANDONED_OFFICE_LEVEL, DEEP_LEVEL, ELECTRICAL_ROOM_LEVEL, HOTEL_LEVEL, LEVEL_1, LEVEL_2, LEVEL_G, LIGHTS_OUT_LEVEL, LOBBY_LEVEL, OLD_TOWN_LEVEL, POOLROOMS_LEVEL, SPACE_LEVEL, FUN_LEVEL } from "../game/levels/constants";

const open = { detourReturn: null, secretRoutes: true };

test("main route and secret doors are exits", () => {
  // Level 1's dark corridor no longer leads to Lights Out: it is on the main route only.
  assert.deepEqual(exitOptions(LEVEL_1, open), [LEVEL_2]);
  assert.deepEqual(exitOptions(ABANDONED_OFFICE_LEVEL, open), [HOTEL_LEVEL, LEVEL_G]);
  assert.deepEqual(exitOptions(ABANDONED_OFFICE_LEVEL, { ...open, secretRoutes: false }), [HOTEL_LEVEL]);
  assert.deepEqual(exitOptions(POOLROOMS_LEVEL, open), [SPACE_LEVEL, OLD_TOWN_LEVEL]);
  assert.deepEqual(exitOptions(SPACE_LEVEL, open), [OLD_TOWN_LEVEL]);
  assert.deepEqual(exitOptions(OLD_TOWN_LEVEL, open), []);
});

test("detours return to the route", () => {
  // Lights Out -> Levels 7 & 8 (one level) -> Level FUN.
  assert.equal(mainExitOf(LIGHTS_OUT_LEVEL, open), DEEP_LEVEL);
  assert.equal(mainExitOf(DEEP_LEVEL, open), FUN_LEVEL);
  assert.equal(detourAfter(ABANDONED_OFFICE_LEVEL, LEVEL_G), HOTEL_LEVEL);
  // Level G started from the lobby picker still has a way out.
  assert.equal(mainExitOf(LEVEL_G, open), HOTEL_LEVEL);
  assert.equal(detourAfter(POOLROOMS_LEVEL, SPACE_LEVEL), null);
});

test("majority wins, ties are drawn among the tied", () => {
  const t1 = tallyExitVotes([2, 2, 6, null]);
  assert.deepEqual(t1.leaders, [2]);
  assert.equal(pickExit(t1, () => 0.99), 2);
  const t2 = tallyExitVotes([2, 6]);
  assert.deepEqual(t2.leaders, [2, 6]);
  assert.equal(pickExit(t2, () => 0), 2);
  assert.equal(pickExit(t2, () => 0.99), 6);
  assert.equal(pickExit(tallyExitVotes([null]), Math.random), null);
});

test("anomalies are deterministic and absent on calm levels", () => {
  assert.equal(rollAnomalies(1234, LOBBY_LEVEL).list.length, 0);
  assert.equal(rollAnomalies(1234, 0).list.length, 0);
  for (let seed = 1; seed < 200; seed++) {
    const a = rollAnomalies(seed, ELECTRICAL_ROOM_LEVEL);
    assert.deepEqual(a.list, rollAnomalies(seed, ELECTRICAL_ROOM_LEVEL).list);
    assert.ok(a.list.length <= 2);
  }
});

test("picking traces always ends, with distinct ones, for any salt", () => {
  const store = new TraceStore("/nonexistent/traces.json");
  store.flush = () => {};
  const push = (store as unknown as { push(t: object): void }).push.bind(store);
  for (let n = 1; n <= 12; n++) {
    push({ level: 13, x: n, z: n, name: `p${n}`, cause: "unknown", at: n });
    for (let salt = 107189; salt < 107389; salt++) {
      const got = store.pick(13, new Set(), salt);
      assert.equal(got.length, Math.min(n, TRACES_SENT));
      assert.equal(new Set(got).size, got.length);
    }
  }
});
