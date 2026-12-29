/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Backrooms Level 0 -- game + realtime relay server.
 *
 * One Node process serves the built client and the WebSocket relay, so a VPS
 * only needs a single port open (or a single reverse-proxy upstream).
 */

import "dotenv/config";
import { tickSuperGuard, type SuperGuardState, type SuperGuardFrame } from "./src/shared/superGuard";
import express from "express";
import compression from "compression";
import path from "path";
import http from "http";
import { WebSocketServer, WebSocket } from "ws";
import { ALL_ENTITY_TYPES } from "./src/shared/entityTypes";
import { GIVE_RANGE_SERVER, isInventoryItemId, isQuickChatId } from "./src/shared/items";
import { ROOM_CHEATS, SUDO_CHEAT, SUIT_COLORS, type DeathAction, type RoomCheat, type RoomConfig } from "./src/types/game";
import { sanitizeOutfit, type Outfit } from "./src/shared/outfit";
import { ChessGame, initialPosition, toFen, type Color, type Promotion } from "./src/shared/chess";
import { EMPTY_POWER_CHESS, PowerChessGame, type PowerChessNetState } from "./src/shared/powerChess";

const INITIAL_FEN = toFen(initialPosition());
import { LOBBY_LEVEL, LEVEL_1, MAIN_LEVELS, FUN_LEVEL, SPACE_LEVEL, HOTEL_LEVEL, LEVEL_G, LIGHTS_OUT_LEVEL, OLD_TOWN_LEVEL, POOLROOMS_LEVEL, ELECTRICAL_ROOM_LEVEL, ABANDONED_OFFICE_LEVEL, ENDING_LEVELS, DEEP_LEVEL, nextMainLevel } from "./src/game/levels/constants";
import { CAVE_EXIT, DEEP_CELL, HOUSES, INSTRUMENTS, LADDER_SPOT, RADIO_SPOT, ROOM_FLOOR, SHELF, SUMP_LOCK, VALVES, VALVE_Y, deepChimeOrder, deepKeyHouse } from "./src/game/levels/deepLayout";
import { applyHotelAction, createHotelState, createHotelWorldState, parseHotelAction, type HotelState, type HotelWorldState } from "./src/shared/hotel";
import { HOTEL_EXIT, hotelCenter } from "./src/game/levels/hotelLayout";
import { POOL_LEVER_COUNT, POOL_ROOM_COUNT, POOL_VALVE_COUNT, POOL_VALVES_PER_ROOM, poolValveOrderForSeed } from "./src/game/poolroomsPuzzle";
import { Leaderboard } from "./src/server/leaderboard";
import { TraceStore } from "./src/server/traces";
import { sanitizeTraceCause } from "./src/shared/traces";
import { detourAfter, exitOptions, mainExitOf, pickExit, tallyExitVotes, type RouteState } from "./src/shared/route";
import { emptyHabits, sanitizeHabits, type Habits } from "./src/shared/habits";

// ---------------------------------------------------------------------------
// Configuration (everything overridable from the environment / .env)
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const WS_PATH = process.env.WS_PATH ?? "/ws";

/** Players allowed in a single room. */
const ROOM_CAPACITY = Number(process.env.ROOM_CAPACITY ?? 4);
/** Rooms allowed to exist at once; protects a small VPS from unbounded growth. */
const MAX_ROOMS = Number(process.env.MAX_ROOMS ?? 200);
/** Total simultaneous connections accepted. */
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS ?? 200);

/** How often each room broadcasts a movement snapshot. */
const TICK_HZ = Number(process.env.TICK_HZ ?? 20);
const TICK_MS = Math.max(20, Math.round(1000 / TICK_HZ));

/** Largest accepted client frame; anything bigger is a bug or an attack. */
// 16KB: comfortably fits a WebRTC SDP offer/answer (VOIP signaling), the
// largest frame this relay ever sees.
const MAX_MESSAGE_BYTES = 16 * 1024;
/** Where the speedrun leaderboard is kept between restarts. */
const LEADERBOARD_FILE = process.env.LEADERBOARD_FILE ?? path.join(process.cwd(), "data", "leaderboard.json");
/** Where traces of earlier expeditions (deaths, per level) are kept across restarts. */
const TRACES_FILE = process.env.TRACES_FILE ?? path.join(process.cwd(), "data", "traces.json");

/** Silence a client that has not answered a ping within this window. */
const HEARTBEAT_MS = 30_000;

const MAX_NAME_LENGTH = 24;
const MAX_CHAT_LENGTH = 240;
/** Chat messages allowed per player per CHAT_WINDOW_MS. */
const CHAT_BURST = 8;
const CHAT_WINDOW_MS = 10_000;
/** Item hand-offs allowed per player per GIVE_WINDOW_MS. */
const GIVE_BURST = 4;
const GIVE_WINDOW_MS = 5_000;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface PlayerState {
  id: string;
  name: string;
  room: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flashlight: boolean;
  state: string; // 'idle' | 'walking' | 'running' | 'crouching'
  level: number;
  suitColor: string; // hex, validated against SUIT_COLORS at join time
  /**
   * Died (sanity at zero, ...) and is spectating. Revived for everyone when
   * the room advances a level or resets; the room only resets once every
   * player is dead.
   */
  dead: boolean;
  exitReady: boolean;
  /** The exit this explorer voted for while waiting at it (see src/shared/route.ts), or null. Always set together with exitReady. */
  exitChoice: number | null;
  /** Speaking on proximity voice right now: the entities can hear it (src/game/systems/noiseBus.ts). */
  talking: boolean;
  /** 0..1, reported by the client: what the world authority's director paces itself by. Cosmetic trust only. */
  sanity: number;
  /**
   * Helmet face: 16x16 palette digits or an https image link (see src/utils/face.ts), or
   * "" for none. Sent with the join/roster messages only — stripped from the
   * movement snapshots so it isn't re-sent 20 times a second.
   */
  face: string;
  /**
   * Wardrobe accessories (src/shared/outfit.ts). Like `face`, only sent in
   * join/roster messages and `player_look`, never in movement snapshots.
   */
  outfit: Outfit;
  /** Last accepted "look" (ms), to rate-limit wardrobe changes. */
  lookAt: number;
  /**
   * Lobby SKIN cheat: an EntityType name worn instead of the hazmat suit, or
   * "" for none. Unlike `face`, this can change mid-session, so (unlike
   * `face`) it rides along on every movement snapshot.
   */
  monsterSkin: string;
  /**
   * Level FUN: the puzzle item in this explorer's hands ("p1:<n>"/"p3:<n>",
   * see funDirector.ts), or "" for none. Server-owned — set only by an
   * accepted "fun_take" — so a prop is only ever in one pair of hands, and
   * it rides the movement snapshots so teammates can draw it.
   */
  held: string;
}

/**
 * Hazmat suit colours the client offers (SUIT_COLORS in src/types/game.ts).
 * Anything a client sends outside this set is rejected and replaced with the
 * default.
 */
const ALLOWED_SUIT_COLORS = new Set(SUIT_COLORS);
const DEFAULT_SUIT_COLOR = "#deb81d";
/** Wardrobe changes are applied when it closes; this only stops a client spamming rebuilds. */
const LOOK_MIN_INTERVAL_MS = 500;

function sanitizeSuitColor(value: unknown): string {
  return typeof value === "string" && ALLOWED_SUIT_COLORS.has(value.toLowerCase())
    ? value.toLowerCase()
    : DEFAULT_SUIT_COLOR;
}

/** 16x16 pixels, one palette digit each (0 = transparent, 1-7 = FACE_PALETTE). */
const FACE_PATTERN = /^[0-7]{256}$/;

/** Longest image link accepted as a face — kept in sync with FACE_URL_MAX in src/utils/face.ts. */
const FACE_URL_MAX = 500;

/** A face is either 16x16 palette digits or an https image link (see faceImageUrl in src/utils/face.ts). */
function sanitizeFace(value: unknown): string {
  if (typeof value !== "string") return "";
  if (FACE_PATTERN.test(value)) return value;
  if (value.length > FACE_URL_MAX || !/^https:\/\/[^\s"'<>\\`]+$/i.test(value)) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname ? url.href : "";
  } catch {
    return "";
  }
}

/** Bodies the lobby's SKIN cheat may hand out — every monster type plus the NPC looks; kept in sync with client-side MONSTER_SKIN_TYPES. */
const MONSTER_SKIN_TYPES = new Set<string>([...ALL_ENTITY_TYPES, "OFFICE_WORKER", "PARTYGOER"]);

const ALLOWED_MOVE_STATES = new Set(["idle", "walking", "running", "crouching"]);

function sanitizeMonsterSkin(value: unknown): string {
  return typeof value === "string" && MONSTER_SKIN_TYPES.has(value) ? value : "";
}

interface Connection {
  superGuard?: SuperGuardState;
  ws: WebSocket;
  player: PlayerState;
  isAlive: boolean;
  chatTimestamps: number[];
  giveTimestamps: number[];
  hotelActionAt?: number;
}

interface Room {
  hadSuperGuards?: boolean;
  hotel: HotelState;
  hotelWorld: HotelWorldState;
  hotelEntities: ReturnType<typeof sanitizeEntities>;
  seed: number;
  /**
   * The level the whole room is on. Authoritative: a player reaching an exit
   * only *requests* an advance (see "level_transition_request"); this is what
   * actually decides it and gets broadcast back to everyone, so the group
   * always transitions together instead of each explorer noclipping into
   * their own separate next level.
   */
  level: number;
  /** Host-controlled settings, mutable only while the room is in the lobby. */
  config: RoomConfig;
  /** Cheats unlocked at the lobby terminal — they apply to every player in the room, for the room's lifetime. */
  cheats: Set<RoomCheat>;
  /** Player who can start the expedition from the lobby (first to join; passes on when they leave). */
  hostId: string;
  players: Map<string, PlayerState>;
  /** Sockets in this room, so a broadcast never scans unrelated connections. */
  connections: Set<Connection>;
  /** Players whose state changed since the last tick. */
  dirty: Set<string>;
  /** Last "authority" map broadcast (serialized), to only re-send on change. */
  authorityKey: string;
  /** Authoritative Poolrooms puzzle state; clients only render snapshots of it. */
  poolValvesTurned: Set<number>;
  poolValveRevision: number;
  /** Part 2's levers pulled so far (idempotent; all of them open the way to Part 3). */
  poolLevers: Set<number>;
  /** Level FUN puzzle facts announced so far ("kind:index"), replayed to explorers who arrive later. */
  funFacts: Set<string>;
  /**
   * Level 94 facts, replayed to explorers who arrive later: a clock part found,
   * the clock started, a building put back on the model, the model solved.
   */
  townFacts: Map<string, [string, number]>;
  /**
   * Map pickups (almond water, notes, Level G documents...) already taken,
   * per level: consumable id -> Level G document index (-1 for anything
   * else). Dropped once nobody is on that level any more.
   */
  consumed: Map<number, Map<string, number>>;
  /** Level 1: someone typed floor 2's car code, so the shutter to floor 3 is up. */
  garageGateOpen: boolean;
  /** Abandoned Office: which programmers' door IDs someone has found (seniority slots 0-2). */
  megIds: Set<number>;
  /** The lobby's chess table: who sits where, and the game they're playing. */
  chess: ChessTable;
  /** The lobby's second table, "Xadrez Anômalo" (chess with power cards). */
  powerChess: PowerChessTable;
  /**
   * The speedrun being timed: from leaving the lobby for Level 0 to Level 79's
   * ending. Null when the expedition started elsewhere (the level picker) or
   * the room is back in its lobby. `cheats`: the room had any unlocked.
   */
  run: { startedAt: number; cheats: boolean } | null;
  /** Where the current level's ordinary exit leads while the group is on a secret detour (src/shared/route.ts). */
  detourReturn: number | null;
  /** How this group plays, learned by the world authority (src/shared/habits.ts). */
  habits: Habits;
  /** Last accepted "habits" frame (ms), to rate-limit them. */
  habitsAt: number;
  /** Levels 7 & 8's shared puzzle (see deepSnapshot). */
  deep: DeepRoomState;
  /** Levels 7 & 8: which half each explorer arrived in (assigned on entering the level). */
  deepSides: Map<string, 7 | 8>;
}

interface DeepRoomState {
  /** Someone found the sump gate's key in the drowned houses (it's the group's). */
  key: boolean;
  /** Instruments rung in the right order so far (see deepChimeOrder). */
  chimes: number;
  /** All four rung in order: the door at the 9th Road's end is open. */
  doorOpen: boolean;
  ladder: boolean;
  valves: Set<number>;
  sumpOpen: boolean;
  radio: boolean;
  /** When the room entered the level (ms): the tide's clock. */
  startedAt: number;
  /** Until when Tiny is lured by the rock instruments (ms). */
  lureUntil: number;
  /** Last instrument rung (ms), to rate-limit them. */
  instrumentAt: number;
}

function freshDeep(): DeepRoomState {
  return { key: false, chimes: 0, doorOpen: false, ladder: false, valves: new Set(), sumpOpen: false, radio: false, startedAt: Date.now(), lureUntil: 0, instrumentAt: 0 };
}

/** How long a rung instrument keeps Tiny lured (ms). */
const DEEP_LURE_MS = 25000;

function deepSnapshot(room: Room) {
  const now = Date.now();
  const d = room.deep;
  return {
    type: "deep_state",
    level: DEEP_LEVEL,
    key: d.key,
    chimes: d.chimes,
    doorOpen: d.doorOpen,
    ladder: d.ladder,
    valves: [...d.valves].sort((a, b) => a - b),
    sumpOpen: d.sumpOpen,
    radio: d.radio,
    elapsed: (now - d.startedAt) / 1000,
    lure: Math.max(0, (d.lureUntil - now) / 1000),
  };
}

/**
 * Levels 7 & 8 are played in order: everyone arrives in the ocean's entrance
 * room (7) and reaches the caves (8) through the sump once its gate is
 * unlocked. The per-explorer side stays in the protocol (it picks the spawn).
 */
function assignDeepSides(room: Room) {
  room.deepSides.clear();
  room.players.forEach((p) => {
    if (p.level === LOBBY_LEVEL && room.level !== LOBBY_LEVEL) return;
    room.deepSides.set(p.id, 7);
  });
}

/** A late arrival on Levels 7 & 8 starts in the entrance room too. */
function deepSideFor(room: Room, id: string): 7 | 8 {
  room.deepSides.set(id, 7);
  return 7;
}

/** Everyone's half, for a transition into Levels 7 & 8. */
function deepSidesPayload(room: Room): Record<string, 7 | 8> | undefined {
  if (room.level !== DEEP_LEVEL) return undefined;
  return Object.fromEntries(room.deepSides);
}

/** Whether the player stands within `reach` m (and `yReach` m of height, when given) of a cell's centre. */
function nearDeepCell(p: PlayerState, gx: number, gz: number, reach: number, y?: number, yReach = 4): boolean {
  const x = (gx + 0.5) * DEEP_CELL, z = (gz + 0.5) * DEEP_CELL;
  if (Math.hypot(p.x - x, p.z - z) > reach) return false;
  return y === undefined || Math.abs(p.y - y) < yReach;
}

/** Called whenever the room enters Levels 7 & 8: a fresh puzzle and a fresh split. */
function enterDeep(room: Room) {
  room.deep = freshDeep();
  assignDeepSides(room);
}

const rooms = new Map<string, Room>();
const connections = new Map<WebSocket, Connection>();
const leaderboard = new Leaderboard(LEADERBOARD_FILE);
const traces = new TraceStore(TRACES_FILE);

function routeOf(room: Room): RouteState {
  return { detourReturn: room.detourReturn, secretRoutes: room.config.secretRoutes !== false };
}

/** What clients need to show the run clock (elapsed, not a timestamp: their clocks differ from ours). */
function runInfo(room: Room) {
  return room.run ? { elapsed: Date.now() - room.run.startedAt, cheats: room.run.cheats } : null;
}

/** Level 79's ending reached: the run's time goes on the boards (any%, and no-cheats if it qualifies). */
function finishRun(room: Room) {
  const run = room.run;
  if (!run) return;
  room.run = null;
  const ms = Date.now() - run.startedAt;
  const names = expeditionPlayers(room).map((p) => p.name);
  const entry = { names, ms, at: Date.now(), cheats: run.cheats };
  const rankAny = leaderboard.add("any", entry);
  const rankClean = run.cheats ? null : leaderboard.add("clean", { ...entry });
  console.log(`Room "${[...room.players.values()][0]?.room}" finished a run in ${ms} ms (cheats: ${run.cheats})`);
  broadcastToRoom(room, { type: "run_result", ms, cheats: run.cheats, rankAny, rankClean });
}

const DEFAULT_ROOM_CONFIG: RoomConfig = {
  deathAction: "current_level",
  secretRoutes: true,
};
const DEATH_ACTIONS = new Set<DeathAction>(["current_level", "level_0", "lobby"]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Strips control characters: they render as garbage and can break terminals. */
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS, "").trim().slice(0, maxLength);
}

/** Invite codes: 6 characters, no lookalikes (0/O, 1/I). Example: AB4D3X. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
  return Date.now().toString(36).toUpperCase().slice(-CODE_LENGTH);
}

/** Uppercased alphanumeric code, or "" if the input can't be a room code. */
function sanitizeRoomCode(value: unknown): string {
  const raw = typeof value === "string" ? value.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  return raw.length >= 4 && raw.length <= 12 ? raw : "";
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function sanitizeRoomConfig(value: unknown, current: RoomConfig): RoomConfig {
  const raw = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const deathAction = DEATH_ACTIONS.has(raw.deathAction as DeathAction)
    ? raw.deathAction as DeathAction
    : current.deathAction;
  const secretRoutes = typeof raw.secretRoutes === "boolean"
    ? raw.secretRoutes
    : current.secretRoutes ?? DEFAULT_ROOM_CONFIG.secretRoutes;
  return { deathAction, secretRoutes };
}

function send(ws: WebSocket, payload: unknown) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

/** Broadcast to everyone in a room, optionally skipping one connection. */
function broadcastToRoom(room: Room, payload: unknown, exclude?: Connection) {
  const raw = JSON.stringify(payload);
  room.connections.forEach((conn) => {
    if (conn === exclude) return;
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(raw);
  });
}

// ---------------------------------------------------------------------------
// World authority (monsters, smilers, blackouts)
// ---------------------------------------------------------------------------
//
// Monster AI and the level-wide blackout rolls used to run independently on
// every client, off Math.random — so each explorer saw different monsters in
// different places. Now, per level, exactly one client simulates them (the
// longest-connected player on that level: room.players keeps join order) and
// streams the result; everyone else on that level just renders it. When that
// player leaves or changes level, the next one takes over seamlessly, since
// every client already holds the full replicated state.

/** Level (as a string key) -> id of the player simulating it. */
function computeAuthority(room: Room): Record<string, string> {
  const byLevel: Record<string, string> = {};
  // Living players first: a spectator shouldn't be the one simulating monsters.
  room.players.forEach((p) => {
    const key = String(p.level);
    if (!p.dead && !p.exitReady && !(key in byLevel)) byLevel[key] = p.id;
  });
  room.players.forEach((p) => {
    const key = String(p.level);
    if (!p.exitReady && !(key in byLevel)) byLevel[key] = p.id;
  });
  return byLevel;
}

/** Broadcasts the authority map if it changed since the last broadcast. */
function refreshAuthority(room: Room) {
  const byLevel = computeAuthority(room);
  const key = JSON.stringify(byLevel);
  if (key === room.authorityKey) return;
  room.authorityKey = key;
  broadcastToRoom(room, { type: "authority", byLevel });
}

/** Sends to every player in the room currently on `level`, except `exclude`. */
function broadcastToLevel(room: Room, level: number, payload: unknown, exclude?: Connection) {
  const raw = JSON.stringify(payload);
  room.connections.forEach((conn) => {
    if (conn === exclude || conn.player.level !== level) return;
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(raw);
  });
}

function poolroomsSnapshot(room: Room) {
  let stage = 0;
  for (let sector = 0; sector < POOL_ROOM_COUNT; sector++) {
    let solved = true;
    for (let valve = 0; valve < POOL_VALVES_PER_ROOM; valve++) {
      if (!room.poolValvesTurned.has(sector * POOL_VALVES_PER_ROOM + valve)) solved = false;
    }
    if (solved) stage++;
  }
  return {
    revision: room.poolValveRevision,
    turned: [...room.poolValvesTurned].sort((a, b) => a - b),
    stage,
    solved: stage === POOL_ROOM_COUNT,
    levers: [...room.poolLevers].sort((a, b) => a - b),
  };
}

function resetPoolroomsState(room: Room) {
  room.poolValvesTurned.clear();
  room.poolValveRevision++;
  room.poolLevers.clear();
}

/** Applies one serialized valve attempt and returns the resulting full state. */
function applyPoolValveTurn(room: Room, index: number) {
  if (room.poolValvesTurned.has(index)) return poolroomsSnapshot(room);

  const order = poolValveOrderForSeed(room.seed);
  const sector = Math.floor(index / POOL_VALVES_PER_ROOM);
  const base = sector * POOL_VALVES_PER_ROOM;
  let done = 0;
  for (let valve = 0; valve < POOL_VALVES_PER_ROOM; valve++) {
    if (room.poolValvesTurned.has(base + valve)) done++;
  }

  if (index !== base + order[sector][done]) {
    for (let valve = 0; valve < POOL_VALVES_PER_ROOM; valve++) room.poolValvesTurned.delete(base + valve);
  } else {
    room.poolValvesTurned.add(index);
  }
  room.poolValveRevision++;
  return poolroomsSnapshot(room);
}

// Derived from the shared enum (not hand-maintained) so a type the client can
// actually send is never silently rejected here — this used to omit
// FINGER_KING, which meant Level G's authority's "entities" frame (always
// containing the King) was silently dropped for every other player in the
// room (sanitizeEntities nulls the whole frame on one unrecognized `t`).
const ENTITY_TYPES = new Set<string>(ALL_ENTITY_TYPES);
const MAX_ENTITIES = 40;
const MAX_SMILERS = 8;
const MAX_SPEECH_LENGTH = 64;
/** Level-wide events the authority may broadcast ("levelg_alarm": Level G's final alarm; "thunder": an Abandoned Office lightning strike, duration = how close, 0..1). */
const GLOBAL_EVENTS = new Set(["flicker_storm", "blackout", "levelg_alarm", "thunder"]);
/** Level FUN puzzle facts a client may announce (see funDirector.ts). */
const FUN_EVENT_KINDS = new Set(["p1_slot", "p2_solved", "p3_open", "p3_placed"]);
/** A Level FUN puzzle item: group (table setting / final party) and its index in that group's list. */
const FUN_ITEM = /^p[13]:[0-7]$/;
/** Map pickup id: "<gx>,<gz>#<ordinal within the cell>" (see ProceduralMap.assignConsumableIds). */
const CONSUMABLE_ID = /^\d{1,3},\d{1,3}#\d{1,2}$/;
const MAX_CONSUMED_PER_LEVEL = 4000;
/** Level 79 facts a client may announce (see spaceDirector.ts): power restored (0), a console set (0-8), a course executed (0 planet, 1 black hole, 2 the UNKNOWN course to Level 94), the planet course aborted (0). */
const SPACE_EVENT_MAX_INDEX: Record<string, number> = { power: 0, set: 8, exec: 2, abort: 0 };
/** Level 94 facts a client may announce (see townDirector.ts): a clock part found (0-2), the clock started (0), a building put back on the model (0-4), the model solved (0), the King's offer turned down (0), the circus ball on its ring (0). */
const TOWN_EVENT_MAX_INDEX: Record<string, number> = { part: 2, clock: 0, model: 4, solved: 0, kingWake: 0, ball: 0 };
/** Levels with a ball the authority simulates (the lobby's football, Level 94's circus ball), and how far out (metres) its position may be. */
const BALL_LEVEL_EXTENT: Record<number, number> = { [LOBBY_LEVEL]: 200, [OLD_TOWN_LEVEL]: 300 };

function gridInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 256 ? value : null;
}

function netId(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 1e9 ? value : null;
}

/** Rebuilds an "entities" frame from known fields only; null if malformed. */
function sanitizeEntities(data: Record<string, unknown>) {
  if (!Array.isArray(data.list) || data.list.length > MAX_ENTITIES) return null;
  const smilersIn = Array.isArray(data.smilers) ? data.smilers.slice(0, MAX_SMILERS) : [];

  const list = [];
  for (const raw of data.list) {
    if (!raw || typeof raw !== "object") return null;
    const e = raw as Record<string, unknown>;
    const id = netId(e.id);
    const gx = gridInt(e.gx), gz = gridInt(e.gz), tx = gridInt(e.tx), tz = gridInt(e.tz);
    if (id === null || gx === null || gz === null || tx === null || tz === null) return null;
    if (typeof e.t !== "string" || !ENTITY_TYPES.has(e.t)) return null;
    list.push({
      id, t: e.t, gx, gz, tx, tz,
      p: Math.min(1, Math.max(0, finiteNumber(e.p, 0))),
      v: Math.min(10, Math.max(0, finiteNumber(e.v, 0))),
      m: e.m === true,
      a: e.a === true,
      c: e.c === true,
      s: sanitizeText(e.s, MAX_SPEECH_LENGTH),
      // Scripted pose (e.g. the Finger King's stare): a small enum, 0 = none.
      k: typeof e.k === "number" && Number.isInteger(e.k) && e.k >= 0 && e.k < 8 ? e.k : 0,
      // Where a watcher (O Vigia) faces while standing: its sight cone, in radians. Optional.
      ...(typeof e.h === "number" && Number.isFinite(e.h) ? { h: Math.max(-Math.PI, Math.min(Math.PI, e.h)) } : {}),
      // A swimmer's height (Levels 7 & 8's ocean). Optional, clamped to the level's water column.
      ...(typeof e.y === "number" && Number.isFinite(e.y) ? { y: Math.max(-60, Math.min(20, e.y)) } : {}),
    });
  }

  const smilers = [];
  for (const raw of smilersIn) {
    if (!raw || typeof raw !== "object") return null;
    const s = raw as Record<string, unknown>;
    const id = netId(s.id), gx = gridInt(s.gx), gz = gridInt(s.gz);
    if (id === null || gx === null || gz === null) return null;
    smilers.push({ id, gx, gz });
  }

  return { list, smilers };
}

function resetRoom(room: Room, action: DeathAction) {
  const scratch = action === "level_0";
  const toLobby = action === "lobby";
  if (scratch) { room.level = 0; room.detourReturn = null; }
  if (toLobby) { room.level = LOBBY_LEVEL; room.run = null; room.detourReturn = null; room.habits = emptyHabits(); }
  resetPoolroomsState(room);
  resetSharedLevelState(room);
  reviveAll(room);
  room.players.forEach((p) => { p.level = room.level; });
  if (room.level === DEEP_LEVEL) enterDeep(room);
  refreshAuthority(room);
  broadcastToRoom(room, {
    type: "respawn",
    deepSides: deepSidesPayload(room),
    level: room.level,
    seed: room.seed,
    scratch,
    toLobby,
    poolroomsState: room.level === POOLROOMS_LEVEL ? poolroomsSnapshot(room) : null,
  });
}

/**
 * The players actually on the expedition: once it has started, explorers who
 * went back to the lobby on their own (return_to_lobby_request) are waiting
 * there, not playing, so they neither keep a wiped group "alive" nor hold up
 * the exit.
 */
function expeditionPlayers(room: Room): PlayerState[] {
  const all = Array.from(room.players.values());
  return room.level === LOBBY_LEVEL ? all : all.filter((p) => p.level !== LOBBY_LEVEL);
}

/** Tells the room every player is dead and applies its configured reset once. */
function checkAllDead(room: Room) {
  const players = expeditionPlayers(room);
  if (players.length === 0) return;
  for (const p of players) if (!p.dead) return;
  broadcastToRoom(room, { type: "all_dead" });
  resetRoom(room, room.config.deathAction);
}

/**
 * Moves the room on once every living explorer on its level is waiting at
 * the exit. Re-checked whenever someone stops counting towards that — they
 * reach the exit, leave the room, or go back to the lobby — so nobody is left
 * stuck at the door waiting for a player who is gone.
 */
function tryAdvanceRoom(room: Room) {
  if (room.level === LOBBY_LEVEL) return;
  const onLevel = Array.from(room.players.values()).filter((p) => p.level === room.level);
  if (!onLevel.some((p) => p.exitReady)) return;
  // Everyone still standing must have picked an exit: the first one there waits for the rest.
  if (onLevel.some((p) => !p.dead && !p.exitReady)) return;

  // Most votes wins; a tie is a draw among the tied exits. Only exits still
  // valid from here count (a vote can't outlive a config change).
  const options = exitOptions(room.level, routeOf(room));
  const tally = tallyExitVotes(onLevel.map((p) => (p.exitChoice !== null && options.includes(p.exitChoice) ? p.exitChoice : null)));
  const chosen = pickExit(tally, Math.random);
  if (chosen === null) return;
  broadcastToRoom(room, {
    type: "exit_vote_result",
    from: room.level,
    level: chosen,
    votes: tally.votes,
    tie: tally.leaders.length > 1 ? tally.leaders : null,
  });

  const from = room.level;
  room.detourReturn = detourAfter(from, chosen);
  room.level = chosen;
  if (chosen === HOTEL_LEVEL) {
    room.hotel = createHotelState(room.hotel.epoch + 1);
    room.hotelWorld = createHotelWorldState(room.hotel.startedAt);
    room.hotelEntities = null;
  }
  if (chosen === POOLROOMS_LEVEL) resetPoolroomsState(room);
  reviveAll(room);
  if (chosen === DEEP_LEVEL) {
    room.players.forEach((p) => { p.level = room.level; });
    enterDeep(room);
  }
  // Explorers who went back to the lobby on their own rejoin the group here.
  room.players.forEach((p) => {
    p.level = room.level;
    p.exitReady = false;
    p.exitChoice = null;
    room.dirty.add(p.id);
  });
  refreshAuthority(room);
  broadcastToRoom(room, {
    type: "level_transition",
    level: room.level,
    from,
    seed: room.seed,
    vote: true,
    exits: exitOptions(room.level, routeOf(room)),
    deepSides: deepSidesPayload(room),
    poolroomsState: room.level === POOLROOMS_LEVEL ? poolroomsSnapshot(room) : null,
  });
}

/** Level FUN: the explorer puts down whatever they carry; every client on the level shows it back where it came from. */
function releaseFunHeld(room: Room, p: PlayerState) {
  if (!p.held) return;
  const item = p.held;
  p.held = "";
  room.dirty.add(p.id);
  broadcastToLevel(room, FUN_LEVEL, { type: "fun_carry", level: FUN_LEVEL, item, holder: null });
}

/**
 * Per tick: nobody carries a FUN prop off the level or into death, and
 * shared level state is dropped once the last explorer has left that level
 * (whoever comes next starts it fresh, like their own map does).
 */
// ---------------------------------------------------------------------------
// The lobby's chess table
// ---------------------------------------------------------------------------
//
// Two seats; a game starts the moment both are taken. The server owns the game
// (src/shared/chess.ts is the same rules engine the clients use to show legal
// moves) and only ever broadcasts the result: spectators in the lobby see it
// too. Standing up or leaving the lobby mid-game forfeits it.

interface ChessTable {
  seats: Record<Color, string>;
  game: ChessGame | null;
  /** Bumped on every change, so clients can ignore a stale frame. */
  rev: number;
}

function chessSeatOf(room: Room, playerId: string): Color | null {
  return room.chess.seats.w === playerId ? "w" : room.chess.seats.b === playerId ? "b" : null;
}

function chessState(room: Room) {
  const t = room.chess;
  const g = t.game;
  const name = (c: Color) => room.players.get(t.seats[c])?.name ?? "";
  return {
    type: "chess_state",
    rev: t.rev,
    white: t.seats.w, black: t.seats.b,
    whiteName: name("w"), blackName: name("b"),
    fen: g ? toFen(g.pos) : INITIAL_FEN,
    moves: g ? g.moves : [],
    last: g ? g.last : null,
    status: !g ? "waiting" : g.over ? "over" : "playing",
    result: g?.result ?? null,
  };
}

function broadcastChess(room: Room) {
  room.chess.rev++;
  broadcastToLevel(room, LOBBY_LEVEL, chessState(room));
}

/** Both seats taken and no game running: a new one starts, white to move. */
function startChessIfReady(room: Room) {
  const t = room.chess;
  if (t.seats.w && t.seats.b && !t.game) t.game = new ChessGame();
}

function standFromChess(room: Room, playerId: string) {
  const t = room.chess;
  const color = chessSeatOf(room, playerId);
  if (!color) return;
  const wasOver = !!t.game?.over;
  // Getting up mid-game forfeits it; the opponent stays seated to read the result.
  if (t.game && !t.game.over) t.game.end(color, "abandon");
  t.seats[color] = "";
  // A game that had already ended is cleared when someone gets up, and so is an empty table.
  if (wasOver || (!t.seats.w && !t.seats.b)) t.game = null;
  broadcastChess(room);
}

/** Per tick: whoever sits at the table must still be in the room's lobby. */
function sweepChess(room: Room) {
  for (const c of ["w", "b"] as Color[]) {
    const id = room.chess.seats[c];
    if (!id) continue;
    const p = room.players.get(id);
    if (!p || p.level !== LOBBY_LEVEL || room.level !== LOBBY_LEVEL) standFromChess(room, id);
  }
}

// ---------------------------------------------------------------------------
// The lobby's power-chess table ("Xadrez Anômalo")
// ---------------------------------------------------------------------------
//
// Same seat rules as the classic table, with src/shared/powerChess.ts as the
// game. Hands are private, so `pchess_state` is built per recipient: each
// player only ever receives their own cards (spectators get none), and nobody
// gets the order of a deck.

interface PowerChessTable {
  seats: Record<Color, string>;
  game: PowerChessGame | null;
  rev: number;
  /** Games started at this table (lets clients tell a rematch from the last game). */
  games: number;
}

function powerSeatOf(room: Room, playerId: string): Color | null {
  return room.powerChess.seats.w === playerId ? "w" : room.powerChess.seats.b === playerId ? "b" : null;
}

function powerChessState(room: Room, viewerId: string): PowerChessNetState & { type: string } {
  const t = room.powerChess;
  const g = t.game;
  const name = (c: Color) => room.players.get(t.seats[c])?.name ?? "";
  const seat = powerSeatOf(room, viewerId);
  return {
    ...(g ? g.netState(seat) : EMPTY_POWER_CHESS),
    type: "pchess_state",
    rev: t.rev,
    game: t.games,
    white: t.seats.w, black: t.seats.b,
    whiteName: name("w"), blackName: name("b"),
    status: !g ? "waiting" : g.over ? "over" : "playing",
  };
}

function sendPowerChess(room: Room, conn: Connection) {
  send(conn.ws, powerChessState(room, conn.player.id));
}

function broadcastPowerChess(room: Room) {
  room.powerChess.rev++;
  room.connections.forEach((conn) => {
    if (conn.player.level === LOBBY_LEVEL && conn.ws.readyState === WebSocket.OPEN) sendPowerChess(room, conn);
  });
}

function startPowerChessIfReady(room: Room) {
  const t = room.powerChess;
  if (t.seats.w && t.seats.b && !t.game) {
    t.game = new PowerChessGame(Math.random);
    t.games++;
  }
}

function standFromPowerChess(room: Room, playerId: string) {
  const t = room.powerChess;
  const color = powerSeatOf(room, playerId);
  if (!color) return;
  const wasOver = !!t.game?.over;
  if (t.game && !t.game.over) t.game.end(color, "abandon");
  t.seats[color] = "";
  if (wasOver || (!t.seats.w && !t.seats.b)) t.game = null;
  broadcastPowerChess(room);
}

function sweepPowerChess(room: Room) {
  for (const c of ["w", "b"] as Color[]) {
    const id = room.powerChess.seats[c];
    if (!id) continue;
    const p = room.players.get(id);
    if (!p || p.level !== LOBBY_LEVEL || room.level !== LOBBY_LEVEL) standFromPowerChess(room, id);
  }
}

function sweepSharedLevelState(room: Room) {
  sweepChess(room);
  sweepPowerChess(room);
  const occupied = new Set<number>();
  room.players.forEach((p) => {
    occupied.add(p.level);
    if (p.held && (p.dead || p.level !== FUN_LEVEL)) releaseFunHeld(room, p);
  });
  if (!occupied.has(FUN_LEVEL)) room.funFacts.clear();
  if (!occupied.has(OLD_TOWN_LEVEL)) room.townFacts.clear();
  if (!occupied.has(LEVEL_1)) room.garageGateOpen = false;
  if (!occupied.has(ABANDONED_OFFICE_LEVEL)) room.megIds.clear();
  if (!occupied.has(DEEP_LEVEL) && (room.deep.key || room.deep.chimes || room.deep.ladder || room.deep.sumpOpen || room.deep.radio || room.deep.valves.size)) room.deep = freshDeep();
  room.consumed.forEach((_ids, level) => { if (!occupied.has(level)) room.consumed.delete(level); });
}

function resetSharedLevelState(room: Room) {
  room.deep = freshDeep();
  room.hotel = createHotelState(room.hotel.epoch + 1);
  room.hotelWorld = createHotelWorldState(room.hotel.startedAt);
  room.hotelEntities = null;
  room.funFacts.clear();
  room.townFacts.clear();
  room.consumed.clear();
  room.garageGateOpen = false;
  room.megIds.clear();
  room.players.forEach((p) => { if (p.held) { p.held = ""; room.dirty.add(p.id); } });
}

function reviveAll(room: Room) {
  room.connections.forEach((c) => {
    if (c.player.dead) c.superGuard = { lastActivity: Date.now(), lastTick: Date.now() };
  });
  // Marked dirty so the next snapshot tells every client they're alive again.
  room.players.forEach((p) => { p.dead = false; p.exitReady = false; p.exitChoice = null; room.dirty.add(p.id); });
}

function removeConnection(conn: Connection) {
  // The heartbeat terminates a dead socket and removes it right away; its
  // "close" event then arrives for a connection that is already gone.
  if (!connections.delete(conn.ws)) return;

  const room = rooms.get(conn.player.room);
  if (!room) return;

  releaseFunHeld(room, conn.player);
  room.connections.delete(conn);
  room.players.delete(conn.player.id);
  room.dirty.delete(conn.player.id);
  if (room.hostId === conn.player.id) {
    room.hostId = room.players.keys().next().value ?? "";
    if (room.hostId) broadcastToRoom(room, { type: "host", id: room.hostId });
  }

  broadcastToRoom(room, { type: "player_left", id: conn.player.id });
  refreshAuthority(room);
  // The last living player leaving would strand the dead ones (nobody is left
  // to trigger the reset), so the room's death policy applies right away.
  checkAllDead(room);
  tryAdvanceRoom(room); // ...or the last one the others were waiting for at the exit

  if (room.players.size === 0) {
    rooms.delete(conn.player.room);
    console.log(`Room "${conn.player.room}" is empty. Destroyed.`);
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  // Behind nginx/Caddy, so req.ip and req.protocol reflect the real client.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  wss.on("connection", (ws: WebSocket) => {
    if (connections.size >= MAX_CONNECTIONS) {
      send(ws, { type: "room_full", reason: "busy" });
      ws.close();
      return;
    }

    let conn: Connection | null = null;

    ws.on("message", (rawMessage: Buffer) => {
      if (rawMessage.length > MAX_MESSAGE_BYTES) {
        ws.close(1009, "payload too large");
        return;
      }

      let data: Record<string, unknown>;
      try {
        data = JSON.parse(rawMessage.toString());
      } catch {
        return; // malformed frame: ignore rather than kill the session
      }
      if (!data || typeof data !== "object") return;

      const type = data.type;

      // --- join -------------------------------------------------------------
      if (type === "join") {
        if (conn) return; // already joined; ignore duplicates

        // Creating makes a fresh room with a new invite code; joining needs an existing code.
        let roomKey: string;
        let room: Room | undefined;
        if (data.create === true) {
          if (rooms.size >= MAX_ROOMS) {
            send(ws, { type: "room_full", reason: "server" });
            ws.close();
            return;
          }
          roomKey = generateRoomCode();
          const requestedSeed = data.requestedSeed;
          const seed =
            typeof requestedSeed === "number" && requestedSeed > 0 && Number.isFinite(requestedSeed)
              ? Math.floor(requestedSeed)
              : Math.floor(Math.random() * 999999) + 1;
          room = {
            hotel: createHotelState(),
            hotelWorld: createHotelWorldState(Date.now()),
            hotelEntities: null,
            seed,
            level: LOBBY_LEVEL,
            config: { ...DEFAULT_ROOM_CONFIG },
            cheats: new Set(),
            hostId: "",
            players: new Map(),
            connections: new Set(),
            dirty: new Set(),
            authorityKey: "",
            poolValvesTurned: new Set(),
            poolValveRevision: 0,
            funFacts: new Set(),
            townFacts: new Map(),
            consumed: new Map(),
            garageGateOpen: false,
            megIds: new Set(),
            chess: { seats: { w: "", b: "" }, game: null, rev: 0 },
            powerChess: { seats: { w: "", b: "" }, game: null, rev: 0, games: 0 },
            poolLevers: new Set(),
            run: null,
            detourReturn: null,
            habits: emptyHabits(),
            habitsAt: 0,
            deep: freshDeep(),
            deepSides: new Map(),
          };
          rooms.set(roomKey, room);
          console.log(`Created new room "${roomKey}" with seed ${seed}`);
        } else {
          roomKey = sanitizeRoomCode(data.room);
          room = roomKey ? rooms.get(roomKey) : undefined;
          if (!room) {
            send(ws, { type: "room_not_found" });
            ws.close();
            return;
          }
        }

        if (room.players.size >= ROOM_CAPACITY) {
          send(ws, {
            type: "room_full",
            reason: "capacity",
            capacity: ROOM_CAPACITY,
          });
          ws.close();
          return;
        }

        const playerId = Math.random().toString(36).slice(2, 11);
        const player: PlayerState = {
          id: playerId,
          name: sanitizeText(data.name, MAX_NAME_LENGTH) || `Infiltrado #${room.players.size + 1}`,
          room: roomKey,
          x: finiteNumber(data.x, 0),
          y: finiteNumber(data.y, 0),
          z: finiteNumber(data.z, 0),
          yaw: 0,
          pitch: 0,
          flashlight: false,
          state: "idle",
          level: room.level,
          suitColor: sanitizeSuitColor(data.suitColor),
          dead: false,
          exitReady: false,
          exitChoice: null,
          talking: false,
          sanity: 1,
          face: sanitizeFace(data.face),
          outfit: sanitizeOutfit(data.outfit),
          lookAt: 0,
          monsterSkin: sanitizeMonsterSkin(data.monsterSkin),
          held: "",
        };

        conn = { ws, player, isAlive: true, chatTimestamps: [], giveTimestamps: [] };
        connections.set(ws, conn);
        room.connections.add(conn);
        room.players.set(playerId, player);
        if (!room.hostId) room.hostId = playerId;

        // 1. Confirm join to self: client id, shared map seed, current roster and
        // level — a room the rest of the group already advanced past Level 0 in
        // must not hand a fresh joiner a Level 0 map.
        send(ws, {
          type: "joined",
          id: playerId,
          seed: room.seed,
          level: room.level,
          code: roomKey,
          hostId: room.hostId,
          roomConfig: room.config,
          cheats: [...room.cheats],
          poolroomsState: room.level === POOLROOMS_LEVEL ? poolroomsSnapshot(room) : null,
          players: Array.from(room.players.values()).filter((p) => p.id !== playerId),
          authority: computeAuthority(room),
          run: runInfo(room),
          habits: room.habits,
          exits: room.level === LOBBY_LEVEL ? [] : exitOptions(room.level, routeOf(room)),
          deepSide: room.level === DEEP_LEVEL ? deepSideFor(room, playerId) : undefined,
        });

        // 2. Announce to the rest of the room.
        broadcastToRoom(room, { type: "player_joined", player }, conn);

        console.log(`Player "${player.name}" (${playerId}) joined room "${roomKey}"`);
        return;
      }

      if (!conn) return; // every other message requires a joined session
      const room = rooms.get(conn.player.room);
      if (!room) return;

      // --- movement ---------------------------------------------------------
      if (type === "hotel_sync") {
        if (conn.player.level !== HOTEL_LEVEL) return;
        send(ws, { type: "hotel_state", level: HOTEL_LEVEL, state: room.hotel, world: room.hotelWorld, now: Date.now() });
        if (room.hotelEntities) send(ws, { type: "entities", level: HOTEL_LEVEL, epoch: room.hotel.epoch, bootstrap: true, ...room.hotelEntities });
        return;
      }
      if (type === "hotel_action") {
        const now = Date.now();
        if (conn.player.level !== HOTEL_LEVEL || conn.player.dead || conn.player.exitReady || data.epoch !== room.hotel.epoch || now - (conn.hotelActionAt ?? 0) < 200) return;
        conn.hotelActionAt = now;
        const action = parseHotelAction(data.action);
        if (!action) return;
        const state = applyHotelAction(room.hotel, action, room.seed, conn.player, now);
        if (state) {
          room.hotel = state;
          broadcastToLevel(room, HOTEL_LEVEL, { type: "hotel_state", level: HOTEL_LEVEL, state, now });
        }
        send(ws, { type: "hotel_result", ok: !!state, kind: action.kind });
        return;
      }
      if (type === "hotel_world") {
        if (conn.player.level !== HOTEL_LEVEL || computeAuthority(room)[String(HOTEL_LEVEL)] !== conn.player.id || data.epoch !== room.hotel.epoch) return;
        const now = Date.now();
        if (now - room.hotelWorld.at < 150 || !data.world || typeof data.world !== "object") return;
        const w = data.world as Record<string, unknown>;
        const time = (v: unknown) => Math.max(now - 180000, Math.min(now + 180000, finiteNumber(v, now)));
        const dwell: HotelWorldState["dwell"] = {};
        if (w.dwell && typeof w.dwell === "object") for (const p of room.players.values()) {
          const d = (w.dwell as Record<string, any>)[p.id];
          if (p.level === HOTEL_LEVEL && d && ["hall", "beverly", "stairs", "boiler", "exit"].includes(d.zone)) dwell[p.id] = { zone: d.zone, since: time(d.since) };
        }
        room.hotelWorld = { at: now, nextAt: time(w.nextAt), until: time(w.until), lastSeen: time(w.lastSeen), mode: w.mode === 1 || w.mode === 2 ? w.mode : 0, target: typeof w.target === "string" && room.players.has(w.target) ? w.target : "", dwell, decor: Number.isInteger(w.decor) ? Math.abs(Number(w.decor)) % 2 : 0, event: Math.min(1e8, Math.max(0, Math.floor(finiteNumber(w.event, 0)))) };
        broadcastToLevel(room, HOTEL_LEVEL, { type: "hotel_world", epoch: room.hotel.epoch, world: room.hotelWorld, now }, conn);
        return;
      }
      if (type === "update") {
        const p = conn.player;
        if (p.dead || p.exitReady) return;
        // Frames already in flight when the server moved this player between
        // the expedition and the lobby (return_to_lobby_request, start_game,
        // a transition pulling them back in) still carry the level they left.
        // Applying one would drag the player back there server-side: the room
        // then never becomes a lobby again (start_game refused) and teammates
        // in the lobby stop seeing them. Drop them whole (stale position too).
        const frameLevel = finiteNumber(data.level, p.level);
        // Levels only ever change server-side (votes, resets, the lobby): a
        // frame from any other level is a leftover from before the move.
        if (frameLevel !== p.level) return;
        if (room.level === LOBBY_LEVEL
          ? frameLevel !== LOBBY_LEVEL // the whole room is in the lobby: any other level is a leftover (even a private one)
          : (p.level === LOBBY_LEVEL) !== (frameLevel === LOBBY_LEVEL)) return;
        p.x = finiteNumber(data.x, p.x);
        p.y = finiteNumber(data.y, p.y);
        p.z = finiteNumber(data.z, p.z);
        p.yaw = finiteNumber(data.yaw, p.yaw);
        p.pitch = finiteNumber(data.pitch, p.pitch);
        p.flashlight = typeof data.flashlight === "boolean" ? data.flashlight : p.flashlight;
        p.state = typeof data.state === "string" && ALLOWED_MOVE_STATES.has(data.state) ? data.state : p.state;
        p.talking = data.talking === true;
        p.sanity = Math.max(0, Math.min(1, finiteNumber(data.sanity, p.sanity)));
        if (data.monsterSkin !== undefined) p.monsterSkin = sanitizeMonsterSkin(data.monsterSkin);

        // Queued instead of relayed immediately: see the room tick below.
        room.dirty.add(p.id);
        return;
      }

      if (type === "activity") {
        // No client timestamp or position is trusted. Activity never cancels a hunt.
        if (!conn.player.dead && conn.superGuard && !conn.superGuard.frame) {
          conn.superGuard.lastActivity = Date.now();
        }
        return;
      }

      // --- lobby wardrobe -------------------------------------------------------
      // A new suit colour / face / accessories, only while standing in the
      // lobby. Validated field by field and relayed to the whole room (the
      // movement snapshots don't carry face or outfit).
      if (type === "look") {
        const p = conn.player;
        if (p.level !== LOBBY_LEVEL || p.monsterSkin) return;
        const now = Date.now();
        if (now - p.lookAt < LOOK_MIN_INTERVAL_MS) return;
        p.lookAt = now;
        p.suitColor = sanitizeSuitColor(data.suitColor);
        p.face = sanitizeFace(data.face);
        p.outfit = sanitizeOutfit(data.outfit);
        broadcastToRoom(room, { type: "player_look", id: p.id, suitColor: p.suitColor, face: p.face, outfit: p.outfit }, conn);
        return;
      }

      // --- replicated world (monsters, smilers, blackouts) --------------------
      // Only accepted from the level's authority, and only for the level the
      // server last saw it on; relayed to the other players on that level.
      if (type === "entities" || type === "world_event") {
        const level = conn.player.level;
        if (data.level !== level) return;
        if (computeAuthority(room)[String(level)] !== conn.player.id) return;

        if (type === "entities") {
          if (level === HOTEL_LEVEL && data.epoch !== room.hotel.epoch) return;
          const frame = sanitizeEntities(data);
          if (!frame) return;
          if (level === HOTEL_LEVEL) room.hotelEntities = frame;
          broadcastToLevel(room, level, { type, level, ...(level === HOTEL_LEVEL ? { epoch: room.hotel.epoch } : {}), ...frame }, conn);
        } else {
          if (typeof data.state !== "string" || !GLOBAL_EVENTS.has(data.state)) return;
          const duration = Math.min(15, Math.max(0, finiteNumber(data.duration, 0)));
          broadcastToLevel(room, level, { type, level, state: data.state, duration }, conn);
        }
        return;
      }

      // A player shoved a box/crate: replay it for everyone else on that level.
      // The id is the prop's "gx,gz" cell (maps are seeded, so ids match on every client).
      if (type === "box_push") {
        const level = conn.player.level;
        const x = data.x, z = data.z;
        if (data.level !== level || typeof data.id !== "string" || !/^\d{1,3},\d{1,3}$/.test(data.id)) return;
        if (typeof x !== "number" || typeof z !== "number" || !Number.isFinite(x) || !Number.isFinite(z)) return;
        broadcastToLevel(room, level, { type: "box_push", level, id: data.id, x, z }, conn);
        return;
      }

      // Poolrooms valve attempts are serialized here. The server owns the sequence
      // and broadcasts the complete state so late joiners and simultaneous inputs
      // cannot leave clients with different water/door states.
      if (type === "valve_turn") {
        const level = conn.player.level;
        const index = data.index;
        if (level !== POOLROOMS_LEVEL || data.level !== level || typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= POOL_VALVE_COUNT) return;
        const state = applyPoolValveTurn(room, index);
        broadcastToLevel(room, level, { type: "poolrooms_state", level, ...state });
        return;
      }

      // Poolrooms Part 2: three idempotent levers; the full state goes back out like a valve turn.
      if (type === "pool_lever") {
        const level = conn.player.level;
        const index = data.index;
        if (level !== POOLROOMS_LEVEL || data.level !== level || typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= POOL_LEVER_COUNT) return;
        if (!room.poolLevers.has(index)) {
          room.poolLevers.add(index);
          room.poolValveRevision++;
        }
        broadcastToLevel(room, level, { type: "poolrooms_state", level, ...poolroomsSnapshot(room) });
        return;
      }

      // Brick Offices: five idempotent wall switches open the barred gate.
      if (type === "brick_office_switch") {
        const level = conn.player.level;
        const index = data.index;
        if (level !== ELECTRICAL_ROOM_LEVEL || data.level !== level || typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 4) return;
        broadcastToLevel(room, level, { type: "brick_office_switch", level, index }, conn);
        return;
      }

      // Level FUN: puzzle progress is a handful of idempotent facts. Every
      // client derives the rest (stage, doors, lights) from them, so the relay
      // only checks the kind is known and the index is a small integer.
      if (type === "fun_event") {
        const level = conn.player.level;
        const kind = data.kind;
        const index = data.index;
        if (level !== FUN_LEVEL || data.level !== level || typeof kind !== "string" || !FUN_EVENT_KINDS.has(kind)) return;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 7) return;
        room.funFacts.add(`${kind}:${index}`);
        broadcastToLevel(room, level, { type: "fun_event", level, kind, index }, conn);
        // Placing on the table is what the carried item was for.
        if (kind === "p1_slot" || kind === "p3_placed") releaseFunHeld(room, conn.player);
        return;
      }

      // Level FUN: pick up a puzzle item. Granted only if nobody else has it;
      // the answer goes to the whole level (sender included), and the picker
      // only takes it into their hands once it arrives. Picking up something
      // new puts down what they had.
      if (type === "fun_take") {
        const p = conn.player;
        const item = data.item;
        if (p.level !== FUN_LEVEL || data.level !== p.level || p.dead || typeof item !== "string" || !FUN_ITEM.test(item)) return;
        let holder: PlayerState | undefined;
        room.players.forEach((other) => { if (other.held === item && other.level === FUN_LEVEL) holder = other; });
        if (holder) {
          send(ws, { type: "fun_carry", level: FUN_LEVEL, item, holder: holder.id });
          return;
        }
        releaseFunHeld(room, p);
        p.held = item;
        room.dirty.add(p.id);
        broadcastToLevel(room, FUN_LEVEL, { type: "fun_carry", level: FUN_LEVEL, item, holder: p.id });
        return;
      }

      if (type === "fun_drop") {
        if (conn.player.level === FUN_LEVEL && data.level === FUN_LEVEL) releaseFunHeld(room, conn.player);
        return;
      }

      // Level FUN: an explorer just arrived (or rebuilt the level) and needs
      // everything the others already did — puzzle facts and who holds what.
      if (type === "fun_sync") {
        const held: [string, string][] = [];
        room.players.forEach((other) => { if (other.held && other.level === FUN_LEVEL) held.push([other.id, other.held]); });
        const facts = [...room.funFacts].map((f) => { const [kind, index] = f.split(":"); return [kind, Number(index)]; });
        send(ws, { type: "fun_state", level: FUN_LEVEL, facts, held });
        return;
      }

      // A map pickup (almond water, a note, a Level G document...) was taken:
      // it disappears for everyone else on the level. First come wins; the
      // server only dedupes and remembers it for late arrivals. `doc` is a
      // Level G document's index, so teammates learn its code digit too.
      if (type === "consumable_take") {
        const level = conn.player.level;
        const id = data.id;
        if (data.level !== level || conn.player.dead || typeof id !== "string" || !CONSUMABLE_ID.test(id)) return;
        const doc = typeof data.doc === "number" && Number.isInteger(data.doc) && data.doc >= 0 && data.doc <= 2 ? data.doc : -1;
        let taken = room.consumed.get(level);
        if (!taken) { taken = new Map(); room.consumed.set(level, taken); }
        if (taken.has(id) || taken.size >= MAX_CONSUMED_PER_LEVEL) return;
        taken.set(id, doc);
        broadcastToLevel(room, level, { type: "consumable_taken", level, id, doc }, conn);
        return;
      }

      // Level 1: floor 2's shutter opened (the code is checked client-side
      // against the seed; the fact carries no data). Remembered for late arrivals.
      if (type === "garage_gate") {
        if (conn.player.level !== LEVEL_1 || data.level !== LEVEL_1 || room.garageGateOpen) return;
        room.garageGateOpen = true;
        broadcastToLevel(room, LEVEL_1, { type: "garage_gate", level: LEVEL_1 }, conn);
        return;
      }

      if (type === "garage_sync") {
        if (conn.player.level === LEVEL_1 && room.garageGateOpen) send(ws, { type: "garage_gate", level: LEVEL_1 });
        return;
      }

      // Abandoned Office: someone talked to a programmer, so their ID goes into
      // everyone's door password. Only the slot travels — each client reads the
      // ID itself from the seeded map. Remembered for late arrivals.
      if (type === "meg_id") {
        const index = data.index;
        if (conn.player.level !== ABANDONED_OFFICE_LEVEL || data.level !== ABANDONED_OFFICE_LEVEL) return;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 2 || room.megIds.has(index)) return;
        room.megIds.add(index);
        broadcastToLevel(room, ABANDONED_OFFICE_LEVEL, { type: "meg_id", level: ABANDONED_OFFICE_LEVEL, index }, conn);
        return;
      }

      if (type === "meg_sync") {
        if (conn.player.level !== ABANDONED_OFFICE_LEVEL) return;
        room.megIds.forEach((index) => send(ws, { type: "meg_id", level: ABANDONED_OFFICE_LEVEL, index, quiet: true }));
        return;
      }

      // --- the lobby's chess table ---------------------------------------------
      // Everything below only applies while the room is in the lobby and the
      // sender is standing in it; the board itself is never trusted from a client.
      if (type === "chess_sync") {
        send(ws, chessState(room));
        return;
      }
      if (type === "chess_sit" || type === "chess_stand" || type === "chess_move" || type === "chess_resign" || type === "chess_new") {
        if (room.level !== LOBBY_LEVEL || conn.player.level !== LOBBY_LEVEL) return;
        const t = room.chess;
        const me = conn.player.id;
        const mine = chessSeatOf(room, me);
        if (type === "chess_sit") {
          const color = data.color === "w" ? "w" : data.color === "b" ? "b" : null;
          if (!color || t.seats[color]) return;
          if (mine) standFromChess(room, me); // moving to the other side of the board
          // The last game's result (an opponent who left, say) has been seen: a new pair starts fresh.
          if (t.game?.over) t.game = null;
          t.seats[color] = me;
          startChessIfReady(room);
          broadcastChess(room);
        } else if (type === "chess_stand") {
          standFromChess(room, me);
        } else if (type === "chess_move") {
          const g = t.game;
          const from = data.from, to = data.to;
          if (!g || g.over || !mine || g.pos.turn !== mine) return;
          if (typeof from !== "number" || typeof to !== "number" || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 63 || to < 0 || to > 63) return;
          const promo = typeof data.promo === "string" && "qrbn".includes(data.promo) && data.promo.length === 1 ? (data.promo as Promotion) : undefined;
          if (!g.play(from, to, promo)) return;
          broadcastChess(room);
        } else if (type === "chess_resign") {
          const g = t.game;
          if (!g || g.over || !mine) return;
          g.end(mine, "resign");
          broadcastChess(room);
        } else if (type === "chess_new") {
          // A rematch between the two still seated, colours swapped.
          if (!mine || !t.game?.over || !t.seats.w || !t.seats.b) return;
          [t.seats.w, t.seats.b] = [t.seats.b, t.seats.w];
          t.game = new ChessGame();
          broadcastChess(room);
        }
        return;
      }

      // --- the lobby's power-chess table (same rules for who may act) ---------
      if (type === "pchess_sync") {
        sendPowerChess(room, conn);
        return;
      }
      if (type === "pchess_sit" || type === "pchess_stand" || type === "pchess_move" || type === "pchess_card" || type === "pchess_resign" || type === "pchess_new") {
        if (room.level !== LOBBY_LEVEL || conn.player.level !== LOBBY_LEVEL) return;
        const t = room.powerChess;
        const me = conn.player.id;
        const mine = powerSeatOf(room, me);
        const reject = (error: "stale" | "illegal") => send(conn.ws, { ...powerChessState(room, me), error });
        if ((type === "pchess_move" || type === "pchess_card") && (data.rev !== t.rev || data.game !== t.games)) {
          reject("stale");
          return;
        }
        const square = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 63 ? v : null);
        if (type === "pchess_sit") {
          const color = data.color === "w" ? "w" : data.color === "b" ? "b" : null;
          if (!color || t.seats[color]) return;
          if (mine) standFromPowerChess(room, me);
          if (t.game?.over) t.game = null;
          t.seats[color] = me;
          startPowerChessIfReady(room);
          broadcastPowerChess(room);
        } else if (type === "pchess_stand") {
          standFromPowerChess(room, me);
        } else if (type === "pchess_move") {
          const g = t.game;
          const from = square(data.from), to = square(data.to);
          if (!g || g.over || !mine || from === null || to === null) { reject("illegal"); return; }
          const promo = typeof data.promo === "string" && data.promo.length === 1 && "qrbn".includes(data.promo) ? (data.promo as Promotion) : undefined;
          if (data.promo !== undefined && !promo) { reject("illegal"); return; }
          if (!g.play(mine, from, to, promo)) { reject("illegal"); return; }
          broadcastPowerChess(room);
        } else if (type === "pchess_card") {
          const g = t.game;
          if (!g || g.over || !mine) { reject("illegal"); return; }
          const index = data.index;
          if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= 5) { reject("illegal"); return; }
          if (!Array.isArray(data.targets) || data.targets.length > 2) { reject("illegal"); return; }
          const targets: number[] = [];
          for (const v of data.targets) { const sq = square(v); if (sq === null) { reject("illegal"); return; } targets.push(sq); }
          const choice = data.choice === "n" || data.choice === "b" ? data.choice : undefined;
          if (data.choice !== undefined && !choice) { reject("illegal"); return; }
          if (!g.playCard(mine, index, { targets, choice })) { reject("illegal"); return; }
          broadcastPowerChess(room);
        } else if (type === "pchess_resign") {
          const g = t.game;
          if (!g || g.over || !mine) return;
          g.end(mine, "resign");
          broadcastPowerChess(room);
        } else if (type === "pchess_new") {
          if (!mine || !t.game?.over || !t.seats.w || !t.seats.b) return;
          [t.seats.w, t.seats.b] = [t.seats.b, t.seats.w];
          t.game = null;
          startPowerChessIfReady(room);
          broadcastPowerChess(room);
        }
        return;
      }

      if (type === "consumables_sync") {
        const level = data.level;
        if (typeof level !== "number" || !Number.isInteger(level)) return;
        const taken = [...(room.consumed.get(level) ?? new Map<string, number>())];
        send(ws, { type: "consumables_state", level, taken });
        return;
      }

      // Level 79: same shape as fun_event — idempotent facts every client
      // replays into the same timeline, so only the kind and range are checked.
      if (type === "space_event") {
        const level = conn.player.level;
        const kind = data.kind;
        const index = data.index;
        if (level !== SPACE_LEVEL || data.level !== level || typeof kind !== "string" || !Object.hasOwn(SPACE_EVENT_MAX_INDEX, kind)) return;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > SPACE_EVENT_MAX_INDEX[kind]) return;
        broadcastToLevel(room, level, { type: "space_event", level, kind, index }, conn);
        return;
      }

      // Level 94: same idea, but the facts are kept for whoever arrives later.
      if (type === "town_event") {
        const level = conn.player.level;
        const kind = data.kind;
        const index = data.index;
        if (level !== OLD_TOWN_LEVEL || data.level !== level || conn.player.dead || typeof kind !== "string" || !Object.hasOwn(TOWN_EVENT_MAX_INDEX, kind)) return;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > TOWN_EVENT_MAX_INDEX[kind]) return;
        const key = kind === "part" || kind === "model" ? `${kind}:${index}` : kind;
        room.townFacts.set(key, [kind, index]);
        broadcastToLevel(room, level, { type: "town_event", level, kind, index }, conn);
        return;
      }

      if (type === "town_sync") {
        if (data.level !== OLD_TOWN_LEVEL) return;
        send(ws, { type: "town_state", level: OLD_TOWN_LEVEL, facts: [...room.townFacts.values()] });
        return;
      }

      // Level G: a non-authority player typed a code into the terminal. The
      // authority decides (alarm for everyone, or sets the monster on them).
      if (type === "levelg_code") {
        const level = conn.player.level;
        const authorityId = computeAuthority(room)[String(level)];
        if (!authorityId || authorityId === conn.player.id) return;
        room.connections.forEach((c) => {
          if (c.player.id === authorityId) send(c.ws, { type: "levelg_code", level, ok: data.ok === true });
        });
        return;
      }

      // A non-authority player got caught: ask the authority to push every
      // monster on that level away from where the player respawned.
      if (type === "entities_relocate") {
        const level = conn.player.level;
        const authorityId = computeAuthority(room)[String(level)];
        const gx = gridInt(data.gx), gz = gridInt(data.gz);
        if (!authorityId || authorityId === conn.player.id || gx === null || gz === null) return;
        room.connections.forEach((c) => {
          if (c.player.id === authorityId) send(c.ws, { type: "entities_relocate", level, gx, gz });
        });
        return;
      }

      // --- level transition ---------------------------------------------------
      // Reaching an exit is a readiness signal, not an immediate room-wide
      // transition. The room advances only when every living explorer on the
      // current main route is ready.
      if (type === "level_transition_request") {
        const p = conn.player;
        if (p.dead || p.exitReady || room.level === LOBBY_LEVEL || p.level !== room.level) return;
        // Clients repeat the request while they stand in the exit. One still in
        // flight when the room moves on must not count as a vote on the next level.
        if (data.from !== undefined && data.from !== room.level) return;
        const options = exitOptions(room.level, routeOf(room));
        // "main" (or a bare request) is the level's ordinary exit, wherever the route says it leads;
        // a number must be one of this level's exits (a secret door, when the room allows them).
        const main = mainExitOf(room.level, routeOf(room));
        const requested = data.exit === "main" || data.level === undefined ? main
          : typeof data.level === "number" && Number.isInteger(data.level) ? data.level : null;
        if (requested === null || !options.includes(requested)) return;
        // Levels 7 & 8: the only way out is the door the instruments open, at the 9th Road's end.
        if (requested === main && room.level === DEEP_LEVEL && (!room.deep.doorOpen || !nearDeepCell(p, CAVE_EXIT.gx, CAVE_EXIT.gz, 7))) return;
        if (requested === main && room.level === HOTEL_LEVEL) {
          const end = hotelCenter(HOTEL_EXIT.gx, HOTEL_EXIT.gz);
          if (!room.hotel.exitOpen || Math.hypot(p.x - end.x, p.z - end.z) > 6) return;
        }

        p.exitReady = true;
        p.exitChoice = requested;
        room.dirty.add(p.id);
        const onLevel = Array.from(room.players.values()).filter((q) => q.level === room.level);
        const tally = tallyExitVotes(onLevel.map((q) => q.exitChoice));
        broadcastToRoom(room, {
          type: "exit_progress",
          id: p.id,
          level: room.level,
          choice: requested,
          ready: onLevel.filter((q) => q.exitReady).length,
          required: onLevel.filter((q) => !q.dead || q.exitReady).length,
          votes: tally.votes,
        });
        tryAdvanceRoom(room);
        return;
      }

      // "Abort infiltration": this explorer alone goes back to the room's lobby
      // (still in the room). The rest carry on; the next level transition or
      // group reset pulls them back in (see tryAdvanceRoom/resetRoom). If
      // nobody is left out there, the expedition is over and the room is a
      // lobby again.
      if (type === "return_to_lobby_request") {
        const p = conn.player;
        if (room.level === LOBBY_LEVEL || p.level === LOBBY_LEVEL) return;
        // Leaving through an ending (Level 79's, or Level 94's), not aborting, stops the run clock.
        if (data.completed === true && ENDING_LEVELS.includes(p.level) && !p.dead) finishRun(room);
        p.level = LOBBY_LEVEL;
        p.dead = false;
        p.exitReady = false; p.exitChoice = null;
        room.dirty.add(p.id);
        send(conn.ws, { type: "return_to_lobby", level: LOBBY_LEVEL, seed: room.seed, solo: true });
        room.connections.forEach((c) => { if (c !== conn) send(c.ws, { type: "player_to_lobby", id: p.id }); });
        if (!Array.from(room.players.values()).some((q) => q.level !== LOBBY_LEVEL)) {
          room.level = LOBBY_LEVEL;
          room.run = null;
          room.detourReturn = null;
          room.habits = emptyHabits();
          reviveAll(room);
        } else {
          checkAllDead(room);
          tryAdvanceRoom(room);
        }
        refreshAuthority(room);
        return;
      }

      // --- lobby ------------------------------------------------------------------
      // The host starts the expedition: everyone leaves the lobby for Level 0.
      if (type === "start_game") {
        if (room.level !== LOBBY_LEVEL || room.hostId !== conn.player.id) return;
        const requestedLevel = data.level === undefined ? 0 : data.level;
        if (typeof requestedLevel !== "number" || !Number.isInteger(requestedLevel) || requestedLevel < 0 || (requestedLevel > OLD_TOWN_LEVEL && requestedLevel !== FUN_LEVEL && requestedLevel !== SPACE_LEVEL && requestedLevel !== HOTEL_LEVEL && requestedLevel !== DEEP_LEVEL) || requestedLevel === LOBBY_LEVEL) return;
        room.level = requestedLevel;
        // Only a full expedition (the lobby -> Level 0 -> ... -> Level 79) is timed.
        room.run = requestedLevel === 0 ? { startedAt: Date.now(), cheats: room.cheats.size > 0 } : null;
        room.detourReturn = null;
        room.habits = emptyHabits();
        resetSharedLevelState(room);
        resetPoolroomsState(room);
        reviveAll(room);
        room.players.forEach((p) => { p.level = requestedLevel; });
        if (requestedLevel === DEEP_LEVEL) enterDeep(room);
        refreshAuthority(room);
        broadcastToRoom(room, {
          type: "level_transition",
          level: requestedLevel,
          seed: room.seed,
          start: true,
          poolroomsState: requestedLevel === POOLROOMS_LEVEL ? poolroomsSnapshot(room) : null,
          run: runInfo(room),
          exits: exitOptions(requestedLevel, routeOf(room)),
          deepSides: deepSidesPayload(room),
        });
        return;
      }

      // Room settings are authoritative and can only be changed by the host
      // before the expedition starts.
      if (type === "room_config_update") {
        if (room.level !== LOBBY_LEVEL || room.hostId !== conn.player.id) return;
        const requestedConfig = data.config === undefined ? data : data.config;
        room.config = sanitizeRoomConfig(requestedConfig, room.config);
        broadcastToRoom(room, { type: "room_config", config: room.config });
        return;
      }

      // A code typed at the lobby's cheat terminal: unlocks the effect for the
      // whole room. Anyone in the lobby may unlock; there is no turning one off.
      if (type === "cheat_unlock") {
        if (room.level !== LOBBY_LEVEL || conn.player.level !== LOBBY_LEVEL) return;
        // SUDO unlocks every room cheat at once.
        const cheat = data.cheat === SUDO_CHEAT ? SUDO_CHEAT : data.cheat as RoomCheat;
        const unlocks = cheat === SUDO_CHEAT ? [...ROOM_CHEATS] : ROOM_CHEATS.includes(cheat) ? [cheat] : [];
        const fresh = unlocks.filter((c) => !room.cheats.has(c));
        if (fresh.length === 0) return;
        fresh.forEach((c) => room.cheats.add(c));
        broadcastToRoom(room, { type: "room_cheats", cheats: [...room.cheats], cheat, by: conn.player.name });
        return;
      }

      // The lobby's soccer ball (and Level 94's circus ball): the level's
      // authority simulates and streams it; everyone else forwards their kicks
      // to the authority.
      if (type === "ball") {
        const level = conn.player.level;
        const extent = BALL_LEVEL_EXTENT[level];
        if (extent === undefined || data.level !== level) return;
        if (computeAuthority(room)[String(level)] !== conn.player.id) return;
        const n = (v: unknown, max: number) => Math.max(-max, Math.min(max, finiteNumber(v, 0)));
        broadcastToLevel(room, level, {
          type, level,
          x: n(data.x, extent), z: n(data.z, extent), vx: n(data.vx, 40), vz: n(data.vz, 40),
          g: Math.max(0, Math.min(9999, Math.floor(finiteNumber(data.g, 0)))),
        }, conn);
        return;
      }
      if (type === "ball_kick") {
        const level = conn.player.level;
        const authorityId = computeAuthority(room)[String(level)];
        if (BALL_LEVEL_EXTENT[level] === undefined || data.level !== level || !authorityId || authorityId === conn.player.id) return;
        const vx = Math.max(-20, Math.min(20, finiteNumber(data.vx, 0)));
        const vz = Math.max(-20, Math.min(20, finiteNumber(data.vz, 0)));
        room.connections.forEach((c) => {
          if (c.player.id === authorityId) send(c.ws, { type: "ball_kick", level, vx, vz });
        });
        return;
      }

      // --- proximity voice chat (WebRTC signaling relay) -------------------------
      // The server never looks inside `data`: it's an opaque SDP offer/answer or
      // ICE candidate, blindly forwarded to one specific teammate in the same
      // room. The actual audio is peer-to-peer once the handshake completes.
      if (type === "voip_signal") {
        const toId = typeof data.to === "string" ? data.to : "";
        if (!toId || !room.players.has(toId)) return;
        for (const c of room.connections) {
          if (c.player.id === toId) {
            send(c.ws, { type: "voip_signal", from: conn.player.id, data: data.data });
            break;
          }
        }
        return;
      }

      // --- death / spectating ---------------------------------------------------
      // --- Levels 7 & 8 ---------------------------------------------------------
      if (type === "deep_sync") {
        if (conn.player.level !== DEEP_LEVEL || data.level !== DEEP_LEVEL) return;
        send(ws, deepSnapshot(room));
        return;
      }

      // One step of the shared puzzle. Idempotent, and only from someone alive,
      // on the level and standing at the fixture (positions are the shared plan).
      if (type === "deep_action") {
        const p = conn.player;
        if (p.level !== DEEP_LEVEL || data.level !== DEEP_LEVEL || p.dead || p.exitReady) return;
        const action = data.action;
        const index = typeof data.index === "number" && Number.isInteger(data.index) ? data.index : -1;
        const d = room.deep;
        const now = Date.now();
        if (action === "ladder") {
          if (!nearDeepCell(p, LADDER_SPOT.gx, LADDER_SPOT.gz, 4.5) || p.y < ROOM_FLOOR) return;
          d.ladder = true;
        } else if (action === "key") {
          // Only in the house that holds it (by the room's seed), down on the shelf.
          const house = HOUSES[deepKeyHouse(room.seed)];
          if (d.key || !nearDeepCell(p, house.gx, house.gz, 4, SHELF.floor + 1.2, 4)) return;
          d.key = true;
        } else if (action === "valve") {
          const v = VALVES[index];
          if (!v || !nearDeepCell(p, v[0], v[1], 5.5, VALVE_Y, 4.5)) return;
          d.valves.add(index);
        } else if (action === "sump") {
          // The gate's lock, from the sea side, with the key.
          if (!d.key || !nearDeepCell(p, SUMP_LOCK.gx, SUMP_LOCK.gz, 5, SUMP_LOCK.y + 1, 4.5)) return;
          d.sumpOpen = true;
        } else if (action === "instrument") {
          const ins = INSTRUMENTS[index];
          if (!ins || !nearDeepCell(p, ins.gx, ins.gz, 4.5) || now - d.instrumentAt < 1500) return;
          d.instrumentAt = now;
          d.lureUntil = now + DEEP_LURE_MS;
          // The order from the camp's note: a wrong rock starts it over (or counts as the first, if it is).
          if (!d.doorOpen) {
            const order = deepChimeOrder(room.seed);
            d.chimes = index === order[d.chimes] ? d.chimes + 1 : index === order[0] ? 1 : 0;
            if (d.chimes >= order.length) d.doorOpen = true;
          }
          broadcastToLevel(room, DEEP_LEVEL, { type: "deep_event", level: DEEP_LEVEL, kind: "instrument", index });
        } else if (action === "radio") {
          if (!nearDeepCell(p, RADIO_SPOT.gx, RADIO_SPOT.gz, 4)) return;
          d.radio = true;
        } else {
          return;
        }
        broadcastToLevel(room, DEEP_LEVEL, deepSnapshot(room));
        return;
      }

      // The world authority's learned profile of how the group plays. Only the
      // current authority of the room's level may update it; relayed to all.
      if (type === "habits") {
        const now = Date.now();
        if (now - room.habitsAt < 2000) return;
        if (computeAuthority(room)[String(room.level)] !== conn.player.id) return;
        room.habitsAt = now;
        room.habits = sanitizeHabits(data.habits, room.habits);
        broadcastToRoom(room, { type: "habits", habits: room.habits }, conn);
        return;
      }

      // A client finished loading a level: hand it a few traces of earlier expeditions there.
      if (type === "traces_request") {
        const level = conn.player.level;
        if (level === LOBBY_LEVEL || data.level !== level) return;
        const names = new Set(Array.from(room.players.values()).map((q) => q.name));
        send(conn.ws, { type: "traces", level, traces: traces.pick(level, names, room.seed + level * 7919) });
        return;
      }

      if (type === "died") {
        if (conn.player.dead) return;
        // Died on a level the room has just left: everyone was revived since.
        if (data.level !== undefined && data.level !== conn.player.level) return;
        conn.player.dead = true;
        room.dirty.add(conn.player.id);
        const cause = sanitizeTraceCause(data.cause);
        broadcastToRoom(room, { type: "player_died", id: conn.player.id, cause });
        // Left behind for later expeditions (the lobby isn't a place anyone dies for real).
        if (conn.player.level !== LOBBY_LEVEL) {
          traces.add({ level: conn.player.level, x: conn.player.x, z: conn.player.z, name: conn.player.name, cause, at: Date.now() });
        }
        refreshAuthority(room);
        checkAllDead(room);
        tryAdvanceRoom(room);
        return;
      }

      // Compatibility fallback for clients that still send a reset request.
      // The host's locked room policy remains authoritative.
      if (type === "room_reset") {
        const players = expeditionPlayers(room);
        if (players.length === 0) return;
        for (const p of players) if (!p.dead) return;
        resetRoom(room, room.config.deathAction);
        return;
      }

      // --- ping ---------------------------------------------------------------
      // Round-trip latency probe for the HUD: echo the client's own timestamp
      // straight back (no room broadcast, no queuing) so the measurement isn't
      // skewed by the movement-snapshot tick interval.
      if (type === "ping") {
        const t = data.t;
        if (typeof t === "number" && Number.isFinite(t)) {
          send(ws, { type: "pong", t });
        }
        return;
      }

      // --- chat -------------------------------------------------------------
      if (type === "chat") {
        const text = sanitizeText(data.message, MAX_CHAT_LENGTH);
        if (!text) return;

        const now = Date.now();
        conn.chatTimestamps = conn.chatTimestamps.filter((t) => now - t < CHAT_WINDOW_MS);
        if (conn.chatTimestamps.length >= CHAT_BURST) return; // rate limited
        conn.chatTimestamps.push(now);

        broadcastToRoom(room, { type: "chat_message", sender: conn.player.name, senderId: conn.player.id, text });
        return;
      }

      // --- quick chat ---------------------------------------------------------
      // Canned callouts travel as an id so every client shows them in its own
      // language; they share the typed chat's rate limit.
      if (type === "chat_quick") {
        if (!isQuickChatId(data.id)) return;

        const now = Date.now();
        conn.chatTimestamps = conn.chatTimestamps.filter((t) => now - t < CHAT_WINDOW_MS);
        if (conn.chatTimestamps.length >= CHAT_BURST) return; // rate limited
        conn.chatTimestamps.push(now);

        broadcastToRoom(room, { type: "chat_message", sender: conn.player.name, senderId: conn.player.id, quick: data.id });
        return;
      }

      // --- item hand-off ------------------------------------------------------
      // The inventory lives on the client, so the server can't prove the giver
      // owns the item; it only checks the hand-off is physically plausible
      // (same level, both alive, standing close) and rate-limits it. The giver
      // drops the item only on "item_give_ok", so a refused hand-off loses
      // nothing.
      if (type === "item_give") {
        const item = data.item;
        if (!isInventoryItemId(item)) return;
        const fail = (reason: string) => send(ws, { type: "item_give_failed", item, reason });

        const giver = conn.player;
        const target = typeof data.to === "string" ? room.players.get(data.to) : undefined;
        if (!target || target.id === giver.id) return fail("no_target");
        if (giver.dead || target.dead || giver.exitReady || target.exitReady || target.level !== giver.level) {
          return fail("no_target");
        }
        const dx = target.x - giver.x;
        const dz = target.z - giver.z;
        if (dx * dx + dz * dz > GIVE_RANGE_SERVER * GIVE_RANGE_SERVER) return fail("too_far");

        const now = Date.now();
        conn.giveTimestamps = conn.giveTimestamps.filter((t) => now - t < GIVE_WINDOW_MS);
        if (conn.giveTimestamps.length >= GIVE_BURST) return fail("rate_limited");
        conn.giveTimestamps.push(now);

        let delivered = false;
        room.connections.forEach((c) => {
          if (c.player.id !== target.id || delivered) return;
          send(c.ws, { type: "item_received", from: giver.id, fromName: giver.name, item });
          delivered = true;
        });
        if (!delivered) return fail("no_target");
        send(ws, { type: "item_give_ok", to: target.id, toName: target.name, item });
        return;
      }
    });

    ws.on("pong", () => {
      if (conn) conn.isAlive = true;
    });

    ws.on("close", () => {
      if (!conn) return;
      console.log(`Player "${conn.player.name}" has disconnected`);
      removeConnection(conn);
    });

    ws.on("error", (error) => {
      console.error("Socket error reported:", error);
    });
  });

  /**
   * Room tick.
   *
   * The previous server relayed every "update" frame the instant it arrived:
   * with N players each sending 25 updates/s, that was N x (N-1) x 25 JSON
   * payloads per second. Batching per room turns it into one snapshot per room
   * per tick, and the client interpolates between snapshots anyway.
   */
  const tick = setInterval(() => {
    rooms.forEach((room) => {
      const now = Date.now();
      const guards: SuperGuardFrame[] = [];
      room.connections.forEach((c) => {
        const state = c.superGuard ??= { lastActivity: now, lastTick: now };
        const spawned = !!state.frame;
        if (tickSuperGuard(state, c.player, now, room.cheats.has("life"))) {
          c.player.dead = true;
          room.dirty.add(c.player.id);
          broadcastToRoom(room, { type: "player_died", id: c.player.id, cause: "caught", superGuard: true });
          tickSuperGuard(state, c.player, now);
          checkAllDead(room);
          tryAdvanceRoom(room);
        }
        if (state.frame) {
          guards.push(state.frame);
          if (!spawned) broadcastToRoom(room, { type: "super_guard_spawn", id: c.player.id, name: c.player.name });
        }
      });
      if (guards.length || room.hadSuperGuards) broadcastToRoom(room, { type: "super_guards", guards });
      room.hadSuperGuards = guards.length > 0;
      // Deaths, exit votes and disconnects all move who may simulate a level,
      // so authority is re-checked every tick.
      refreshAuthority(room);
      sweepSharedLevelState(room);
      if (room.dirty.size === 0) return;

      const players: Omit<PlayerState, "face" | "outfit" | "lookAt">[] = [];
      room.dirty.forEach((id) => {
        const player = room.players.get(id);
        if (!player) return;
        const { face: _face, outfit: _outfit, lookAt: _lookAt, ...moving } = player;
        players.push(moving);
      });
      room.dirty.clear();
      if (players.length === 0) return;

      // Each client filters itself out of the snapshot.
      broadcastToRoom(room, { type: "players_snapshot", players });
    });
  }, TICK_MS);

  /** Drop half-open sockets (mobile networks leave plenty of these behind). */
  const heartbeat = setInterval(() => {
    connections.forEach((conn) => {
      if (!conn.isAlive) {
        conn.ws.terminate();
        removeConnection(conn);
        return;
      }
      conn.isAlive = false;
      conn.ws.ping();
    });
  }, HEARTBEAT_MS);

  // Only upgrade on the dedicated path so a reverse proxy can route cleanly.
  server.on("upgrade", (request, socket, head) => {
    let pathname = "/";
    try {
      pathname = new URL(request.url || "/", `http://${request.headers.host}`).pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== WS_PATH) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  app.get("/api/leaderboard", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(leaderboard.snapshot());
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      status: "online",
      uptime: Math.round(process.uptime()),
      activeRooms: rooms.size,
      totalPlayers: connections.size,
    });
  });

  if (!IS_PRODUCTION) {
    console.log("Starting development mode with Vite HMR middleware...");
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log("Starting production mode serving static client from dist/client...");
    // gzip: the three.js bundle dominates the download and compresses to roughly
    // a quarter of its size.
    app.use(compression());

    const distPath = path.join(process.cwd(), "dist", "client");

    // Vite fingerprints filenames under /assets, so they can be cached forever.
    app.use(
      "/assets",
      express.static(path.join(distPath, "assets"), {
        immutable: true,
        maxAge: "1y",
      })
    );
    app.use(express.static(distPath, { maxAge: "1h", index: false }));

    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  server.listen(PORT, HOST, () => {
    console.log(`Backrooms Level 0 Server up and running at http://${HOST}:${PORT}`);
    console.log(`WebSocket relay listening on ${WS_PATH} (tick ${TICK_HZ}Hz)`);
  });

  // Graceful shutdown so systemd/Docker restarts do not drop players abruptly.
  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down...`);
    clearInterval(tick);
    clearInterval(heartbeat);
    leaderboard.flush();
    traces.flush();
    connections.forEach((conn) => conn.ws.close(1012, "server restarting"));
    wss.close();
    server.close(() => process.exit(0));
    // Do not hang forever on a stuck socket.
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch((err) => {
  console.error("Fatal exception during server boot:", err);
  process.exit(1);
});
