/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The level -> mob roster table. Levels 0 (start) and 10 (LOBBY_LEVEL) have
 * no entry here, on purpose — GameEngine's spawn dispatcher treats a
 * missing key as "no mobs" structurally, not as an empty roster someone
 * could edit into existence by accident.
 */

import { EntityType } from "../../shared/entityTypes";
import { LevelDefinition } from "./types";
import { poolRemap } from "./poolLayout";
import {
  ABANDONED_OFFICE_LEVEL,
  ELECTRICAL_ROOM_LEVEL,
  FUN_LEVEL,
  LEVEL_1,
  LEVEL_2,
  LEVEL_G,
  LIGHTS_OUT_LEVEL,
  OLD_TOWN_LEVEL,
  POOLROOMS_LEVEL,
  SPACE_LEVEL,
  HOTEL_LEVEL,
  DEEP_LEVEL,
} from "./constants";
import { NESTS } from "./deepLayout";

export const LEVEL_DEFS: Record<number, LevelDefinition> = {
  // Levels 7 & 8 (one level): one Tiny keeps the upper ocean near its pipe
  // ring and another the drowned street (where the key is), the Thing the
  // deep (where the sump is); a Wrangler in the caves' rock, a spider on every nest
  // of the hive, Deathmoths along Hyperspace Lane and a Wretch by the tar.
  // Their bands, leashes and lures are DeepDirector's / WanderingEntity's.
  [DEEP_LEVEL]: {
    id: DEEP_LEVEL, displayLabel: "LEVEL 7 & 8",
    spawn: { kind: "static", roster: [
      { type: EntityType.TINY, targetCell: [24, 24] },
      { type: EntityType.TINY, targetCell: [17, 36] },
      { type: EntityType.THING, targetCell: [30, 40] },
      { type: EntityType.WRANGLER, targetCell: [79, 36] },
      ...NESTS.map(([x, z]) => ({ type: EntityType.ARACHNID, targetCell: [x, z] as [number, number] })),
      { type: EntityType.DEATHMOTH, targetCell: [72, 24] },
      { type: EntityType.DEATHMOTH, targetCell: [78, 24] },
      { type: EntityType.WRETCH, targetCell: [84, 76] },
    ] },
  },
  [HOTEL_LEVEL]: {
    id: HOTEL_LEVEL, displayLabel: "LEVEL 5 · TERROR HOTEL",
    spawn: { kind: "static", roster: [
      { type: EntityType.BELLMAN, targetCell: [23, 12] },
      { type: EntityType.DEATHMOTH, targetCell: [27, 12] },
      { type: EntityType.DEATHMOTH, targetCell: [42, 15] },
      { type: EntityType.DEATHMOTH, targetCell: [50, 34] },
    ] },
  },
  // Level 1: the "learn the ropes" level. DULLER/CLUMP teach basic
  // proximity/hearing chases; ECO/OBSERVADOR are the two newly-introduced
  // mechanics (sound, sight) that belong at the front of the curve per the
  // design doc's own "1 mecânica por vez" philosophy for early levels.
  // HOUND and SKIN_STEALER moved to level 2 (see below) — their lessons
  // ("don't hold eye contact", "is this really a person?") land better
  // once the player has already met the basics.
  [LEVEL_1]: {
    id: LEVEL_1,
    displayLabel: "LEVEL 1",
    // The garage's ground floor (x 2..14, see levels/garageLayout.ts) is the
    // only floor with monsters; they never take the ramps.
    spawn: {
      kind: "static",
      roster: [
        { type: EntityType.DULLER, targetCell: [8, 12] },
        { type: EntityType.CLUMP, targetCell: [12, 26] },
        { type: EntityType.ECO, targetCell: [5, 34] },
        { type: EntityType.OBSERVADOR, targetCell: [10, 42] },
        { type: EntityType.DULLER, targetCell: [4, 22] },
      ],
    },
  },

  // Level 2 ("Pipe Dreams"): forced-chase for every mob regardless of type.
  // HOUND/SKIN_STEALER/WRETCH keep their original repeated presence;
  // IMITADOR/SOMBRA take over the slots CLUMP/DULLER used to fill (they
  // moved to being level-1-only — see above), keeping the same 11-slot,
  // 5-distinct-type shape the level always had.
  [LEVEL_2]: {
    id: LEVEL_2,
    displayLabel: "LEVEL 2",
    spawn: {
      kind: "static",
      roster: [
        { type: EntityType.HOUND, targetCell: [2, 7] },
        { type: EntityType.SKIN_STEALER, targetCell: [2, 16] },
        { type: EntityType.WRETCH, targetCell: [8, 25] },
        { type: EntityType.SOMBRA, targetCell: [18, 25] },
        { type: EntityType.IMITADOR, targetCell: [23, 21] },
        { type: EntityType.HOUND, targetCell: [23, 11] },
        { type: EntityType.WRETCH, targetCell: [29, 5] },
        { type: EntityType.SKIN_STEALER, targetCell: [38, 5] },
        { type: EntityType.IMITADOR, targetCell: [44, 12] },
        { type: EntityType.HOUND, targetCell: [44, 24] },
        { type: EntityType.WRETCH, targetCell: [44, 35] },
      ],
    },
  },

  // Level 6 ("Lights Out", secret): summons stalkers while a player's
  // flashlight remains on, rather than using a fixed roster.
  [LIGHTS_OUT_LEVEL]: {
    id: LIGHTS_OUT_LEVEL,
    displayLabel: "LEVEL 6 (LIGHTS OUT)",
    spawn: {
      kind: "timedSummon",
      pool: [EntityType.DULLER, EntityType.SKIN_STEALER, EntityType.WRETCH, EntityType.HOUND],
      intervalS: 6.0,
      maxConcurrent: 5,
      spawnRadiusCells: [8, 14],
    },
  },

  // Level G (secret): fully bespoke boss ecosystem.
  [LEVEL_G]: {
    id: LEVEL_G,
    displayLabel: "LEVEL G",
    spawn: { kind: "bespoke" },
  },

  // Level 94 ("Motion"): the King is spawned on his throne when the
  // level loads and the Animations only when night falls, both by
  // GameEngine (spawnTownKing / spawnTownAnimations) following the level's
  // own timeline (levels/townDirector.ts) rather than a roster here.
  [OLD_TOWN_LEVEL]: {
    id: OLD_TOWN_LEVEL,
    displayLabel: "LEVEL 94 · MOTION",
    spawn: { kind: "bespoke" },
  },

  // The Poolrooms (theme: Level 37.2 "Dark Poolrooms"): CLUMP is Part 1's
  // native hazard (it loses you if you're submerged). The Vigia only waits
  // past Part 1's drained grate: one keeps Part 2 and one Part 3
  // (levels/poolLayout.ts). It never leaves its own part, so each must stand
  // where that part's floor is; outside Parts 2/3 it has no brain (see mobs/vigiaBrain.ts).
  [POOLROOMS_LEVEL]: {
    id: POOLROOMS_LEVEL,
    displayLabel: "POOLROOMS",
    spawn: {
      kind: "static",
      roster: [
        { type: EntityType.CLUMP, targetCell: poolRemap(24, 14) },
        { type: EntityType.VIGIA, targetCell: poolRemap(56, 30) },
        { type: EntityType.VIGIA, targetCell: poolRemap(55, 63) },
      ],
    },
  },

  // Brick Offices: a pack of Hounds patrols the five-switch route.
  [ELECTRICAL_ROOM_LEVEL]: {
    id: ELECTRICAL_ROOM_LEVEL,
    displayLabel: "LEVEL 3 · ELECTRICAL ROOM",
    spawn: {
      kind: "static",
      roster: [
        { type: EntityType.HOUND, targetCell: [13, 7] },
        { type: EntityType.HOUND, targetCell: [21, 10] },
        { type: EntityType.HOUND, targetCell: [31, 8] },
        { type: EntityType.HOUND, targetCell: [14, 24] },
        { type: EntityType.HOUND, targetCell: [28, 24] },
        { type: EntityType.HOUND, targetCell: [42, 25] },
        { type: EntityType.HOUND, targetCell: [13, 41] },
        { type: EntityType.HOUND, targetCell: [31, 41] },
      ],
    },
  },

  [ABANDONED_OFFICE_LEVEL]: {
    id: ABANDONED_OFFICE_LEVEL,
    displayLabel: "LEVEL 4 · ABANDONED OFFICE",
    spawn: { kind: "bespoke" },
  },

  // Level FUN: no roster on purpose. Partygoers are scripted glimpses and set
  // pieces (see levels/funDirector.ts), never hunters, so nothing here can
  // start chasing the group.
  [FUN_LEVEL]: {
    id: FUN_LEVEL,
    displayLabel: "LEVEL FUN",
    spawn: { kind: "bespoke" },
  },

  // Level 79 ("Space Station"): exploration and a navigation puzzle (see
  // levels/spaceDirector.ts), stalked by O Alien. It starts at the east end of
  // the spine, as far from the dock as the station goes; the cabins are where
  // the crew hides from it (see mobs/alien.ts).
  [SPACE_LEVEL]: {
    id: SPACE_LEVEL,
    displayLabel: "LEVEL 79 · SPACE STATION",
    spawn: {
      kind: "static",
      roster: [{ type: EntityType.ALIEN, targetCell: [26, 15] }],
    },
  },
};
