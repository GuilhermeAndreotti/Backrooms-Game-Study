/** Integration smoke test against `npm run dev` (isolated, temporary room). */
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { hotelPuzzle, type HotelState } from "./hotel";
import { CAVE_EXIT, HOUSES, INSTRUMENTS, SHELF, SUMP_LOCK, deepChimeOrder, deepKeyHouse } from "../game/levels/deepLayout";
import { HOTEL_ALCOVES, HOTEL_BEVERLY_DOOR, HOTEL_EXIT, HOTEL_RECEPTION, HOTEL_TABLE, HOTEL_VALVES, hotelCenter, hotelFloorAt, hotelRoomPoint, hotelRoomSide } from "../game/levels/hotelLayout";

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
class Client {
  ws = new WebSocket(process.env.HOTEL_TEST_WS ?? "ws://localhost:3000/ws");
  messages: any[] = [];
  constructor() { this.ws.on("message", b => this.messages.push(JSON.parse(b.toString()))); }
  send(msg: unknown) { this.ws.send(JSON.stringify(msg)); }
  async wait(type: string, predicate: (m: any) => boolean = () => true) {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const index = this.messages.findIndex(m => m.type === type && predicate(m));
      if (index >= 0) return this.messages.splice(index, 1)[0];
      await delay(15);
    }
    throw new Error(`Timed out waiting for ${type}`);
  }
  move(pos: { x: number; z: number }, level = 13) {
    this.send({ type: "update", ...pos, y: hotelFloorAt(pos.x, pos.z) + 1.6, level, state: "idle", yaw: 0, pitch: 0 });
  }
  /** Levels 7 & 8: stand at a cell's centre with the eyes at `y`. */
  moveDeep(cell: { gx: number; gz: number }, y: number) {
    this.send({ type: "update", x: (cell.gx + 0.5) * 4, z: (cell.gz + 0.5) * 4, y, level: 14, state: "idle", yaw: 0, pitch: 0 });
  }
}

test("four explorers share puzzles, late join, authority handoff, reset and the complete route", { timeout: 45000 }, async () => {
  const clients: Client[] = [];
  const join = async (room?: string) => {
    const c = new Client(); clients.push(c);
    await new Promise<void>((resolve, reject) => { c.ws.once("open", resolve); c.ws.once("error", reject); });
    c.send({ type: "join", create: !room, room, requestedSeed: 42, name: `Hotel test ${clients.length}` });
    return { c, joined: await c.wait("joined") };
  };
  try {
    const first = await join(), code = first.joined.code;
    const second = await join(code);
    const a = first.c, b = second.c;
    a.send({ type: "start_game", level: 13 });
    await a.wait("level_transition", m => m.level === 13); await b.wait("level_transition", m => m.level === 13);
    a.send({ type: "hotel_sync" });
    let state: HotelState = (await a.wait("hotel_state")).state;
    const action = async (c: Client, act: unknown, pos: { x: number; z: number }) => {
      await delay(215); c.move(pos); c.send({ type: "hotel_action", epoch: state.epoch, action: act });
      assert.ok((await c.wait("hotel_result")).ok, JSON.stringify(act));
      state = (await c.wait("hotel_state", m => m.state.revision > state.revision)).state;
    };
    const puzzle = hotelPuzzle(42);
    // A guest card found by one explorer shows up for the whole room (the HUD's reception code).
    const card = puzzle.cards[0];
    await action(a, { kind: "card", index: 0 }, hotelRoomPoint(card, hotelRoomSide(card) * 2.5, 5.5));
    assert.equal((await b.wait("hotel_state", m => m.state.revision === state.revision)).state.cards, 1);
    await action(a, { kind: "code", code: puzzle.code }, HOTEL_RECEPTION);
    await action(b, { kind: "key" }, HOTEL_RECEPTION);
    const third = await join(code), c = third.c;
    c.send({ type: "hotel_sync" });
    assert.equal((await c.wait("hotel_state")).state.key, true);
    await action(c, { kind: "beverly" }, hotelCenter(HOTEL_BEVERLY_DOOR.gx, HOTEL_BEVERLY_DOOR.gz));
    const fourth = await join(code), d = fourth.c;
    d.send({ type: "hotel_sync" }); assert.equal((await d.wait("hotel_state")).state.beverlyOpen, true);

    const door = HOTEL_ALCOVES[puzzle.alcoves[0]];
    await action(d, { kind: "door", index: puzzle.alcoves[0] }, hotelCenter(door.gx, door.gz));
    a.move(door.tile); b.move(door.tile);
    for (const client of [a, b]) client.send({ type: "hotel_action", epoch: state.epoch, action: { kind: "tile", index: 0 } });
    const results = await Promise.all([a.wait("hotel_result"), b.wait("hotel_result")]);
    assert.equal(results.filter(r => r.ok).length, 1, "only one simultaneous collector wins");
    state = (await a.wait("hotel_state", m => m.state.collected === 1)).state;
    const now = Date.now();
    a.send({ type: "hotel_world", epoch: state.epoch, world: { at: now, nextAt: now + 60000, until: now + 30000, lastSeen: now, mode: 1, target: second.joined.id, dwell: {}, decor: 1, event: 4 } });
    await b.wait("hotel_world", m => m.world.event === 4);
    a.ws.close();
    await b.wait("authority", m => m.byLevel[13] === second.joined.id);
    b.send({ type: "hotel_sync" });
    assert.equal((await b.wait("hotel_state", m => m.world?.event === 4)).state.collected, 1);

    for (let i = 1; i < 4; i++) {
      const who = [b, c, d][i % 3], slot = puzzle.alcoves[i], alcove = HOTEL_ALCOVES[slot];
      await action(who, { kind: "door", index: slot }, hotelCenter(alcove.gx, alcove.gz));
      await action(who, { kind: "tile", index: i }, alcove.tile);
    }
    await action(c, { kind: "place" }, HOTEL_TABLE);
    const reconnect = await join(code), e = reconnect.c;
    e.send({ type: "hotel_sync" });
    const late = await e.wait("hotel_state");
    assert.equal(late.state.stairAt, state.stairAt); assert.equal(late.state.placed, 4);
    await delay(Math.max(0, state.stairAt - Date.now()) + 50);
    await action(b, { kind: "valve", index: 0, setting: (puzzle.valves[0] + 1) % 3 }, HOTEL_VALVES[0]);
    assert.ok(state.steamUntil > Date.now());
    for (const index of [0, 1, 2] as const) await action([b, c, d][index], { kind: "valve", index, setting: puzzle.valves[index] }, HOTEL_VALVES[index]);
    assert.ok(state.exitOpen);
    for (const client of [b, c, d, e]) { client.move(hotelCenter(HOTEL_EXIT.gx, HOTEL_EXIT.gz)); client.send({ type: "level_transition_request", level: 6 }); }
    for (const client of [b, c, d, e]) await client.wait("level_transition", m => m.level === 6);
    // Delayed Hotel updates cannot pull a player back after the server transition.
    b.move(HOTEL_RECEPTION, 13);
    // Lights Out -> Levels 7 & 8 (everyone starts in the ocean; key, gate, instruments, door) -> Level Fun -> Poolrooms -> Level 79.
    for (const client of [b, c, d, e]) client.send({ type: "level_transition_request", exit: "main" });
    const deep = await b.wait("level_transition", m => m.level === 14);
    assert.deepEqual(new Set(Object.values(deep.deepSides as Record<string, number>)), new Set([7]), "everyone arrives in the ocean");
    for (const client of [c, d, e]) await client.wait("level_transition", m => m.level === 14);
    const deepState = async (c: Client, ok: (m: any) => boolean) => c.wait("deep_state", ok);
    // The door is shut: the way out is refused.
    await delay(215); b.moveDeep({ gx: CAVE_EXIT.gx, gz: CAVE_EXIT.gz - 1 }, -18.1);
    await delay(200);
    b.messages = b.messages.filter(m => m.type !== "exit_progress");
    b.send({ type: "level_transition_request", exit: "main" });
    await delay(400);
    assert.equal(b.messages.filter(m => m.type === "exit_progress").length, 0, "no way out before the door opens");
    // The gate won't open without the key; the key is only in its house.
    await delay(215); c.moveDeep(SUMP_LOCK, SUMP_LOCK.y + 1); c.send({ type: "deep_action", level: 14, action: "sump" });
    const keyHouse = HOUSES[deepKeyHouse(42)];
    const wrongHouse = HOUSES[(deepKeyHouse(42) + 1) % HOUSES.length];
    await delay(215); d.moveDeep(wrongHouse, SHELF.floor + 1.2); d.send({ type: "deep_action", level: 14, action: "key" });
    await delay(215); d.moveDeep(keyHouse, SHELF.floor + 1.2); d.send({ type: "deep_action", level: 14, action: "key" });
    let ds = await deepState(d, m => m.key === true);
    assert.equal(ds.sumpOpen, false, "the gate stayed locked without the key");
    await delay(215); c.send({ type: "deep_action", level: 14, action: "sump" });
    ds = await deepState(c, m => m.sumpOpen === true);
    // The instruments: a wrong one first resets, then the note's order opens the door.
    const order = deepChimeOrder(42);
    const ring = async (index: number) => {
      await delay(1600); b.moveDeep(INSTRUMENTS[index], -18.1); await delay(100);
      b.messages = b.messages.filter(m => m.type !== "deep_state");
      b.send({ type: "deep_action", level: 14, action: "instrument", index });
      return deepState(b, m => m.type === "deep_state");
    };
    ds = await ring(order[1]);
    assert.equal(ds.chimes, 0, "out of order");
    for (const [i, index] of order.entries()) { ds = await ring(index); assert.equal(ds.chimes, i + 1); }
    assert.equal(ds.doorOpen, true, "rung in order, the door opens");
    for (const client of [b, c, d, e]) { await delay(50); client.moveDeep(CAVE_EXIT, -18.1); }
    await delay(215);
    for (const client of [b, c, d, e]) client.send({ type: "level_transition_request", exit: "main" });
    for (const client of [b, c, d, e]) await client.wait("level_transition", m => m.level === 9);
    for (const client of [b, c, d, e]) client.send({ type: "level_transition_request", level: 5 });
    for (const client of [b, c, d, e]) await client.wait("level_transition", m => m.level === 5);
    // This is a transition regression test, not a Poolrooms puzzle test.
    for (const client of [b, c, d, e]) client.send({ type: "level_transition_request", level: 12 });
    for (const client of [b, c, d, e]) await client.wait("level_transition", m => m.level === 12);
    for (const client of [b, c, d, e]) client.send({ type: "return_to_lobby_request" });
    await delay(200);
    b.send({ type: "start_game", level: 13 }); await b.wait("level_transition", m => m.level === 13);
    b.send({ type: "hotel_sync" });
    const fresh = await b.wait("hotel_state", m => m.state.epoch > state.epoch);
    assert.equal(fresh.state.collected, 0); assert.equal(fresh.state.exitOpen, false);
    await delay(215);
    b.move(HOTEL_RECEPTION);
    b.send({ type: "hotel_action", epoch: state.epoch, action: { kind: "code", code: puzzle.code } });
    b.send({ type: "hotel_sync" });
    const afterStale = await b.wait("hotel_state", m => m.state.epoch === fresh.state.epoch);
    assert.equal(afterStale.state.revision, 0, "an old expedition cannot mutate the reset puzzle");
    assert.equal(afterStale.state.boxOpen, false);
    for (const client of [b, c, d, e]) client.send({ type: "died", cause: "caught" });
    await b.wait("respawn", m => m.level === 13);
    b.send({ type: "hotel_sync" }); assert.ok((await b.wait("hotel_state", m => m.state.epoch > fresh.state.epoch)).state.revision === 0);
  } finally { clients.forEach(c => c.ws.close()); }
});

test("Level 1's dark corridor no longer leads to Lights Out", { timeout: 10000 }, async () => {
  const c = new Client();
  try {
    await new Promise<void>((resolve, reject) => { c.ws.once("open", resolve); c.ws.once("error", reject); });
    c.send({ type: "join", create: true, name: "Route test" });
    await c.wait("joined");
    c.send({ type: "start_game", level: 1 });
    await c.wait("level_transition", m => m.level === 1);
    c.move({ x: 10, z: 10 }, 1);
    // Not an exit of Level 1 any more: the vote is refused outright.
    c.send({ type: "level_transition_request", level: 6 });
    await delay(400);
    assert.equal(c.messages.filter(m => m.type === "exit_progress").length, 0);
    c.send({ type: "level_transition_request", exit: "main" });
    await c.wait("level_transition", m => m.level === 2);
  } finally { c.ws.close(); }
});

test("Lights Out's way out leads to Levels 7 & 8", { timeout: 10000 }, async () => {
  const c = new Client();
  try {
    await new Promise<void>((resolve, reject) => { c.ws.once("open", resolve); c.ws.once("error", reject); });
    c.send({ type: "join", create: true, name: "Route test" });
    await c.wait("joined");
    c.send({ type: "start_game", level: 6 });
    await c.wait("level_transition", m => m.level === 6);
    // The server picks the destination from the route; a wrong guess is not an exit.
    c.send({ type: "level_transition_request", level: 3 });
    await delay(400);
    assert.equal(c.messages.filter(m => m.type === "exit_progress").length, 0);
    c.send({ type: "level_transition_request", exit: "main" });
    const t = await c.wait("level_transition", m => m.level === 14);
    assert.equal(Object.values(t.deepSides as Record<string, number>)[0], 7, "alone, you arrive in the ocean");
  } finally { c.ws.close(); }
});

test("a dead explorer and the survivor who takes the exit both arrive alive", { timeout: 10000 }, async () => {
  const a = new Client(), b = new Client();
  try {
    for (const c of [a, b]) await new Promise<void>((resolve, reject) => { c.ws.once("open", resolve); c.ws.once("error", reject); });
    a.send({ type: "join", create: true, requestedSeed: 42, name: "Dead one" });
    const { code } = await a.wait("joined");
    b.send({ type: "join", room: code, requestedSeed: 42, name: "Survivor" });
    const survivor = (await b.wait("joined")).id;
    a.send({ type: "start_game", level: 1 });
    await b.wait("level_transition", m => m.level === 1);
    a.send({ type: "died", cause: "caught", level: 1 });
    await b.wait("player_died");
    // Standing in the exit repeats the request every frame: the extra ones reach
    // the server once the room is already on the next level. So may a late death.
    for (let i = 0; i < 4; i++) b.send({ type: "level_transition_request", exit: "main", from: 1 });
    b.send({ type: "died", cause: "caught", level: 1 });
    await a.wait("level_transition", m => m.vote === true);
    a.messages.length = 0;
    await delay(400);
    assert.deepEqual(a.messages.filter(m => ["exit_progress", "player_died", "all_dead", "level_transition"].includes(m.type)), []);
    const seen = a.messages.filter(m => m.type === "players_snapshot").flatMap(m => m.players).filter(p => p.id === survivor);
    assert.ok(seen.every(p => !p.dead && !p.exitReady));
  } finally { a.ws.close(); b.ws.close(); }
});
