/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-side store for traces of earlier expeditions (src/shared/traces.ts).
 * In memory, persisted to one small JSON file — written atomically and
 * debounced, like the leaderboard — so the Backrooms remember past groups
 * across restarts.
 */

import fs from "fs";
import path from "path";
import { sanitizeTrace, TRACES_PER_LEVEL, TRACES_SENT, type Trace } from "../shared/traces";

const SAVE_DELAY_MS = 2000;

export class TraceStore {
  private byLevel = new Map<number, Trace[]>();
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(private readonly file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      const list = Array.isArray(raw) ? raw : [];
      for (const item of list) {
        const t = sanitizeTrace(item);
        if (t) this.push(t);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Traces: could not read ${file}:`, err);
    }
  }

  private push(t: Trace) {
    const list = this.byLevel.get(t.level) ?? [];
    list.push(t);
    if (list.length > TRACES_PER_LEVEL) list.splice(0, list.length - TRACES_PER_LEVEL);
    this.byLevel.set(t.level, list);
  }

  add(t: Trace) {
    this.push(t);
    this.scheduleSave();
  }

  /**
   * A few traces for `level`, newest first, never from `excludeNames` (the
   * group's own deaths this session are already known to them). Varies with
   * `salt` so the same group doesn't always find the same packs.
   */
  pick(level: number, excludeNames: Set<string>, salt: number): Trace[] {
    const list = (this.byLevel.get(level) ?? []).filter((t) => !excludeNames.has(t.name));
    if (list.length <= TRACES_SENT) return [...list].reverse();
    // Partial shuffle: always ends after TRACES_SENT draws, whatever the salt.
    // (Redrawing on repeats hung the whole server: the generator can cycle
    // through fewer entries than it needs.)
    let s = salt >>> 0;
    for (let i = 0; i < TRACES_SENT; i++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      const j = i + Math.floor((s / 4294967296) * (list.length - i));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list.slice(0, TRACES_SENT);
  }

  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.save();
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, SAVE_DELAY_MS);
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const all: Trace[] = [];
      this.byLevel.forEach((list) => all.push(...list));
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(all));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error(`Traces: could not write ${this.file}:`, err);
    }
  }
}
