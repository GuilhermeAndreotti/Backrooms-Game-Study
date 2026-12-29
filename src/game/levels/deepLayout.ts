/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Levels 7 & 8 as one level (network id DEEP_LEVEL): the hand-laid plan,
 * shared by the client (map, world, director) and the server (proximity
 * checks for the shared puzzle). No `three` here.
 *
 * Two halves on one 96×96 grid of 4 m cells, played in order — 7, then 8:
 *
 *  - Level 7, "Thalassophobia" (west): an endless ocean under a bright day
 *    sky. The entrance room stands on a concrete column 4.5 m above the
 *    water, its doorway opening straight onto the drop. Under it rises a
 *    mountain; a cave mouth on the mountain's flank, deep in the Midnight
 *    zone, is the flooded sump into the caves, shut by a locked gate. The
 *    gate's key lies in one of the drowned houses on a shelf to the
 *    south-west (Tiny's water). West of the room, a ring of giant pipes and
 *    pillars stands around a stone platform. Islands break the surface.
 *  - Level 8, "Cave Systems" (east): karst caves, entered from a pool where
 *    the sump surfaces. The 9th Road runs from that pool past the M.E.G.
 *    camp (Hollow Nest), along Hyperspace Lane, through the Chamber of
 *    Instruments (ring its rocks in the order the camp's note gives to open
 *    the door at the road's end), a tidal gallery and the spiders' hive,
 *    past tar pools to that door: the way out.
 *
 * Depths are the wiki's, compressed: Daylight 0 to −5 m, Twilight to −13,
 * Midnight to −32 (the sump runs at its bottom), the Abyss below.
 */

/** Grid and cell size (m). */
export const DEEP_GRID = 96;
export const DEEP_CELL = 4;

/** The ocean's surface (world Y). */
export const SEA_SURFACE = 0;
/** Zone floors (world Y of each zone's bottom). */
export const DAYLIGHT_BOTTOM = -5;
export const TWILIGHT_BOTTOM = -13;
export const MIDNIGHT_BOTTOM = -32;

/** The caves' walking level, and the cave pool's surface. */
export const CAVE_Y = -19.8;
export const CAVE_POOL_SURFACE = -20;

/** The tidal gallery: its floor, its roof, and the water at high tide / low tide. */
export const GALLERY_FLOOR = CAVE_Y - 3.6;
export const GALLERY_ROOF = CAVE_Y - 0.6;
export const TIDE_HIGH = CAVE_Y - 0.2;
export const TIDE_LOW = GALLERY_ROOF - 1.6;
/** Seconds for one full tide (high → low → high). */
export const TIDE_PERIOD_S = 70;

export type DeepZone = "air" | "daylight" | "twilight" | "midnight" | "abyss";

export function deepZoneAt(y: number): DeepZone {
  if (y >= SEA_SURFACE) return "air";
  if (y >= DAYLIGHT_BOTTOM) return "daylight";
  if (y >= TWILIGHT_BOTTOM) return "twilight";
  if (y >= MIDNIGHT_BOTTOM) return "midnight";
  return "abyss";
}

export type DeepKind =
  | "sea" // open ocean
  | "island" // dry rock breaking the surface
  | "room" // the entrance room, hanging from the ceiling
  | "platform" // the stone platform inside the pipe ring
  | "tunnel" // the flooded sump between the halves
  | "house" // inside a drowned house
  | "pool" // the caves' entrance pool
  | "cave" // dry cave floor
  | "camp" // Hollow Nest: the M.E.G. camp (safe)
  | "lane" // Hyperspace Lane: cave floor beside a glowing stream
  | "gallery" // the tidal gallery
  | "stairs" // into / out of the gallery
  | "hive" // the spiders' chamber
  | "tar" // a tar pool
  | "gas"; // a pocket of bad air

export interface DeepStair { dx: number; dz: number; from: number; to: number }

export interface DeepCell {
  kind: DeepKind;
  /** Top of the floor here (m). */
  floor: number;
  /** Water surface, or null where it's dry. Tidal cells' value is live (see setTideLevel). */
  water: number | null;
  /** Underside of a roof over the water; Infinity where it's open above. */
  ceil: number;
  stair?: DeepStair;
  /** Which half of the level it belongs to. */
  half: 7 | 8;
}

export interface DeepLadder {
  /** The cell you climb from... */
  x: number; z: number;
  /** ...toward this neighbour (unit step), whose floor is `top`. */
  dx: number; dz: number;
  top: number;
}

// --- Level 7: the ocean ------------------------------------------------------

/** The ocean's cells (inclusive). Everything outside is solid. */
export const OCEAN = { x1: 2, z1: 2, x2: 53, z2: 53 } as const;

/** The entrance room (cells, inclusive): floor 4.5 m above the water. */
export const ROOM = { x1: 39, z1: 16, x2: 41, z2: 18 } as const;
export const ROOM_FLOOR = SEA_SURFACE + 4.5;
export const ROOM_CEIL = ROOM_FLOOR + 3;
/** The open doorway: the ocean cell right past the room's south edge. */
export const HATCH = { gx: 40, gz: 19 } as const;
/** The rope ladder, when someone has let it down: from the water at the hatch up into the room. */
export const ROPE_LADDER: DeepLadder = { x: HATCH.gx, z: HATCH.gz, dx: 0, dz: -1, top: ROOM_FLOOR };
/** Where the rolled-up ladder is let down from (inside the room, by the doorway). */
export const LADDER_SPOT = { gx: 40, gz: 18 } as const;

/** The mountain under the room: its peak and how fast it falls away (m per cell). */
export const MOUNTAIN = { gx: 40, gz: 23, peak: -10, slope: 1.7 } as const;
/** The abyss floor everywhere the mountain doesn't reach. */
export const ABYSS_FLOOR = -38;

/** The pipe ring: the platform's centre and its height. The trapdoor is at the centre. */
export const PIPE_RING = { gx: 26, gz: 20, floor: -8 } as const;
/** Pillars of the ring (cell offsets from its centre), and the three valves on them. */
export const RING_PILLARS: [number, number][] = [[-3, 0], [3, 0], [0, -3], [0, 3], [-2, -2], [2, -2], [-2, 2], [2, 2]];
export const VALVES: [number, number][] = [[PIPE_RING.gx - 3, PIPE_RING.gz], [PIPE_RING.gx + 3, PIPE_RING.gz], [PIPE_RING.gx, PIPE_RING.gz + 3]];
/** World Y the valves are mounted at (on the pillars, just above the platform). */
export const VALVE_Y = PIPE_RING.floor + 1.2;

/**
 * The drowned neighbourhood: a shelf in the Twilight zone, south-west of the
 * room, with a row of houses on it. Each house is one cell, its roof low over
 * the floor, its door on one side; one of them (by seed) holds the gate's key.
 * Tiny can't follow you inside.
 */
export const SHELF = { x1: 11, z1: 31, x2: 23, z2: 40, floor: -11 } as const;
export type HouseDoor = "n" | "s" | "e" | "w";
export const HOUSES: { gx: number; gz: number; door: HouseDoor }[] = [
  { gx: 13, gz: 33, door: "s" },
  { gx: 17, gz: 33, door: "s" },
  { gx: 21, gz: 33, door: "s" },
  { gx: 13, gz: 38, door: "n" },
  { gx: 17, gz: 38, door: "n" },
  { gx: 21, gz: 38, door: "n" },
];
/** Under a house's roof (world Y). */
export const HOUSE_CEIL = SHELF.floor + 3.2;

/** Small deterministic hash of the room's seed (the server and every client agree). */
function seedHash(seed: number, salt: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

/** Which house holds the gate's key. */
export function deepKeyHouse(seed: number): number {
  return seedHash(seed, 7) % HOUSES.length;
}

/** The order the cave's four rock instruments must be rung in to open the road's end (indices into INSTRUMENTS). */
export function deepChimeOrder(seed: number): number[] {
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = seedHash(seed, 31 + i) % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** Islands: centre and radius (cells). The first carries Fort Surrender's ruins. */
export const ISLANDS: { gx: number; gz: number; r: number }[] = [
  { gx: 33, gz: 31, r: 2 },
  { gx: 12, gz: 12, r: 2 },
  { gx: 17, gz: 43, r: 1 },
  { gx: 47, gz: 44, r: 1 },
];
export const ISLAND_FLOOR = SEA_SURFACE + 0.5;

/** The sump: a flooded tunnel from the mountain's east flank to the caves' pool. */
export const SUMP = { x1: 51, x2: 57, gz: 24, floor: -30, roof: -26.5 } as const;
/** The gate in it (locked: the key is in a drowned house), and its lock, on the tunnel's north wall just inside the mouth. */
export const SUMP_GATE = { gx: 54, gz: 24 } as const;
export const SUMP_LOCK = { gx: 51, gz: 24, y: -28.5 } as const;

/** Where the sound of the cave's rock instruments comes out in the ocean (far from the pipe ring). */
export const LURE_SPOT = { gx: 46, gz: 36 } as const;

// --- Level 8: the caves ------------------------------------------------------

export const CAVES = { x1: 56, z1: 4, x2: 93, z2: 92 } as const;

interface Rect { x1: number; z1: number; x2: number; z2: number; kind: DeepKind }

/** The caves, as rectangles of floor (later ones win). The 9th Road runs through them in this order. */
const CAVE_RECTS: Rect[] = [
  { x1: 58, z1: 22, x2: 60, z2: 26, kind: "pool" },
  { x1: 61, z1: 20, x2: 66, z2: 28, kind: "cave" }, // the entrance hall
  { x1: 64, z1: 14, x2: 65, z2: 19, kind: "cave" }, // tube up to the camp
  { x1: 61, z1: 8, x2: 68, z2: 13, kind: "camp" }, // Hollow Nest
  { x1: 67, z1: 23, x2: 81, z2: 25, kind: "lane" }, // Hyperspace Lane
  { x1: 71, z1: 26, x2: 72, z2: 29, kind: "cave" }, // the branch to the bad air
  { x1: 69, z1: 30, x2: 74, z2: 35, kind: "gas" },
  { x1: 79, z1: 17, x2: 80, z2: 22, kind: "cave" }, // up to the instruments
  { x1: 76, z1: 8, x2: 85, z2: 16, kind: "cave" }, // the Chamber of Instruments
  { x1: 78, z1: 26, x2: 80, z2: 41, kind: "cave" }, // the road south
  { x1: 78, z1: 42, x2: 80, z2: 42, kind: "stairs" },
  { x1: 78, z1: 43, x2: 80, z2: 51, kind: "gallery" },
  { x1: 78, z1: 52, x2: 80, z2: 52, kind: "stairs" },
  { x1: 68, z1: 53, x2: 90, z2: 68, kind: "hive" },
  { x1: 82, z1: 69, x2: 86, z2: 80, kind: "cave" }, // the tar stretch
  { x1: 84, z1: 81, x2: 88, z2: 86, kind: "cave" }, // the road's end
  { x1: 86, z1: 87, x2: 86, z2: 87, kind: "cave" }, // the alcove behind the locked door
];

/** Tar pools along the tar stretch (the road keeps a safe lane down its middle). */
export const TAR_CELLS: [number, number][] = [[82, 70], [82, 71], [86, 72], [86, 73], [82, 75], [83, 75], [86, 77], [86, 78], [82, 79]];

/** The gallery's one air pocket: a dome in its roof. */
export const AIR_POCKET = { gx: 79, gz: 47, ceil: CAVE_Y + 0.9 } as const;

/** Where everyone arrives (the room, Level 7), and the caves' entrance hall (where the tar and the Abyss leave you). */
export const SPAWN_7 = { gx: 40, gz: 17 } as const;
export const SPAWN_8 = { gx: 62, gz: 25 } as const;
/** The far end of the 9th Road: the alcove behind the door that the instruments open, the level's way out. */
export const CAVE_EXIT = { gx: 86, gz: 87 } as const;

/** Hollow Nest's fixtures: the field radio (links the halves), the charging bench, and the note with the instruments' order. */
export const RADIO_SPOT = { gx: 63, gz: 9 } as const;
export const CHARGER_SPOT = { gx: 66, gz: 9 } as const;
export const NOTE_SPOT = { gx: 62, gz: 12 } as const;

/** The Chamber of Instruments: rock formations that ring like instruments. */
export const INSTRUMENTS: { gx: number; gz: number; kind: "chimes" | "drum" | "pipe" | "string" }[] = [
  { gx: 77, gz: 9, kind: "chimes" },
  { gx: 84, gz: 9, kind: "drum" },
  { gx: 77, gz: 15, kind: "pipe" },
  { gx: 84, gz: 15, kind: "string" },
];

/** Spider nests in the hive (cells). Each spider keeps within NEST_LEASH cells of its nest. */
export const NESTS: [number, number][] = [[71, 56], [76, 64], [83, 57], [88, 65], [73, 66]];
export const NEST_LEASH = 4;

/** 9th Road markers (cells), in road order. Their numbers are painted on the ceiling. */
export const ROAD_MARKERS: [number, number][] = [
  [62, 24], [66, 24], [71, 24], [76, 24], [79, 30], [79, 37], [79, 45], [79, 50],
  [79, 55], [80, 61], [84, 67], [84, 73], [85, 79], [86, 84],
];

/** Light guides: glowing orbs that drift along the road. The two `lure` ones drift toward tar. */
export const LIGHT_GUIDES: { gx: number; gz: number; lure?: boolean }[] = [
  { gx: 68, gz: 24 }, { gx: 74, gz: 24 }, { gx: 79, gz: 33 }, { gx: 79, gz: 54 },
  { gx: 81, gz: 60 }, { gx: 84, gz: 70, lure: true }, { gx: 85, gz: 76, lure: true }, { gx: 86, gz: 82 },
];

// --- The cells ---------------------------------------------------------------

const cells = new Map<number, DeepCell>();
const key = (x: number, z: number) => x * DEEP_GRID + z;
/** Cells whose water is the tide's (the gallery and its stairs). */
const tidal: DeepCell[] = [];

function seabed(gx: number, gz: number): number {
  const d = Math.hypot(gx - MOUNTAIN.gx, gz - MOUNTAIN.gz);
  let floor = Math.max(ABYSS_FLOOR, MOUNTAIN.peak - d * MOUNTAIN.slope);
  // A gentle, fixed undulation so the abyss floor isn't a table.
  floor += Math.sin(gx * 0.7) * Math.cos(gz * 0.55) * 1.2;
  // The pipe ring's plinth, rising out of the deep.
  if (Math.abs(gx - PIPE_RING.gx) <= 1 && Math.abs(gz - PIPE_RING.gz) <= 1) floor = PIPE_RING.floor;
  // The drowned neighbourhood's shelf, its edges falling away as a slope rather than a step.
  const sdx = Math.max(SHELF.x1 - gx, 0, gx - SHELF.x2), sdz = Math.max(SHELF.z1 - gz, 0, gz - SHELF.z2);
  const shelfDist = Math.hypot(sdx, sdz);
  if (shelfDist === 0) floor = SHELF.floor;
  else if (shelfDist <= 5) floor = Math.max(floor, SHELF.floor - shelfDist * 5);
  // The sump's mouth: the flank at the tunnel is carved down to it.
  if (gz >= SUMP.gz - 1 && gz <= SUMP.gz + 1 && gx >= SUMP.x1 - 3 && gx < SUMP.x1) floor = Math.min(floor, SUMP.floor + 0.5);
  return floor;
}

function build() {
  // The ocean.
  for (let x = OCEAN.x1; x <= OCEAN.x2; x++) {
    for (let z = OCEAN.z1; z <= OCEAN.z2; z++) {
      const plinth = Math.abs(x - PIPE_RING.gx) <= 1 && Math.abs(z - PIPE_RING.gz) <= 1;
      cells.set(key(x, z), { kind: plinth ? "platform" : "sea", floor: seabed(x, z), water: SEA_SURFACE, ceil: Infinity, half: 7 });
    }
  }
  for (const isl of ISLANDS) {
    for (let x = isl.gx - isl.r; x <= isl.gx + isl.r; x++) {
      for (let z = isl.gz - isl.r; z <= isl.gz + isl.r; z++) {
        if (Math.hypot(x - isl.gx, z - isl.gz) > isl.r + 0.5) continue;
        cells.set(key(x, z), { kind: "island", floor: ISLAND_FLOOR, water: null, ceil: Infinity, half: 7 });
      }
    }
  }
  for (const h of HOUSES) cells.set(key(h.gx, h.gz), { kind: "house", floor: SHELF.floor, water: SEA_SURFACE, ceil: HOUSE_CEIL, half: 7 });
  for (let x = ROOM.x1; x <= ROOM.x2; x++) {
    for (let z = ROOM.z1; z <= ROOM.z2; z++) cells.set(key(x, z), { kind: "room", floor: ROOM_FLOOR, water: null, ceil: ROOM_CEIL, half: 7 });
  }
  // The sump.
  for (let x = SUMP.x1; x <= SUMP.x2; x++) {
    cells.set(key(x, SUMP.gz), { kind: "tunnel", floor: SUMP.floor, water: SEA_SURFACE, ceil: SUMP.roof, half: x <= 54 ? 7 : 8 });
  }
  // The caves.
  for (const r of CAVE_RECTS) {
    for (let x = r.x1; x <= r.x2; x++) {
      for (let z = r.z1; z <= r.z2; z++) {
        let cell: DeepCell;
        switch (r.kind) {
          case "pool":
            cell = { kind: "pool", floor: SUMP.floor, water: CAVE_POOL_SURFACE, ceil: Infinity, half: 8 };
            break;
          case "gallery":
            cell = { kind: "gallery", floor: GALLERY_FLOOR, water: TIDE_HIGH, ceil: x === AIR_POCKET.gx && z === AIR_POCKET.gz ? AIR_POCKET.ceil : GALLERY_ROOF, half: 8 };
            tidal.push(cell);
            break;
          case "stairs": {
            const down = z === 42; // north stairs lead down (+z), south stairs lead up
            cell = { kind: "stairs", floor: CAVE_Y, water: TIDE_HIGH, ceil: Infinity, half: 8, stair: down ? { dx: 0, dz: 1, from: CAVE_Y, to: GALLERY_FLOOR } : { dx: 0, dz: 1, from: GALLERY_FLOOR, to: CAVE_Y } };
            tidal.push(cell);
            break;
          }
          default:
            cell = { kind: r.kind, floor: CAVE_Y, water: null, ceil: Infinity, half: 8 };
        }
        cells.set(key(x, z), cell);
      }
    }
  }
  for (const [x, z] of TAR_CELLS) {
    const c = cells.get(key(x, z));
    if (c) c.kind = "tar";
  }
}
build();

/** The authored cell at (gx, gz), or undefined where it's solid rock. */
export function deepCellAt(gx: number, gz: number): DeepCell | undefined {
  return cells.get(key(gx, gz));
}

/** Every authored cell, for the map's carve and the world builder. */
export function forEachDeepCell(fn: (gx: number, gz: number, cell: DeepCell) => void) {
  for (const [k, cell] of cells) fn(Math.floor(k / DEEP_GRID), k % DEEP_GRID, cell);
}

/** Floor of a stair cell at a world position (a continuous ramp). */
export function deepStairHeight(cell: DeepCell, gx: number, gz: number, wx: number, wz: number): number {
  const s = cell.stair!;
  const t = ((wx - (gx + 0.5) * DEEP_CELL) * s.dx + (wz - (gz + 0.5) * DEEP_CELL) * s.dz) / DEEP_CELL + 0.5;
  return s.from + (s.to - s.from) * Math.max(0, Math.min(1, t));
}

/**
 * The tide (every client and the server compute it from the same clock): 0 at
 * high water, 1 at low. Drained, the gallery is dry for good.
 */
export function tidePhase(elapsedS: number): number {
  return 0.5 - 0.5 * Math.cos((elapsedS / TIDE_PERIOD_S) * Math.PI * 2);
}

/** Sets the tidal cells' water for this moment (null: drained). */
export function setTideLevel(level: number | null) {
  for (const c of tidal) c.water = level === null ? null : c.kind === "stairs" ? Math.min(level, CAVE_Y - 0.05) : level;
}

/** The water level for a tide phase (0 high .. 1 low). */
export function tideLevel(phase: number): number {
  return TIDE_HIGH + (TIDE_LOW - TIDE_HIGH) * phase;
}

/** Which half of the level a cell belongs to (undefined: solid rock). */
export function deepHalfAt(gx: number, gz: number): 7 | 8 | undefined {
  return cells.get(key(gx, gz))?.half;
}

/**
 * Where each entity type may go. The swimmers keep to the open ocean; the
 * cave mobs to dry cave floor (never water, never the camp); the Wrangler
 * also through the rock between the caves.
 */
export function deepEntityMayEnter(type: string, gx: number, gz: number): boolean {
  const cell = cells.get(key(gx, gz));
  switch (type) {
    case "TINY":
    case "THING":
      return !!cell && (cell.kind === "sea" || cell.kind === "platform");
    case "WRANGLER":
      if (!cell) return gx > CAVES.x1 && gx < CAVES.x2 && gz > CAVES.z1 && gz < CAVES.z2;
      return cell.half === 8 && cell.kind !== "camp" && cell.water === null && cell.kind !== "pool";
    default:
      return !!cell && cell.half === 8 && cell.kind !== "camp" && cell.kind !== "pool" && cell.kind !== "gallery" && cell.kind !== "stairs" && cell.kind !== "tar";
  }
}

/** Whether a world position is over the ocean's half (open sea, platform, islands, room, the sump's ocean end). */
export function deepInOcean(x: number, z: number): boolean {
  return cells.get(key(Math.floor(x / DEEP_CELL), Math.floor(z / DEEP_CELL)))?.half === 7;
}

/** World centre of a cell. */
export function deepCellCenter(gx: number, gz: number): { x: number; z: number } {
  return { x: (gx + 0.5) * DEEP_CELL, z: (gz + 0.5) * DEEP_CELL };
}
