/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Traces of earlier expeditions: where explorers (from any room) died, per
 * level. The server keeps the most recent ones and hands them to whoever
 * enters that level; the client snaps each to the nearest walkable spot of its
 * own map (maps differ per seed) and leaves a dropped pack there.
 */

export type TraceCause = "sanity" | "caught" | "fall";

export interface Trace {
  level: number;
  /** World position where they fell. */
  x: number;
  z: number;
  /** Explorer name (already sanitized server-side at join). */
  name: string;
  cause: TraceCause;
  /** Epoch ms. */
  at: number;
}

/** Traces kept per level, and how many a client is sent. */
export const TRACES_PER_LEVEL = 24;
export const TRACES_SENT = 6;

export function sanitizeTraceCause(value: unknown): TraceCause {
  return value === "caught" || value === "fall" ? value : "sanity";
}

export function sanitizeTrace(value: unknown): Trace | null {
  if (!value || typeof value !== "object") return null;
  const t = value as Record<string, unknown>;
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e6;
  if (!num(t.level) || !Number.isInteger(t.level) || !num(t.x) || !num(t.z) || typeof t.name !== "string") return null;
  return {
    level: t.level as number,
    x: t.x as number,
    z: t.z as number,
    name: (t.name as string).slice(0, 24),
    cause: sanitizeTraceCause(t.cause),
    at: num(t.at) ? t.at as number : 0,
  };
}
