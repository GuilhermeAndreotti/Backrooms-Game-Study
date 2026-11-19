/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Generic, composable senses — the building blocks the expedition anomalies
 * (src/shared/anomalies.ts) swap in for a mob's own sense(). Each is a pure
 * function of the same MobSenseCtx the per-mob senses get, returning the same
 * MobSenseResult, so WanderingEntity can apply either without caring which.
 *
 * Speeds are expressed relative to the mob's own baseSpeed/forcedChaseSpeed,
 * so a slow mob given "sight" stays slow-ish and a fast one stays fast.
 *
 * `scratch` is the entity's one persistent scalar (as for HOUND's freeze
 * timer); each component uses it for its own short memory.
 */

import * as THREE from "three";
import type { PerceptionKind } from "../../shared/anomalies";
import type { MobDefinition, MobSenseCtx, MobSenseResult } from "./types";

const EYE_HEIGHT = 1.6;
const scratchDir = new THREE.Vector3();
const scratchEye = new THREE.Vector3();

/** Whether the explorer is looking at the entity (within a ~35° cone). */
function gazedAt(ctx: MobSenseCtx): boolean {
  if (!ctx.cameraDir) return false;
  scratchEye.set(ctx.playerX, EYE_HEIGHT, ctx.playerZ);
  scratchDir.subVectors(ctx.entityPos, scratchEye).normalize();
  return ctx.cameraDir.dot(scratchDir) > 0.82;
}

function chase(def: MobDefinition): number {
  return Math.max(def.baseSpeed * 2.2, Math.min(def.forcedChaseSpeed, 3.4));
}

function calm(def: MobDefinition, ctx: MobSenseCtx): MobSenseResult {
  // Keeps searching for a few seconds after losing the explorer, then wanders.
  const memory = Math.max(0, ctx.scratch - ctx.delta);
  return memory > 0
    ? { chasing: true, speed: def.baseSpeed * 1.4, scratch: memory, agitated: true }
    : { chasing: false, speed: def.baseSpeed, scratch: 0, agitated: false };
}

const SENSES: Record<PerceptionKind, (def: MobDefinition, ctx: MobSenseCtx) => MobSenseResult> = {
  /** Reacts only to noise: footsteps, shoves, voices — loud ones from far away. */
  hearing(def, ctx) {
    const bus = ctx.noiseBus;
    if (bus) {
      for (const e of bus.near(ctx.entityPos.x, ctx.entityPos.z, 24)) {
        const reach = 3 + e.loudness * 20;
        if (Math.hypot(e.x - ctx.entityPos.x, e.z - ctx.entityPos.z) <= reach && bus.now - e.atS < 1.5) {
          return { chasing: true, speed: chase(def), scratch: 2.5, agitated: true };
        }
      }
    }
    return calm(def, ctx);
  },

  /** Sees whoever stands upright nearby; crouching halves how far it sees. */
  sight(def, ctx) {
    const range = ctx.playerState === "crouching" ? 6 : 12;
    if (ctx.distanceMeters < range && !ctx.targetHidden) return { chasing: true, speed: chase(def), scratch: 3, agitated: true };
    return calm(def, ctx);
  },

  /** Drawn to flashlights; in the dark it barely notices anyone. */
  light(def, ctx) {
    if (ctx.isFlashlightOn && ctx.distanceMeters < 20) return { chasing: true, speed: chase(def), scratch: 2, agitated: true };
    if (ctx.distanceMeters < 3) return { chasing: true, speed: chase(def) * 0.8, scratch: 1, agitated: true };
    return calm(def, ctx);
  },

  /** Freezes while watched (like the Hound); otherwise rushes whoever is close. */
  gazeFreeze(def, ctx) {
    if (gazedAt(ctx) && ctx.distanceMeters < 16) return { chasing: false, speed: def.baseSpeed * 0.15, scratch: 1, pose: 0 };
    if (ctx.distanceMeters < 14) return { chasing: true, speed: chase(def), scratch: 2, agitated: true };
    return calm(def, ctx);
  },

  /** Holding its gaze is what sets it off (like the Observador); it ignores everyone else. */
  gazeTrigger(def, ctx) {
    // scratch > 10 marks "triggered": it doesn't calm down while it lasts.
    if (ctx.scratch > 10) {
      const left = ctx.scratch - ctx.delta;
      return left > 10 ? { chasing: true, speed: chase(def), scratch: left, agitated: true } : { chasing: false, speed: def.baseSpeed, scratch: 0, agitated: false };
    }
    if (gazedAt(ctx) && ctx.distanceMeters < 18) {
      const stare = ctx.scratch + ctx.delta;
      if (stare > 1.2) return { chasing: true, speed: chase(def), scratch: 18, agitated: true };
      return { chasing: false, speed: 0, scratch: stare, agitated: true };
    }
    return { chasing: false, speed: def.baseSpeed, scratch: Math.max(0, ctx.scratch - ctx.delta * 0.5), agitated: false };
  },
};

export function sensePerception(kind: PerceptionKind, def: MobDefinition, ctx: MobSenseCtx): MobSenseResult {
  return SENSES[kind](def, ctx);
}
