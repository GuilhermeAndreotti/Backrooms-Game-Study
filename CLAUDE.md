# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A cooperative multiplayer 3D browser game set in the Backrooms universe. Up to 4 players (`ROOM_CAPACITY`) share a procedurally generated maze (from a shared seed), with decaying sanity, hostile entities, and real-time WebSocket sync. Single Node process serves both the built client and the game relay. UI copy is in Portuguese (the source language); code comments and identifiers are in English.

## Commands

```bash
npm install
npm run dev      # tsx watch server.ts — Vite middleware (client, HMR) + WS relay on one process, http://localhost:3000
npm run build    # vite build (client -> dist/client) + esbuild bundles server.ts -> dist/server.cjs
npm start        # NODE_ENV=production node dist/server.cjs
npm run lint     # tsc --noEmit (this is the only "lint"/typecheck step — no eslint)
npm run clean    # rm -rf dist
```

There is no full test suite; a few `node --test` files exist (`npm run test:route`, `test:hotel`, `test:hotel:multiplayer` (needs a running server; `HOTEL_TEST_WS` picks it), `test:mobs`, and `test:deep`). New mobs need a GLB: `npx tsx scripts/build-mobs.ts` (deterministic; with no arguments it also rewrites `public/assets/mobs/manifest.json`, which `test:mobs` checks). Verifying a change means: `npm run lint`, then run `npm run dev` and check it in the browser — for gameplay/rendering changes, actually play the affected level.

The repo also carries `pnpm-lock.yaml`/`pnpm-workspace.yaml`, but treat `npm` as canonical — it's what `package-lock.json`, the Dockerfile, and CI use.

No `.env` is required; defaults in `.env.example` are sane. Key vars: `PORT`, `HOST`, `WS_PATH` (`/ws`), `ROOM_CAPACITY` (4), `TICK_HZ` (20), `MAX_ROOMS`, `MAX_CONNECTIONS`.

## Architecture

### Split: authoritative server vs. rendering client

- **`server.ts`** — Express + `ws`. Owns rooms, player roster, and *authoritative* game-flow state (which level the room is on, who's alive). It does **not** simulate gameplay (physics, monster AI, procedural generation) — it only relays and lightly validates.
- **`src/game/GameEngine.ts`** — the actual game: Three.js scene, camera, render loop, level/HUD wiring. Everything simulated (physics, AI, map generation) happens identically on every client because it's all derived from the same seeded RNG (`SeededRandom` in `ProceduralMap.ts`) — the server only needs to keep everyone on the same seed and level, not simulate the world itself.

### Per-level "world authority", not a server-side simulation

Monster AI, blackouts, and other level-wide random events used to run independently on every client (desynced). Now, for each level, exactly one connected client is elected "authority" (the longest-connected non-dead player on that level — `computeAuthority()` in `server.ts`, mirrored by `GameEngine.isWorldAuthority`) and streams `entities`/`world_event`/`ball` frames; the server validates and relays them to the rest of that level's players, who just render what they receive. Authority is recomputed every server tick and handed off seamlessly when the current authority disconnects or changes level.

### Level transitions are server-arbitrated

Every exit is a **vote** (`src/shared/route.ts`). A player reaching an exit — the ordinary one (`{ exit: "main" }`) or a secret door (`{ level: n }`) — sends `level_transition_request` and waits there spectating (`exit_progress` carries the running tally). Once every living explorer on the level has voted, the server picks the most-voted exit, draws at random among tied exits, broadcasts `exit_vote_result` and then `level_transition` (`vote: true`) to everyone. Only exits in `exitOptions(room.level, route)` count, so the group always stays on one level — the old solo secret detours and level changes via `update` frames are gone. `room.detourReturn` remembers where a secret level's exit leads (Level G → Terror Hotel). `room_reset` (after everyone dies) and `start_game` (leaving the lobby) are also server-arbitrated. Ending levels (79, 94) are not voted: leaving them ends the run individually.

### Level numbering

Levels are plain numbers threaded through client and server (`GameEngine.level`, `PlayerState.level`, `RemotePlayer.level`). The source of truth is `src/game/levels/constants.ts`; per-level guides live in `docs/levels/`.

- Main route (`MAIN_LEVELS`): `0` → `1` (garage) → `2` (Pipe Dreams) → `3` Electrical Room → `4` Abandoned Office → `13` Terror Hotel → `6` Lights Out → `14` Levels 7 & 8 → `9` Level Fun → `5` Poolrooms → `12` Level 79 Space Station.
- Alternative ending: `8` Level 94 "Motion" (a door beside the station door at the end of the Poolrooms' Part 3, voted like any exit; or Level 79's UNKNOWN course). Both `12` and `8` are `ENDING_LEVELS`: finishing either ends the expedition and stops the leaderboard clock.
- `14` Levels 7 & 8 ("Thalassophobia" + "Cave Systems", one level played in order): everyone arrives in the ocean (`room.deepSides`, sent as `deepSides`/`deepSide`, is always 7 now), finds the gate key in the drowned houses, unlocks the sump to the caves, and rings the instruments in the seeded order to open the exit door; shared puzzle state via `deep_action`/`deep_state`/`deep_event`, every step server-validated. Plan in `levels/deepLayout.ts` (no `three`, imported by the server too); real heights via the `VerticalTerrain` interface (`levels/verticalTerrain.ts`, shared with the Poolrooms). See `docs/levels/level-7-8.md`.
- Secret detour: `7` Level G (from Level 4). Its door is an exit in the group vote (`SECRET_EDGES` in `src/shared/route.ts`), not a solo jump. (Lights Out is no longer reachable from Level 1.)
- Display names are "Level {n} - {Name}" with the Backrooms wiki number (Hotel shows as Level 5, Poolrooms as 37, FUN as "Level Fun") — from `hud.loc.*`/`radar.title.*` in `src/i18n`, never derived from the network id.
- `10` (`LOBBY_LEVEL`) — the room lobby every game starts in; the host triggers `start_game` (optionally picking a level).

**Network id ≠ content id.** `ProceduralMap` generates from a *content* id; `contentLevelFor()` maps network ids to it (e.g. Electrical Room 3→8, Poolrooms 5→7, Lights Out 6→3, Level G 7→4, Motion 8→94, FUN 9→11; Levels 7 & 8 are 14→14). Comments/branches inside `ProceduralMap.ts` often use content ids. `ProceduralMap.gridSizeForLevel(level)` and the level branches in `GameEngine.ts`/`ProceduralMap.ts` care about this. See `docs/levels/README.md`.

### Procedural generation is deterministic and seed-driven

`ProceduralMap.ts` (~5.7k lines) builds the maze, rooms, props, lore-note placement, and secret-level entrances from a `SeededRandom` seeded once per room (`room.seed`, chosen server-side at room creation and handed to every client in `joined`/`level_transition`). Because generation is deterministic, the server never needs to transmit map geometry — every client reproduces the identical map from `(seed, level)`. Don't introduce `Math.random()` into anything that affects map layout, entity placement, or other cross-client-visible world state — it will desync clients silently.

### Client-authoritative movement, server-relayed at a fixed tick

Each client simulates its own physics/collision (`PlayerController.ts`) and sends `update` frames at ~25 Hz; the server does *not* validate physics, just clamps/sanitizes fields and batches all dirty players in a room into one `players_snapshot` broadcast per tick (`TICK_HZ`, default 20/s) rather than relaying every frame immediately — this turns O(N²) relay traffic into O(N) per tick. Remote players are interpolated client-side between snapshots.

### `App.tsx` — UI/connection state machine

`ConnectionPhase` (`src/types/game.ts`): `MENU → CONNECTING → (LOBBY →) PLAYING → ESCAPED | ERROR | GAME_OVER`. `App.tsx` owns the WebSocket connection, all React-visible game state (inventory, achievements, lore journal, chat, connected players, Level G progress), and mounts/unmounts `GameEngine` into a container div. Most gameplay logic itself lives in `GameEngine`, which talks back to React via constructor-injected callbacks (`GameEngineCallbacks`), not props/state.

### i18n

`src/i18n/` — pt-BR is the source language (`ptBR` dict defines the canonical `MessageKey` union); `en-US.ts` and `es.ts` must stay in sync with its keys. Call `t("some.key", { vars })` from anywhere, including non-React code (`GameEngine`, `ProceduralMap`) — it always reads the live selected language rather than being bound at render time. Language is persisted to `localStorage` and auto-detected from `navigator.language` on first run.

### Networking message types

The client/server protocol is a flat `{ type: ... }` JSON message set (join, update, players_snapshot, entities (swimmers carry `y`), world_event, deep_action/deep_state/deep_event/deep_sync, box_push, levelg_code, entities_relocate, level_transition_request/exit_progress/exit_vote_result/level_transition, habits, traces_request/traces, start_game, ball/ball_kick, chess_sit/chess_stand/chess_move/chess_resign/chess_new/chess_sync (server-validated lobby chess, `src/shared/chess.ts`), pchess_* (the lobby's second table, chess with power cards, `src/shared/powerChess.ts`; `pchess_state` is per-recipient so hands stay private), look/player_look (lobby wardrobe: suit colour, face, accessories from `src/shared/outfit.ts`), died, room_reset, ping/pong, chat). When adding a new message type, add server-side validation/sanitization for every field the client controls (see the existing `sanitize*`/`gridInt`/`finiteNumber` helpers in `server.ts`) — the server trusts nothing from a client message body.

### Run-to-run dynamics (`src/game/systems/`, `src/shared/`)

What keeps the same seed from playing the same way twice. All of it reads/writes `ProceduralMap.dynamics` (`systems/dynamics.ts`), which `WanderingEntity` consults like the noise bus:

- **Anomalies** (`shared/anomalies.ts`): 0–2 rule changes rolled from `(seed, level)` — a mob's sense swapped for a generic one (`mobs/perception.ts`), faster mobs, louder noise (`NoiseBus.gain`), faster sanity drain, a restless director. Pure and deterministic: every client computes and announces the same list; no protocol.
- **Tension director** (`systems/director.ts`): world authority only. Quiet stretches end in a push (an idle, far-off entity moved unseen onto the group's path, preferring the `VisitTracker`'s most-walked cells); long chases end in a breather (`dynamics.pace` < 1). Only on levels listed in `GameEngine.directorAllowCell()`.
- **Habits** (`shared/habits.ts`): the authority learns how the group plays (run/crouch/light/hide/talk) and streams `habits` to the server (kept per room, relayed, reset in the lobby). `habitSenseScale()` makes the matching sense reach further for every per-mob `sense()`.
- **Voices are noise**: `update` frames carry `talking`/`sanity`; the authority emits `"voice"` noise for whoever is speaking on VOIP.
- **Hallucinations** (`systems/hallucinations.ts`): local-only, per client (Math.random is fine here): fake teammates built from real teammates' looks, phantom radar blips, phantom footsteps, VOIP dropouts.
- **Traces** (`shared/traces.ts`, `server/traces.ts`, `systems/traceMarkers.ts`): the server records where explorers died per level (persisted to `TRACES_FILE`, default `data/traces.json`); a client sends `traces_request` after loading a level and gets a few back to draw as dropped packs.

`src/shared/route.test.ts` covers the vote/route rules and anomaly determinism: `npm run test:route`.

### Other notable pieces

- `src/game/Quality.ts` / `LightPool.ts` — graphics quality presets and a pooled-light system to bound the number of live dynamic lights (perf-critical given many rooms/props).
- `src/game/pbr/` — physically based materials. `surfaces.ts` says what each surface is made of (roughness range, metalness, IOR, relief, scattering, refraction); `patterns.ts` generates the tiling normal/height/roughness textures; `material.ts` has `pbr(surface, material)` and the shader patch, which wraps any other `onBeforeCompile` (call `redress(material)` after replacing one). Materials made through `sharedMat`/`kit.mat` are classified by their key (`surfaceForKey`); any other `MeshStandardMaterial` must be wrapped in `pbr("wood", …)` by hand. Mobs go through `mobs/creatureMaterials.ts`. Take screen derivatives before the alpha test. `/materials.html` (dev) shows every surface.
- Graphics presets: `minimal` (no environment, PBR detail or shadows; what software renderers get), `low`, `medium`, `high`, `ultra` (parallax, refraction; never picked by auto). `QualityProfile.pbr`/`environment` set the material cost.
- Colour pipeline: the scene renders into a half-float target and the VHS pass in `GameEngine` does the output transform. Levels listed in `levelGrade()` (the interior maze levels, plus Levels 7 & 8) get exposure + ACES + sRGB encode (`FILMIC`); the others keep the raw linear output their skies/toon shaders were authored against. On filmic levels, tag colour `CanvasTexture`s `SRGBColorSpace` (masks/alpha/light cookies stay linear).
- `src/game/SurfaceShading.ts` — world-space stains, damp and wall/floor/ceiling contact occlusion injected into the maze's shared surface materials (per-level looks in `WEATHERING`, `ProceduralMap.ts`); `surfaceTextures.ts` holds the maze levels' wall/floor/ceiling textures and `weatherCanvas`, the shared grain/wear pass the other levels' texture helpers run over tiled surfaces (not over signs or drawings).
- `docs/` — player/developer guides: `docs/levels/` (one README per level) and `docs/entities.md`.
- `src/game/AudioManager.ts` — positional ambient/SFX audio, including procedural monster voice generation.
- `src/utils/achievements.ts` / `src/types/achievements.ts` — achievement definitions/unlock tracking, localized via `t()`.
- `src/utils/lore.ts` — procedural "Scrap of Note" journal-entry generation.
- `deploy/` — nginx config + systemd unit for running without Docker, as an alternative to the Docker/GHCR image built by `.github/workflows/main.yml` on every push to `main`.
