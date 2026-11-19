/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { t } from "../i18n";
import * as THREE from "three";
import { createMobBuildContext } from "./mobs/buildContext";
import { applyCreatureMaterial, disposeCreatureTextures } from "./mobs/creatureMaterials";
import { attachCreatureAsset, updateCreatureAsset, releaseCreatureAsset, disposeCreatureAssets } from "./mobs/creatureAssets";
import { ProceduralMap, CellType } from "./ProceduralMap";
import { EntityType } from "../shared/entityTypes";
import { MOB_DEFS } from "./mobs/registry";
import { MobBuildCtx, MobJoints, MobSenseCtx, NO_SCRIPTED_POSE } from "./mobs/types";
import { resetRig } from "./mobs/anim";
import { sensePerception } from "./mobs/perception";
import { habitSenseScale } from "../shared/habits";
import { ELECTRICAL_ROOM_LEVEL, LEVEL_2, LIGHTS_OUT_LEVEL, POOLROOMS_LEVEL } from "./levels/constants";
import { deepEntityMayEnter } from "./levels/deepLayout";
import { SPACE_DOOR_RANGE, SPACE_PATROL_POINTS, SPACE_RECTS, SpaceRect, spaceCabinAt, spaceDoorAt, spaceSightClear } from "./levels/spaceLayout";
import { townEntityMayEnter } from "./levels/townLayout";
import { VigiaBrain, VigiaSelf, VigiaTarget } from "./mobs/vigiaBrain";
import { POOL_PATROL } from "./levels/poolLayout";
import {
  ALIEN_CABIN_BAN_SECONDS, ALIEN_CHASE_SPEED, ALIEN_FEEL_RANGE, ALIEN_HEAR_RANGE, ALIEN_LOSE_SECONDS, ALIEN_PATROL_SPEED,
  ALIEN_SEARCH_SECONDS, ALIEN_SEARCH_SPEED, ALIEN_SIGHT_HALF_ANGLE, ALIEN_SIGHT_RANGE,
} from "./mobs/alien";
import { OfficeWorker } from "./npc/OfficeWorker";
import { funAnimatePartygoer, funPartygoer } from "./LevelFunModels";
import type { DecorKit } from "./LevelDecor";

// Re-exported for existing import sites (GameEngine.ts etc.) — the type now
// lives in src/shared/entityTypes.ts so server.ts can share it too.
export { EntityType };

/**
 * Everything the lobby's SKIN cheat can hand out: every monster type, plus
 * two NPC looks that have nothing to do with WanderingEntity's own registry
 * (a MEG office worker, a Level FUN partygoer) — kept as plain string
 * literals rather than EntityType members so they never have to satisfy
 * MOB_DEFS' "every EntityType needs a MobDefinition" invariant.
 */
export type SkinBodyChoice = EntityType | "OFFICE_WORKER" | "PARTYGOER";

/** A throwaway geo/mat cache for building one-off cosmetic bodies (see buildSkinMesh) — never shared with a level's own kit. */
function scratchKit(): DecorKit {
  const geos = new Map<string, THREE.BufferGeometry>();
  const mats = new Map<string, THREE.Material>();
  return {
    geo: (key, build) => {
      let g = geos.get(key);
      if (!g) { g = build(); geos.set(key, g); }
      return g as ReturnType<typeof build>;
    },
    mat: (key, build) => {
      let m = mats.get(key);
      if (!m) { m = build(); mats.set(key, m); }
      return m as ReturnType<typeof build>;
    },
    wallTile: new THREE.MeshStandardMaterial(),
    track: () => { /* nothing external references these textures; GC handles it when the body is discarded */ },
  };
}

/**
 * One monster's replicated state, streamed by the level's authority client
 * (see GameEngine.isWorldAuthority). Short keys: this goes out ~10x a second.
 */
export interface EntityNetState {
  id: number;
  t: EntityType;
  gx: number; gz: number; // current cell
  tx: number; tz: number; // cell being walked into
  p: number;  // progress along gx,gz -> tx,tz (0..1)
  v: number;  // move speed (m/s), for dead-reckoning between frames
  m: boolean; // moving
  a: boolean; // agitated
  c: boolean; // chasing
  s: string;  // speech bubble text
  k: number;  // scripted pose (MobSenseResult.pose), 0 = none
  h?: number; // where a mob whose body shows its sight cone faces while standing (radians), when it has one (O Vigia)
  y?: number; // a swimmer's height (Levels 7 & 8), when it has one
}

export class WanderingEntity {
  // Static registry of inactive entities by type to power zero-allocation object pooling
  private static entityPool: Map<EntityType, WanderingEntity[]> = new Map();

  public mesh: THREE.Group;
  public type: EntityType;
  private map: ProceduralMap;
  /** Local body transform; the root stays free to face the viewer. */
  private bodyRoot: THREE.Group | null = null;
  /** Stable id shared by every client in the room (assigned by GameEngine). */
  public netId = -1;

  // --- Finger King (Level G) knobs, driven each frame by GameEngine on the
  // level's authority. Not replicated: only the AI reads them.
  /** 0..1, grows with time spent on Level G: senses further, moves faster. */
  public aggression = 0;
  /** Final chase (or a wrong terminal code): heads straight for the target. */
  public hunting = false;
  /** The explorer it's after is crouched in a closet it hasn't seen through yet. */
  public targetHidden = false;
  /**
   * Levels 7 & 8's swimmers: the world Y the body swims at (set per frame by
   * DeepDirector on the authority, streamed as `y`); null: it walks on the floor.
   */
  public swimY: number | null = null;
  /** The hunted explorer's eye height, for senses that care about depth. */
  public targetY = 1.6;
  /** Somewhere to head for instead of wandering while not hunting (a lure, a retreat); null: wander. */
  public goalOverride: [number, number] | null = null;
  /** Seconds it won't hunt anyone (stunned, driven off). */
  public calmTimer = 0;
  /** A territorial mob's home cell and how far from it (cells) it may ever go; leash 0: anywhere. */
  public homeGX = -1;
  public homeGZ = -1;
  public leash = 0;
  /** The Poolrooms: what the Vigia knows of the explorer it's attending to (GameEngine fills it in before update()). */
  public vigiaTarget: VigiaTarget | null = null;
  /** The Poolrooms' Vigia's mind (see mobs/vigiaBrain.ts); null for every other mob and level. */
  private vigia: VigiaBrain | null = null;
  /** Where the body faces while it stands, when its mind decides that (O Vigia's sight cone); null otherwise. Replicated as `h`. */
  private scriptedHeading: number | null = null;
  
  // Grid/logic position
  public gridX: number;
  public gridZ: number;
  public targetGridX: number;
  public targetGridZ: number;
  
  // Movement & timing
  private moveSpeed = 1.3; 
  private transitionProgress = 0.0;
  private isMoving = false;
  private pauseTimer = 0.0;
  
  // Animations and visual states
  private bobTime = 0.0;
  private glitchTimer = 0.0;
  /** The rig's pivots (see MobBuildCtx.joint), posed each frame by the type's animate(). */
  private joints: MobJoints = {};
  /** World yaw the body faces: its walking direction, or the player when it stops to look. */
  private heading = 0;
  private stridePhase = 0;
  /** Footfall counter (two per stride cycle) — see consumeStep(). */
  private lastStep = 0;
  // Smoothed 0..1 pose blends (see MobAnimCtx).
  private moveWeight = 0;
  private runWeight = 0;
  private observeWeight = 0;
  private lookWeight = 0;
  /** Scripted pose from sense() (replicated as `k`) and local timers feeding MobAnimCtx. */
  private pose = 0;
  private poseTime = 0;
  private alertTime = 99;
  private stillTime = 0;
  private wasChasingAnim = false;
  /** 0..1, local only: the catch lunge GameEngine plays before a Finger King kill. */
  public grab = 0;

  // AI-Specific states
  private isAgitated = false; // Used for Skin-Stealer reveal, Wretch spotting, Clump alarm
  private speechBubbleTimer = 0.0;
  private currentSpeechText = "";
  private speechChangeTimer = 0.0;
  private intimidatedTimer = 0.0; // Hound frozen when gazed at
  private chaseTargetX = 0;
  private chaseTargetZ = 0;
  private isChasing = false;
  private decisionCounter = 0;

  /** Stable decisions keep a world-authority handoff from changing a patrol. */
  private decisionRandom(): number {
    let x = (this.netId * 2654435761 + this.gridX * 374761393 + this.gridZ * 668265263 + this.decisionCounter++ * 2246822519) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  }

  /** Seconds until this monster's next voice line (owned by GameEngine's audio pass). */
  public voiceTimer = 1 + Math.random() * 3;
  private wasAlert = false;

  /** Chasing right now (authority's AI, or the last replicated frame). */
  public get chasingNow(): boolean { return this.isChasing; }
  /** The replicated scripted pose (MobSenseResult.pose), 0 = none. */
  public get scriptedPose(): number { return this.pose; }

  /** Hunting/agitated: picks the aggressive voice. */
  public get alert(): boolean { return this.isChasing || this.isAgitated || this.hunting; }
  /** True once, on the frame the monster switches from calm to alert. */
  public consumeAlertEdge(): boolean {
    const a = this.alert;
    const edge = a && !this.wasAlert;
    this.wasAlert = a;
    return edge;
  }

  constructor(map: ProceduralMap, startX: number, startZ: number, type: EntityType) {
    this.map = map;
    this.gridX = startX;
    this.gridZ = startZ;
    this.targetGridX = startX;
    this.targetGridZ = startZ;
    this.type = type;

    // Allocate base speeds
    this.resetBaseSpeed();

    // Create custom aesthetic mesh
    this.mesh = this.createVisualMesh();
    this.syncWorldPosition();
    this.setupVigiaBrain();
  }

  /**
   * Assigns default speeds based on lore
   */
  private resetBaseSpeed() {
    this.moveSpeed = MOB_DEFS[this.type].baseSpeed;
  }

  // ---------------------------------------------------------------------
  // Real 3D bodies (primitives — cylinders/spheres/boxes), replacing the
  // old flat hand-drawn billboard sprite. Geometry and any material that
  // never needs per-instance tinting are cached class-wide (matCache/geoCache)
  // so 40+ concurrent monsters of the same type don't allocate duplicate
  // GPU buffers; materials that DO change per-instance (agitation tint,
  // Finger King's chase-red eyes) are built fresh per entity and tracked
  // below so state changes can retint them directly instead of redrawing.
  // ---------------------------------------------------------------------
  private static geoCache = new Map<string, THREE.BufferGeometry>();
  private static matCache = new Map<string, THREE.Material>();

  private sgeo<T extends THREE.BufferGeometry>(key: string, build: () => T): T {
    let g = WanderingEntity.geoCache.get(key) as T | undefined;
    if (!g) { g = build(); WanderingEntity.geoCache.set(key, g); }
    return g;
  }
  private smat<T extends THREE.Material>(key: string, build: () => T): T {
    let m = WanderingEntity.matCache.get(key) as T | undefined;
    if (!m) { m = applyCreatureMaterial(build(), key); WanderingEntity.matCache.set(key, m); }
    return m;
  }

  /** Frees the class-wide geometry/material caches. Call once, alongside clearPool(). */
  public static disposeSharedAssets() {
    WanderingEntity.geoCache.forEach((g) => g.dispose());
    WanderingEntity.geoCache.clear();
    WanderingEntity.matCache.forEach((m) => m.dispose());
    WanderingEntity.matCache.clear();
    disposeCreatureAssets();
    disposeCreatureTextures();
  }

  /** Per-instance materials whose colour/emissive changes with AI state (agitation, chase). */
  private tintMaterials: THREE.MeshStandardMaterial[] = [];
  /** Toggled between the calm and hostile look (Skin-Stealer's black vs red eyes). */
  private calmEyes: THREE.Object3D | null = null;
  private hostileEyes: THREE.Object3D | null = null;

  /** Builds a MobBuildCtx bound to this instance's caches/scratch fields — see mobs/types.ts's MobBuildCtx doc. */
  private buildCtx(group: THREE.Group): MobBuildCtx {
    return createMobBuildContext(group, {
      sgeo: (key, build) => this.sgeo(key, build),
      smat: (key, build) => this.smat(key, build),
      addTintMaterial: (m) => { this.tintMaterials.push(applyCreatureMaterial(m, m.name || `${this.type.toLowerCase()}_body`)); },
      setCalmHostileEyes: (calm, hostile) => { this.calmEyes = calm; this.hostileEyes = hostile; },
      setKingEyeMaterial: (m) => { this.kingEyeMaterial = applyCreatureMaterial(m, "king2_eye"); },
    });
  }

  private createVisualMesh(): THREE.Group {
    const group = new THREE.Group();
    const body = new THREE.Group();
    const ctx = this.buildCtx(body);
    MOB_DEFS[this.type].build(ctx);
    attachCreatureAsset(body, this.type);
    this.joints = ctx.joints;
    group.add(body);
    this.bodyRoot = body;
    group.castShadow = true;

    // Small floating text sprite for the speech bubble — the only thing that
    // still needs a canvas texture; it starts hidden (no line spoken yet).
    const speechTex = this.getSpeechTexture();
    const speechMat = new THREE.SpriteMaterial({ map: speechTex, depthTest: false, transparent: true });
    const sprite = new THREE.Sprite(speechMat);
    sprite.scale.set(1.45, 0.42, 1);
    sprite.position.set(0, this.speechBubbleLocalY(), 0);
    sprite.visible = false;
    group.add(sprite);
    this.speechSprite = sprite;

    return group;
  }

  /** How high above this type's local origin (baseHeight) the speech bubble floats. */
  private speechBubbleLocalY(): number {
    return MOB_DEFS[this.type].speechBubbleLocalY;
  }

  /** Only meaningful for Finger King — its eye material, retinted red while chasing/hunting. */
  private kingEyeMaterial: THREE.MeshStandardMaterial | null = null;

  // --- Speech bubble (tiny canvas texture, unrelated to the body now) ------

  private speechSprite: THREE.Sprite | null = null;
  private speechCanvas: HTMLCanvasElement | null = null;
  private speechTexture: THREE.CanvasTexture | null = null;

  private getSpeechTexture(): THREE.CanvasTexture {
    if (!this.speechCanvas) {
      this.speechCanvas = document.createElement("canvas");
      this.speechCanvas.width = 320;
      this.speechCanvas.height = 90;
    }
    if (!this.speechTexture) {
      this.speechTexture = new THREE.CanvasTexture(this.speechCanvas);
      this.speechTexture.colorSpace = THREE.SRGBColorSpace; // coloured subtitle text, not a mask
    }
    return this.speechTexture;
  }

  /** Redraws the little floating subtitle strip; hides the sprite entirely when there's no line to show. */
  private redrawSpeechBubble() {
    if (!this.speechSprite) return;
    if (!this.currentSpeechText) {
      this.speechSprite.visible = false;
      return;
    }
    const canvas = this.speechCanvas!;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const text = t(this.currentSpeechText);
    ctx.font = "bold 15px Courier New, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const maxTextWidth = canvas.width - 26;
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > maxTextWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    const visibleLines = lines.slice(0, 3);
    if (lines.length > 3) visibleLines[2] = `${visibleLines[2].replace(/[.!?]+$/, "")}...`;
    const widest = Math.max(...visibleLines.map((value) => ctx.measureText(value).width), 0);
    const lineHeight = 18;
    const bgW = Math.min(canvas.width - 4, widest + 22);
    const bgH = visibleLines.length * lineHeight + 16;

    ctx.fillStyle = "rgba(10, 8, 3, 0.85)";
    ctx.strokeStyle = this.isAgitated ? "#ef4444" : "#a28e3b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(canvas.width / 2 - bgW / 2, canvas.height / 2 - bgH / 2, bgW, bgH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.shadowBlur = 5;
    ctx.shadowColor = this.isAgitated ? "#ef4444" : "#eab308";
    ctx.fillStyle = this.isAgitated ? "#fca5a5" : "#deb81d";
    visibleLines.forEach((value, index) => {
      ctx.fillText(value, canvas.width / 2, canvas.height / 2 + 1 + (index - (visibleLines.length - 1) / 2) * lineHeight);
    });

    this.speechTexture!.needsUpdate = true;
    this.speechSprite.visible = true;
  }

  /**
   * Snaps physical world coordinate instantly to corresponding grid cell center
   */
  public syncWorldPosition() {
    const cSize = this.map.cellSize;
    const wx = this.gridX * cSize + cSize / 2;
    const wz = this.gridZ * cSize + cSize / 2;
    
    // Set elevation: Duller hovers slightly floating; Clump/Hound crouch low to ground
    let ey = MOB_DEFS[this.type].baseHeight;

    // Level 1's sectors are real stacked storeys — stand on this cell's floor.
    ey = this.swimY ?? ey + this.map.standHeightAt(wx, wz);

    this.mesh.position.set(wx, ey, wz);
    this.updateWallClipLook();
  }

  /**
   * Legacy: a Duller placed inside a solid wall renders faded and slightly shrunk (it's the
   * only type that regularly noclips through walls — see chooseNextTarget).
   * Only Duller's body material is per-instance (tintMaterials), so it's the
   * only one it's safe to fade without dimming every other Duller sharing it.
   */
  private updateWallClipLook() {
    const inWall = this.map.grid[this.gridX]?.[this.gridZ] === CellType.SOLID;
    this.mesh.scale.setScalar(inWall ? 0.9 : 1.0);
    if (this.type !== EntityType.DULLER) return;
    const opacity = inWall ? 0.2 : 0.82;
    this.tintMaterials.forEach((m) => { m.opacity = opacity; m.needsUpdate = true; });
  }

  public toNetState(): EntityNetState {
    return {
      id: this.netId,
      t: this.type,
      gx: this.gridX, gz: this.gridZ,
      tx: this.targetGridX, tz: this.targetGridZ,
      p: Math.round(this.transitionProgress * 1000) / 1000,
      v: this.moveSpeed,
      m: this.isMoving,
      a: this.isAgitated,
      c: this.isChasing,
      s: this.currentSpeechText,
      k: this.pose,
      ...(this.scriptedHeading !== null ? { h: Math.round(this.scriptedHeading * 100) / 100 } : {}),
      ...(this.swimY !== null ? { y: Math.round(this.swimY * 100) / 100 } : {}),
    };
  }

  /**
   * Adopts the authority's state. The AI fields are copied too (not just the
   * visuals) so that if this client becomes the authority later, it resumes
   * the simulation exactly where the previous one left off.
   */
  public applyNetState(s: EntityNetState) {
    const cellChanged = s.gx !== this.gridX || s.gz !== this.gridZ;
    const looksChanged = s.a !== this.isAgitated || s.s !== this.currentSpeechText;

    this.gridX = s.gx;
    this.gridZ = s.gz;
    this.targetGridX = s.tx;
    this.targetGridZ = s.tz;
    this.transitionProgress = s.p;
    this.moveSpeed = s.v;
    this.isMoving = s.m;
    this.isAgitated = s.a;
    this.isChasing = s.c;
    this.currentSpeechText = s.s;
    this.pose = s.k ?? 0;
    this.scriptedHeading = typeof s.h === "number" ? s.h : null;
    this.swimY = typeof s.y === "number" ? s.y : null;

    if (cellChanged) this.updateWallClipLook();
    if (looksChanged) this.updateVisualState(); // forced: a coalesced skip would never be retried
  }

  /**
   * Per-frame update on a non-authority client: no AI, just dead-reckon along
   * the edge the authority said it's walking, glide the mesh there, animate,
   * and face the local viewer.
   */
  public updateReplica(delta: number, viewerX: number, viewerZ: number) {
    const cSize = this.map.cellSize;
    if (this.isMoving) {
      this.transitionProgress = Math.min(1, this.transitionProgress + (this.moveSpeed / cSize) * delta);
    }
    const t = this.isMoving ? this.transitionProgress : 0;
    const wantX = THREE.MathUtils.lerp(this.gridX, this.targetGridX, t) * cSize + cSize / 2;
    const wantZ = THREE.MathUtils.lerp(this.gridZ, this.targetGridZ, t) * cSize + cSize / 2;

    // Snap on big jumps (relocations, first frame); otherwise glide to hide
    // the correction when a fresh network frame disagrees slightly.
    const dx = wantX - this.mesh.position.x;
    const dz = wantZ - this.mesh.position.z;
    if (dx * dx + dz * dz > cSize * cSize * 4) {
      this.mesh.position.x = wantX;
      this.mesh.position.z = wantZ;
    } else {
      const k = Math.min(1, 12 * delta);
      this.mesh.position.x += dx * k;
      this.mesh.position.z += dz * k;
    }

    this.animate(delta, viewerX, viewerZ);
  }

  /**
   * Bobbing, facing, the type's rig animation and glitch-scale flicker.
   * Purely local and visual: it reads the AI/replicated state but never
   * writes it, so the authority and every replica can each run it.
   */
  private animate(delta: number, viewerX: number, viewerZ: number) {
    this.bobTime += delta;
    this.glitchTimer += delta;

    const def = MOB_DEFS[this.type];
    const pos = this.mesh.position;
    const dx = viewerX - pos.x;
    const dz = viewerZ - pos.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    const near = dist < 14;

    // --- Pose blends
    const running = this.isMoving && (this.isChasing || this.moveSpeed > 2.2);
    // A calm O Alien goes about its patrol as if nobody were there.
    const ignoresViewer = !!def.calmIgnoresViewer && !this.isChasing && !this.isAgitated;
    const damp = THREE.MathUtils.damp;
    this.moveWeight = damp(this.moveWeight, this.isMoving ? 1 : 0, 8, delta);
    this.runWeight = damp(this.runWeight, running ? 1 : 0, 5, delta);
    this.observeWeight = damp(this.observeWeight, !ignoresViewer && !this.isMoving && !this.isChasing && dist < 12 ? 1 : 0, 3, delta);
    this.lookWeight = damp(this.lookWeight, near && !ignoresViewer ? 1 : 0, 4, delta);
    if (this.isMoving) this.stridePhase += (this.moveSpeed / def.strideLength) * Math.PI * 2 * delta;
    if (this.pose !== this.lastAnimPose) {
      // A scripted pose that just ended already played its own lead-in to the chase.
      if (this.pose === 0) this.poseEndedAgo = 0;
      this.lastAnimPose = this.pose;
      this.poseTime = 0;
    }
    this.poseTime += delta;
    this.poseEndedAgo += delta;
    // Chase start: play the alert lead-in, unless a scripted pose just did, or
    // one played recently (chases flicker on and off at the edge of its senses).
    if (this.isChasing && !this.wasChasingAnim) {
      if (this.poseEndedAgo < 1.5) this.alertTime = 99;
      else if (this.alertTime >= 20) this.alertTime = 0;
    }
    this.wasChasingAnim = this.isChasing;
    this.alertTime = Math.min(99, this.alertTime + delta);
    this.stillTime = this.isMoving ? 0 : this.stillTime + delta;

    // --- Facing: where it walks, or the player once it stops near them.
    const toViewer = Math.atan2(dx, dz);
    let want = this.heading;
    const stepX = this.targetGridX - this.gridX;
    const stepZ = this.targetGridZ - this.gridZ;
    if (def.facesViewer) want = toViewer;
    else if (this.isMoving && (stepX !== 0 || stepZ !== 0)) want = Math.atan2(stepX, stepZ);
    else if (this.scriptedHeading !== null) want = this.scriptedHeading;
    else if (near && !ignoresViewer) want = toViewer;
    this.heading = wrapAngle(this.heading + wrapAngle(want - this.heading) * Math.min(1, (this.isChasing ? 10 : 5) * delta));
    this.mesh.rotation.set(0, this.heading, 0);

    // --- Height: floor + hover bob (gait bounce takes over while walking)
    const bobOffset = Math.sin(this.bobTime * def.bobFreq) * def.bobAmp * (1 - this.moveWeight * 0.7);
    if (this.swimY !== null) {
      // A swimmer glides toward the depth it's been given, never snapping.
      pos.y += (this.swimY + bobOffset - pos.y) * Math.min(1, delta * 2.5);
    } else {
      const floorY = this.map.standHeightAt(pos.x, pos.z);
      pos.y = floorY + def.baseHeight + bobOffset;
    }
    // The Wrangler is only seen where it breaks out of the rock.
    if (this.type === EntityType.WRANGLER) {
      const cs = this.map.cellSize;
      this.mesh.visible = this.map.grid[Math.floor(pos.x / cs)]?.[Math.floor(pos.z / cs)] !== CellType.SOLID;
    }

    // --- Rig (skipped far away: nobody can read a limb at 40 m)
    const body = this.bodyRoot;
    if (body && dist < 40) {
      body.position.set(0, 0, 0);
      body.rotation.set(0, 0, 0);
      body.scale.set(1, 1, 1);
      const eyeY = this.map.getFloorHeightAt(viewerX, viewerZ) + 1.6;
      def.animate({
        joints: this.joints,
        body,
        time: this.bobTime,
        delta,
        phase: this.stridePhase,
        move: this.moveWeight,
        run: this.runWeight,
        observe: this.observeWeight,
        look: this.lookWeight,
        lookYaw: THREE.MathUtils.clamp(wrapAngle(toViewer - this.heading), -1.2, 1.2),
        lookPitch: THREE.MathUtils.clamp(Math.atan2(eyeY - (pos.y + 0.4), Math.max(dist, 0.5)), -0.7, 0.7),
        agitated: this.isAgitated,
        chasing: this.isChasing,
        pose: this.pose,
        poseTime: this.poseTime,
        alertTime: this.alertTime,
        stillTime: this.stillTime,
        grab: this.grab,
        seed: Math.max(0, this.netId) * 1.618 + 0.37,
      });
    }

    // Physical creatures keep their mass. Only the incorporeal silhouettes distort.
    const spectral = this.type === EntityType.DULLER || this.type === EntityType.SOMBRA;
    const distortion = spectral ? Math.sin(this.bobTime * 13 + this.netId) * Math.sin(this.bobTime * 2.3) * 0.012 : 0;
    this.mesh.scale.set(1 + distortion, 1 - distortion, 1);
    if (body) updateCreatureAsset(body, dist);
  }

  /** True once per footfall while it walks; GameEngine turns these into footstep sounds and ripples. */
  public consumeStep(): boolean {
    const step = Math.floor(this.stridePhase / Math.PI);
    if (step === this.lastStep) return false;
    this.lastStep = step;
    return this.moveWeight > 0.3;
  }

  /** Running gait right now (heavier, splashier steps). */
  public get runningGait(): boolean { return this.runWeight > 0.5; }

  /** How heavy its footfalls sound, 0 (silent: it floats) .. 1. */
  public get stepWeight(): number { return MOB_DEFS[this.type].stepWeight ?? 0.5; }

  private resetBodyAnimation() {
    this.bodyRoot?.position.set(0, 0, 0);
    this.bodyRoot?.rotation.set(0, 0, 0);
    this.bodyRoot?.scale.set(1, 1, 1);
    resetRig(this.joints);
    this.stridePhase = 0;
    this.lastStep = 0;
    this.moveWeight = 0;
    this.runWeight = 0;
    this.observeWeight = 0;
    this.lookWeight = 0;
    this.pose = 0;
    this.lastAnimPose = 0;
    this.poseTime = 0;
    this.alertTime = 99;
    this.stillTime = 0;
    this.wasChasingAnim = false;
    this.grab = 0;
  }

  private lastAnimPose = 0;
  private poseEndedAgo = 99;

  /** World position of the face (the `face` joint when the rig has one, else the head). */
  public faceWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    const j = this.joints.face ?? this.joints.head;
    if (!j) return out.copy(this.mesh.position);
    return j.getWorldPosition(out);
  }

  /** Points the body at world yaw `yaw` right away (scripted appearances). */
  public setHeading(yaw: number) {
    this.heading = yaw;
    this.mesh.rotation.set(0, yaw, 0);
  }

  /**
   * Applies the current AI state (agitation, chase) to the 3D body's tinted
   * parts and redraws the speech bubble. Cheap enough (a couple of material
   * flips + a small canvas redraw) that it needs no throttling, unlike the
   * old full-body 256x256 texture repaint this replaces.
   */
  private updateVisualState() {
    const visDef = MOB_DEFS[this.type];
    if (visDef.updateVisual) {
      visDef.updateVisual({
        isAgitated: this.isAgitated,
        isChasing: this.isChasing,
        hunting: this.hunting,
        calmEyes: this.calmEyes,
        hostileEyes: this.hostileEyes,
        tintMaterials: this.tintMaterials,
        kingEyeMaterial: this.kingEyeMaterial,
      });
    }
    this.redrawSpeechBubble();
  }

  /** Builds a MobSenseCtx for this frame — see mobs/types.ts's doc on why it's read-only. */
  private senseCtx(
    delta: number, distanceMeters: number, playerX: number, playerZ: number,
    playerState: "idle" | "walking" | "running" | "crouching",
    cameraDir?: THREE.Vector3, isFlashlightOn?: boolean
  ): MobSenseCtx {
    return {
      delta, distanceMeters, playerState, cameraDir,
      random: () => this.decisionRandom(),
      playerX, playerZ,
      entityPos: this.mesh.position,
      inSolidCell: this.map.grid[this.gridX]?.[this.gridZ] === CellType.SOLID,
      isFlashlightOn,
      levelForcedChase: this.map.networkLevel === LEVEL_2 || this.map.networkLevel === LIGHTS_OUT_LEVEL,
      aggression: this.aggression,
      hunting: this.hunting,
      targetHidden: this.targetHidden,
      isAgitated: this.isAgitated,
      isChasing: this.isChasing,
      scratch: this.intimidatedTimer,
      map: this.map,
      noiseBus: this.map.noiseBus,
      visitTracker: this.map.visitTracker,
      playerY: this.targetY,
    };
  }

  /**
   * Updates state of Wandering Entity.
   * Handles custom pathing, speed modulations, and billboard direction locks.
   */
  public update(
    delta: number, 
    playerX: number, 
    playerZ: number,
    playerState: "idle" | "walking" | "running" | "crouching" = "idle",
    cameraDir?: THREE.Vector3,
    isFlashlightOn?: boolean
  ) {
    // 1. Body animation (idle / walk / run / observe), facing and glitch flicker
    this.animate(delta, playerX, playerZ);

    // 3. Distance vector math
    const cSize = this.map.cellSize;
    let pxGrid = Math.floor(playerX / cSize);
    let pzGrid = Math.floor(playerZ / cSize);

    const fx = this.mesh.position.x - playerX;
    const fz = this.mesh.position.z - playerZ;
    const distanceMeters = Math.sqrt(fx * fx + fz * fz);

    // 4. SPEECH BUBBLE & LORE REVEAL MACHINE
    this.speechChangeTimer += delta;
    if (this.speechChangeTimer >= 4.0) {
      this.speechChangeTimer = 0.0;
      const prevText = this.currentSpeechText;

      // Formulate custom Portuguese lore subtitles based on proximity & type
      const speechDef = MOB_DEFS[this.type];
      if (speechDef.speech) {
        const ctx = this.senseCtx(delta, distanceMeters, playerX, playerZ, playerState, cameraDir, isFlashlightOn);
        const result = speechDef.speech(ctx);
        this.currentSpeechText = result.key;
        if (result.agitated !== undefined) this.isAgitated = result.agitated;
      }

      // Re-render when label text rotates or morphs
      if (prevText !== this.currentSpeechText) {
        this.updateVisualState();
      }
    }

    // 5. INTENSITY AI LOGICS (Special features of the official Entities)
    
    // Default chasing reset each frame, we calculate depending on sensors.
    // Level 3 ("Lights Out") stalkers are summoned specifically to hunt the
    // player, so they share Level 2's always-chasing behavior.
    const senseDef = MOB_DEFS[this.type];
    if (this.vigia) {
      this.senseVigia(delta, playerX, playerZ, playerState, isFlashlightOn);
    } else if (this.type === EntityType.ALIEN) {
      this.senseAlien(delta, playerX, playerZ, playerState, pxGrid, pzGrid);
    } else if (this.map.networkLevel === LEVEL_2 || this.map.networkLevel === LIGHTS_OUT_LEVEL) {
      this.isChasing = true;
      // Level 2 and secret Level 6 are fast, unavoidable sprint chases.
      this.moveSpeed = senseDef.forcedChaseSpeed;
      this.pose = 0;
      if (senseDef.forcedChaseAgitated) this.isAgitated = true;
    } else {
      this.isChasing = false;
    }

    if (!this.vigia && this.type !== EntityType.ALIEN && this.map.networkLevel !== LEVEL_2 && this.map.networkLevel !== LIGHTS_OUT_LEVEL) {
      // The Backrooms learn (src/shared/habits.ts): a habit the group leans on
      // makes the matching sense reach further — expressed as the explorer
      // seeming closer than they are, so every per-mob sense() benefits as is.
      const dyn = this.map.dynamics;
      const habitScale = dyn ? habitSenseScale(dyn.habits, { running: playerState === "running", crouching: playerState === "crouching", flashlight: !!isFlashlightOn }) : 1;
      const ctx = this.senseCtx(delta, distanceMeters / habitScale, playerX, playerZ, playerState, cameraDir, isFlashlightOn);
      // This level's anomaly may have swapped this mob's sense for a generic one (src/shared/anomalies.ts).
      const swapped = dyn?.anomalies.senseSwap.get(this.type);
      const result = swapped ? sensePerception(swapped, senseDef, ctx) : senseDef.sense(ctx);
      this.isChasing = result.chasing;
      this.moveSpeed = result.speed;
      this.pose = result.pose ?? 0;
      if (result.agitated !== undefined) this.isAgitated = result.agitated;
      if (result.scratch !== undefined) this.intimidatedTimer = result.scratch;

      // In Brick Offices the pack is aggressive until a beam lands on it. A lit,
      // aimed-at Hound flees by pathing toward the opposite side of the map.
      if (this.map.networkLevel === ELECTRICAL_ROOM_LEVEL && this.type === EntityType.HOUND && isFlashlightOn && cameraDir) {
        const fromPlayer = new THREE.Vector3(this.mesh.position.x - playerX, 0, this.mesh.position.z - playerZ).normalize();
        if (cameraDir.dot(fromPlayer) > 0.78 && distanceMeters < 18) {
          this.isChasing = true;
          this.moveSpeed = 3.0;
          pxGrid = Math.max(2, Math.min(this.map.gridSize - 3, this.gridX + Math.round(fromPlayer.x * 12)));
          pzGrid = Math.max(2, Math.min(this.map.gridSize - 3, this.gridZ + Math.round(fromPlayer.z * 12)));
        }
      }
    }

    // Level-wide pacing: a "swift" anomaly speeds everything up; the director
    // slows the hunt down for a while after a long, intense stretch.
    const dynamics = this.map.dynamics;
    if (dynamics && !this.vigia) this.moveSpeed *= dynamics.anomalies.speed * dynamics.pace;

    // Stunned or driven off: no hunting for a while, whatever it senses.
    if (this.calmTimer > 0) {
      this.calmTimer = Math.max(0, this.calmTimer - delta);
      this.isChasing = false;
      this.searchTimer = 0;
    }

    if (!this.isChasing && this.searchTimer > 0) this.searchTimer -= delta;

    // Adjust target coordinates if chasing
    if (this.isChasing) {
      this.chaseTargetX = pxGrid;
      this.chaseTargetZ = pzGrid;
    }

    // 6. Grid Traversing state machine
    if (this.isMoving) {
      // Interpolate progress along the current edge
      this.transitionProgress += (this.moveSpeed / cSize) * delta;

      if (this.transitionProgress >= 1.0) {
        // Complete current cell transition, set grid logical center
        this.gridX = this.targetGridX;
        this.gridZ = this.targetGridZ;
        this.isMoving = false;
        this.pauseTimer = this.type === EntityType.FINGER_KING
          // Lurks between steps while searching; no pauses once it has you.
          ? (this.isChasing ? 0.03 : 0.3 + this.decisionRandom() * 0.9)
          // O Alien walks its routes in one smooth stride; it stops where it decides to (chooseAlienStep).
          : this.type === EntityType.ALIEN ? 0
          // O Vigia decides its own stops (see VigiaBrain.hold).
          : this.vigia ? (this.isChasing ? 0.02 : 0.06)
          // Level 94: the King never stops once he's up; the Animations stop and start like puppets.
          : this.type === EntityType.TOWN_KING ? 0.02
          : this.type === EntityType.ANIMATION ? (this.isChasing ? 0.05 : 0.3 + this.decisionRandom() * 0.8)
          : this.decisionRandom() * 0.4 + 0.2; // brief tension check
        this.syncWorldPosition();
      } else {
        // Linearly interpolate ThreeJS world coords
        const wFromX = this.gridX * cSize + cSize / 2;
        const wFromZ = this.gridZ * cSize + cSize / 2;
        const wToX = this.targetGridX * cSize + cSize / 2;
        const wToZ = this.targetGridZ * cSize + cSize / 2;

        const currentWX = THREE.MathUtils.lerp(wFromX, wToX, this.transitionProgress);
        const currentWZ = THREE.MathUtils.lerp(wFromZ, wToZ, this.transitionProgress);
        this.mesh.position.x = currentWX;
        this.mesh.position.z = currentWZ;
      }
    } else {
      // Stationed
      if (this.pauseTimer > 0.0) {
        this.pauseTimer -= delta;
      } else {
        this.chooseNextTarget(pxGrid, pzGrid);
      }
    }
  }

  /** Last cell the player was chased to; searched for a few seconds after losing them. */
  private lastKnownX = -1;
  private lastKnownZ = -1;
  private searchTimer = 0.0;
  private prevGridX = -1;
  private prevGridZ = -1;

  /**
   * Evaluates next target tile candidate. Everything paths around walls and
   * props (BFS), chases the player's cell, keeps searching the last place it
   * saw them for a few seconds, and otherwise patrols without backtracking.
   */
  private chooseNextTarget(pXg: number, pZg: number) {
    if (this.type === EntityType.FINGER_KING) {
      this.chooseFingerKingStep(pXg, pZg);
      return;
    }
    if (this.type === EntityType.ALIEN) {
      this.chooseAlienStep();
      return;
    }
    if (this.vigia) {
      this.chooseVigiaStep();
      return;
    }
    // The King doesn't wander the hall: he sits until something wakes him.
    if (this.type === EntityType.TOWN_KING && !this.isChasing) {
      this.pauseTimer = 0.3;
      return;
    }

    if (this.isChasing) {
      this.lastKnownX = pXg;
      this.lastKnownZ = pZg;
      this.searchTimer = 6.0;
    }

    let step: [number, number] | null = null;
    if (this.isChasing) {
      step = this.bfsFirstStep(pXg, pZg) ?? this.greedyStep(pXg, pZg);
    } else if (this.goalOverride && (this.gridX !== this.goalOverride[0] || this.gridZ !== this.goalOverride[1])) {
      step = this.bfsFirstStep(this.goalOverride[0], this.goalOverride[1]) ?? this.greedyStep(this.goalOverride[0], this.goalOverride[1]);
    } else if (this.searchTimer > 0 && this.lastKnownX >= 0) {
      if (this.gridX === this.lastKnownX && this.gridZ === this.lastKnownZ) {
        this.searchTimer = 0;
      } else {
        step = this.bfsFirstStep(this.lastKnownX, this.lastKnownZ);
      }
    }

    if (!step) {
      // Patrol: random open neighbour, preferring not to walk straight back.
      const options: [number, number][] = [];
      for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const nx = this.gridX + dx, nz = this.gridZ + dz;
        if (this.fingerCanEnter(this.gridX, this.gridZ, nx, nz)) options.push([nx, nz]);
      }
      const forward = options.filter(([x, z]) => x !== this.prevGridX || z !== this.prevGridZ);
      const pool = forward.length > 0 ? forward : options;
      if (pool.length > 0) step = pool[Math.floor(this.decisionRandom() * pool.length)];
    }

    if (step) {
      this.prevGridX = this.gridX;
      this.prevGridZ = this.gridZ;
      this.targetGridX = step[0];
      this.targetGridZ = step[1];
      this.isMoving = true;
      this.transitionProgress = 0.0;
    } else {
      this.pauseTimer = 0.5;
    }
  }

  /** Fallback when no full path exists: the open neighbour closest to (tx, tz). */
  private greedyStep(tx: number, tz: number): [number, number] | null {
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const nx = this.gridX + dx, nz = this.gridZ + dz;
      if (!this.fingerCanEnter(this.gridX, this.gridZ, nx, nz)) continue;
      const d = (nx - tx) ** 2 + (nz - tz) ** 2;
      if (d < bestD) { bestD = d; best = [nx, nz]; }
    }
    return best;
  }

  /**
   * Finger King steps by real shortest paths (BFS over the small office), so
   * walls and doors don't strand it the way the greedy step does. When not
   * chasing it still drifts towards the explorer — more often as aggression
   * rises — which is what keeps anyone from exploring at leisure. Closets are
   * off limits unless it's hunting or the one inside isn't hidden any more.
   */
  private chooseFingerKingStep(pXg: number, pZg: number) {
    const seek = this.isChasing || (!this.targetHidden && this.decisionRandom() < 0.3 + 0.5 * this.aggression);
    const step = seek ? this.bfsFirstStep(pXg, pZg) : null;
    if (step) {
      [this.targetGridX, this.targetGridZ] = step;
      this.isMoving = true;
      this.transitionProgress = 0.0;
      return;
    }

    const options: [number, number][] = [];
    for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const nx = this.gridX + dx, nz = this.gridZ + dz;
      if (this.fingerCanEnter(this.gridX, this.gridZ, nx, nz)) options.push([nx, nz]);
    }
    if (options.length > 0) {
      [this.targetGridX, this.targetGridZ] = options[Math.floor(this.decisionRandom() * options.length)];
      this.isMoving = true;
      this.transitionProgress = 0.0;
    } else {
      this.pauseTimer = 0.5;
    }
  }

  /** Whether a step from cell (fx, fz) into (x, z) is clear of walls and props. */
  private fingerCanEnter(fx: number, fz: number, x: number, z: number): boolean {
    if (x < 2 || z < 2 || x >= this.map.gridSize - 2 || z >= this.map.gridSize - 2) return false;
    if (this.leash > 0 && Math.hypot(x - this.homeGX, z - this.homeGZ) > this.leash) return false;
    // Levels 7 & 8: swimmers keep to the ocean, cave mobs to dry cave floor; the Wrangler goes through rock.
    if (this.map.deep) {
      if (!deepEntityMayEnter(this.type, x, z)) return false;
      if (this.type === EntityType.WRANGLER) return true;
    }
    if (this.map.grid[x][z] === CellType.SOLID) return false;
    if (!this.map.isWalkableForEntities(x, z)) return false;
    const cs = this.map.cellSize;
    const cx = x * cs + cs / 2, cz = z * cs + cs / 2;
    const ox = fx * cs + cs / 2, oz = fz * cs + cs / 2;
    // Props (crates, pillars, boilers) block the cell centre or the edge crossing.
    if (this.map.checkCollision(cx, cz, 0.35)) return false;
    if (this.map.checkCollision((cx + ox) / 2, (cz + oz) / 2, 0.35)) return false;
    if (!this.hunting && this.targetHidden && this.map.hideCells.has(`${x},${z}`)) return false;
    if (this.type === EntityType.ALIEN && !this.alienMayStep(fx, fz, x, z)) return false;
    // O Vigia keeps to the floor of its own part of the Poolrooms; anything else stays in Part 1.
    if (this.vigia && !this.map.vigiaMayStand(x, z, this.vigia.part)) return false;
    if (!this.vigia && this.map.networkLevel === POOLROOMS_LEVEL && this.map.poolPartAt(cx, cz) !== 1) return false;
    // Level 94: the Animations keep to the town's streets, the King to his hall.
    if (this.map.town && !townEntityMayEnter(this.type, x, z)) return false;
    return true;
  }

  /** First cell on a shortest walkable path from here to (tx, tz), or null. */
  private bfsFirstStep(tx: number, tz: number): [number, number] | null {
    const gs = this.map.gridSize;
    if (tx === this.gridX && tz === this.gridZ) return null;
    const firstStep = new Int32Array(gs * gs).fill(-1);
    const queue: number[] = [];
    const start = this.gridX * gs + this.gridZ;
    firstStep[start] = start;
    queue.push(start);
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const cx = Math.floor(cur / gs), cz = cur % gs;
      for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const nx = cx + dx, nz = cz + dz;
        if (!this.fingerCanEnter(cx, cz, nx, nz)) continue;
        const idx = nx * gs + nz;
        if (firstStep[idx] !== -1) continue;
        firstStep[idx] = cur === start ? idx : firstStep[cur];
        if (nx === tx && nz === tz) {
          const s = firstStep[idx];
          return [Math.floor(s / gs), s % gs];
        }
        queue.push(idx);
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------
  // O Alien (Level 79). Authority-only AI state, like the patrol fields
  // above: a handoff resumes from the replicated chase flag and replans.
  // ---------------------------------------------------------------------

  private alienMode: "patrol" | "chase" | "search" = "patrol";
  private alienModeTime = 0;
  /** Seconds since it last saw whoever it is chasing. */
  private alienLostTime = 0;
  /** Last reachable cell it saw its quarry in: where a chase goes once sight is lost. */
  private alienGoalX = -1;
  private alienGoalZ = -1;
  /** Patrol waypoints still to visit, each with how long it lingers there. */
  private alienRoute: { x: number; z: number; dwell: number }[] = [];
  private alienLastCabin: string | null = null;
  /** Cabin id -> seconds it won't patrol into it (someone just escaped in there). */
  private alienCabinBan = new Map<string, number>();
  /** Seconds left of the rear-up screech before a chase starts moving. */
  private alienAlertHold = 0;
  /** Seconds left of hissing at someone it can see but won't follow into a cabin. */
  private alienStareTime = 0;

  private resetAlienBrain() {
    this.alienMode = "patrol";
    this.alienModeTime = 0;
    this.alienLostTime = 0;
    this.alienGoalX = -1;
    this.alienGoalZ = -1;
    this.alienRoute = [];
    this.alienLastCabin = null;
    this.alienCabinBan?.clear();
    this.alienAlertHold = 0;
    this.alienStareTime = 0;
  }

  private setAlienMode(mode: "patrol" | "chase" | "search") {
    if (mode === this.alienMode) return;
    this.alienMode = mode;
    this.alienModeTime = 0;
    this.alienRoute = [];
  }

  /** The cabin it is in, counting the doorway threshold it is stepping over either way. */
  private alienCabin(): SpaceRect | null {
    return spaceCabinAt(this.gridX, this.gridZ) ?? (this.isMoving ? spaceCabinAt(this.targetGridX, this.targetGridZ) : null);
  }

  /**
   * Whether O Alien notices an explorer at (x, z): in its sight cone, right
   * behind it, running within earshot, or in the same cabin as it — and in
   * every case with a clear line between them (walls and shut doors block it).
   */
  public alienCanSee(x: number, z: number, state: "idle" | "walking" | "running" | "crouching"): boolean {
    const pos = this.mesh.position;
    const dx = x - pos.x, dz = z - pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > ALIEN_SIGHT_RANGE) return false;
    const cs = this.map.cellSize;
    const here = this.alienCabin();
    let aware = (!!here && here === spaceCabinAt(Math.floor(x / cs), Math.floor(z / cs)))
      || dist < ALIEN_FEEL_RANGE
      || (state === "running" && dist < ALIEN_HEAR_RANGE);
    if (!aware && dist > 0.001) {
      const facing = (dx * Math.sin(this.heading) + dz * Math.cos(this.heading)) / dist;
      aware = facing > Math.cos(ALIEN_SIGHT_HALF_ANGLE);
    }
    if (!aware) return false;
    // A door is open when either of them is close enough to have opened it.
    return spaceSightClear(pos.x, pos.z, x, z, (door) => {
      const doorX = door.gx * cs + cs / 2, doorZ = door.gz * cs + cs / 2;
      return Math.hypot(pos.x - doorX, pos.z - doorZ) < SPACE_DOOR_RANGE || Math.hypot(x - doorX, z - doorZ) < SPACE_DOOR_RANGE;
    });
  }

  /** Per-frame senses and mode changes (authority only); sets isChasing/moveSpeed like a sense() would. */
  private senseAlien(delta: number, px: number, pz: number, state: "idle" | "walking" | "running" | "crouching", pxGrid: number, pzGrid: number) {
    this.alienModeTime += delta;
    this.alienAlertHold = Math.max(0, this.alienAlertHold - delta);
    for (const [id, left] of this.alienCabinBan) {
      if (left <= delta) this.alienCabinBan.delete(id);
      else this.alienCabinBan.set(id, left - delta);
    }

    const sees = this.alienCanSee(px, pz, state);
    const theirCabin = spaceCabinAt(pxGrid, pzGrid);
    // It follows anyone anywhere, except into a cabin it isn't already in.
    const reachable = !theirCabin || theirCabin === this.alienCabin();

    if (sees && reachable) {
      if (this.alienMode === "patrol") this.alienAlertHold = 0.8;
      this.setAlienMode("chase");
      this.alienLostTime = 0;
      this.alienGoalX = pxGrid;
      this.alienGoalZ = pzGrid;
      this.alienStareTime = 0;
    } else if (sees && theirCabin) {
      // Seen, but safe behind a cabin's threshold: it gives up on that cabin.
      if (this.alienMode === "chase") this.loseAlienQuarry();
      else if (!this.alienCabinBan.has(theirCabin.id)) this.alienStareTime = 1.4;
      this.alienCabinBan.set(theirCabin.id, ALIEN_CABIN_BAN_SECONDS);
    } else if (this.alienMode === "chase") {
      this.alienLostTime += delta;
      if (this.alienLostTime > ALIEN_LOSE_SECONDS) this.loseAlienQuarry();
    } else if (this.alienMode === "search" && this.alienModeTime > ALIEN_SEARCH_SECONDS) {
      this.setAlienMode("patrol");
    }

    this.alienStareTime = Math.max(0, this.alienStareTime - delta);
    this.isChasing = this.alienMode === "chase";
    // Searching stays "calm" to the eye: it must not turn toward someone hiding nearby.
    this.isAgitated = this.alienStareTime > 0;
    this.moveSpeed = this.alienMode === "chase" ? ALIEN_CHASE_SPEED : this.alienMode === "search" ? ALIEN_SEARCH_SPEED : ALIEN_PATROL_SPEED;
    this.pose = 0;
  }

  /** The chase is over: search the corridor here, and leave alone any cabin next to where they vanished. */
  private loseAlienQuarry() {
    if (this.alienGoalX >= 0) {
      for (const [dx, dz] of [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const cabin = spaceCabinAt(this.alienGoalX + dx, this.alienGoalZ + dz);
        if (cabin) this.alienCabinBan.set(cabin.id, ALIEN_CABIN_BAN_SECONDS);
      }
    }
    this.setAlienMode("search");
  }

  /**
   * Movement rule on top of walls and props: a chase (or the search after
   * one) never steps from outside a cabin into it, and a search stays out of
   * doorways so it can't hold a hiding place's door open. On patrol it only
   * skips cabins it was recently beaten to.
   */
  private alienMayStep(fx: number, fz: number, x: number, z: number): boolean {
    const into = spaceCabinAt(x, z);
    if (!into || into === spaceCabinAt(fx, fz)) {
      return !(this.alienMode === "search" && spaceDoorAt(x, z) && !spaceDoorAt(fx, fz));
    }
    if (this.alienMode !== "patrol") return false;
    return !this.alienCabinBan.has(into.id);
  }

  private chooseAlienStep() {
    let step: [number, number] | null = null;

    if (this.alienStareTime > 0 || this.alienAlertHold > 0) {
      this.pauseTimer = Math.max(this.alienStareTime, this.alienAlertHold);
      return;
    }

    if (this.alienMode === "chase") {
      if (this.gridX === this.alienGoalX && this.gridZ === this.alienGoalZ) {
        // Got where it last saw them and they aren't here: look around.
        if (this.alienLostTime > 0) this.loseAlienQuarry();
      } else if (this.alienGoalX >= 0) {
        step = this.bfsFirstStep(this.alienGoalX, this.alienGoalZ) ?? this.greedyStep(this.alienGoalX, this.alienGoalZ);
      }
    } else if (this.alienMode === "search") {
      // Prowls the nearby corridor in short, hesitant moves.
      step = this.randomOpenNeighbour();
      this.pauseTimer = 0.4 + this.decisionRandom() * 0.9;
      if (step) this.startStep(step);
      return;
    } else {
      step = this.nextAlienPatrolStep();
      if (!step) return; // lingering at a waypoint (pauseTimer is set)
    }

    if (step) this.startStep(step);
    else this.pauseTimer = 0.4;
  }

  private startStep(step: [number, number]) {
    this.prevGridX = this.gridX;
    this.prevGridZ = this.gridZ;
    this.targetGridX = step[0];
    this.targetGridZ = step[1];
    this.isMoving = true;
    this.transitionProgress = 0.0;
  }

  /** A random open neighbour, preferring not to walk straight back. */
  private randomOpenNeighbour(): [number, number] | null {
    const options: [number, number][] = [];
    for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const nx = this.gridX + dx, nz = this.gridZ + dz;
      if (this.fingerCanEnter(this.gridX, this.gridZ, nx, nz)) options.push([nx, nz]);
    }
    const forward = options.filter(([x, z]) => x !== this.prevGridX || z !== this.prevGridZ);
    const pool = forward.length > 0 ? forward : options;
    return pool.length > 0 ? pool[Math.floor(this.decisionRandom() * pool.length)] : null;
  }

  /**
   * Walks its own route: corridor junctions and cabins chosen at random (never
   * from where anyone is), lingering at each stop. Null while it lingers.
   */
  private nextAlienPatrolStep(): [number, number] | null {
    for (let tries = 0; tries < 4; tries++) {
      if (this.alienRoute.length === 0) this.planAlienPatrol();
      const stop = this.alienRoute[0];
      if (!stop) break;
      if (this.gridX === stop.x && this.gridZ === stop.z) {
        this.alienRoute.shift();
        this.pauseTimer = stop.dwell;
        return null;
      }
      const step = this.bfsFirstStep(stop.x, stop.z);
      if (step) return step;
      this.alienRoute.shift(); // unreachable right now (a banned cabin in the way): next stop
    }
    this.pauseTimer = 0.6;
    return null;
  }

  private planAlienPatrol() {
    const rand = () => this.decisionRandom();
    const cabins = SPACE_RECTS.filter((r) => r.kind !== "corridor" && r.id !== this.alienLastCabin && !this.alienCabinBan.has(r.id));
    if (cabins.length > 0 && rand() < 0.45) {
      // Look into a cabin: a few spots inside it, a pause at each.
      const cabin = cabins[Math.floor(rand() * cabins.length)];
      this.alienLastCabin = cabin.id;
      const spots = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < spots; i++) {
        for (let tries = 0; tries < 6; tries++) {
          const x = cabin.x1 + Math.floor(rand() * (cabin.x2 - cabin.x1 + 1));
          const z = cabin.z1 + Math.floor(rand() * (cabin.z2 - cabin.z1 + 1));
          if (!this.fingerCanEnter(x, z, x, z)) continue; // a prop stands there
          this.alienRoute.push({ x, z, dwell: 1.5 + rand() * 2.5 });
          break;
        }
      }
      if (this.alienRoute.length > 0) return;
    }
    // Otherwise somewhere along the corridors, never just next door.
    const far = SPACE_PATROL_POINTS.filter(([x, z]) => Math.abs(x - this.gridX) + Math.abs(z - this.gridZ) >= 5);
    const pool = far.length > 0 ? far : SPACE_PATROL_POINTS;
    const [x, z] = pool[Math.floor(rand() * pool.length)];
    this.alienRoute.push({ x, z, dwell: 0.5 + rand() * 2 });
  }

  // ---------------------------------------------------------------------
  // O Vigia (the Poolrooms). Its mind lives in mobs/vigiaBrain.ts; this is
  // the glue: what it knows of itself, and walking where the mind decides.
  // ---------------------------------------------------------------------

  private setupVigiaBrain() {
    this.vigia = null;
    this.scriptedHeading = null;
    if (this.type !== EntityType.VIGIA || this.map.networkLevel !== POOLROOMS_LEVEL) return;
    const cs = this.map.cellSize;
    const part = this.map.poolPartAt((this.gridX + 0.5) * cs, (this.gridZ + 0.5) * cs);
    // It keeps Parts 2 and 3 only; anywhere else it falls back to its plain sense().
    if (part === 2 || part === 3) this.vigia = new VigiaBrain(part, this.map, () => this.decisionRandom());
  }

  /** The part of the Poolrooms this Vigia lives in (0 for any other mob). */
  public get vigiaPart(): number { return this.vigia?.part ?? 0; }

  private vigiaSelf(): VigiaSelf {
    const pos = this.mesh.position;
    return { gx: this.gridX, gz: this.gridZ, x: pos.x, z: pos.z, floorY: this.map.standHeightAt(pos.x, pos.z), moving: this.isMoving };
  }

  /** Whether this Vigia can see `t` right now (GameEngine picks its quarry with it). */
  public vigiaSees(t: VigiaTarget): boolean {
    return !!this.vigia && this.vigia.sees(this.vigiaSelf(), t);
  }

  private senseVigia(delta: number, px: number, pz: number, state: "idle" | "walking" | "running" | "crouching", flashlight?: boolean) {
    const brain = this.vigia!;
    const target = this.vigiaTarget ?? {
      x: px, z: pz, eyeY: this.map.getFloorHeightAt(px, pz) + 1.33, state, crouched: state === "crouching", submerged: false, flashlight: !!flashlight,
    };
    brain.think(delta, this.vigiaSelf(), target, this.map.noiseBus, this.map.noiseBus?.now ?? 0);
    this.isChasing = brain.chasing;
    this.isAgitated = brain.agitated;
    this.pose = brain.pose;
    this.scriptedHeading = brain.facing;
    this.moveSpeed = brain.speed;
    // Once it has you it doesn't finish a pause first.
    if (brain.chasing) this.pauseTimer = Math.min(this.pauseTimer, 0.05);
  }

  private chooseVigiaStep() {
    const brain = this.vigia!;
    const goal = brain.nextGoal(this.vigiaSelf());
    if (!goal) {
      // Standing (listening, looking round, rising to the chase): re-decide soon.
      this.pauseTimer = Math.max(0.1, Math.min(brain.hold, 0.4));
      return;
    }
    const step = this.bfsFirstStep(goal[0], goal[1]);
    if (step) {
      this.startStep(step);
    } else {
      // Somewhere it can't get to from here: forget it and decide again.
      brain.goalX = brain.goalZ = -1;
      this.pauseTimer = 0.4;
    }
  }

  /** Puts the entity on a specific cell instantly (Level G ambushes). */
  public teleportTo(gx: number, gz: number) {
    this.gridX = gx;
    this.gridZ = gz;
    this.targetGridX = gx;
    this.targetGridZ = gz;
    this.isMoving = false;
    this.transitionProgress = 0.0;
    this.pauseTimer = 0.4;
    this.syncWorldPosition();
  }

  /**
   * Resets the entity's position to a distant grid cell
   */
  public relocateFarAway(playerGridX: number, playerGridZ: number) {
    const size = this.map.gridSize;
    let candidates: [number, number][] = [];

    // O Vigia only ever goes back to the far end of its own rounds.
    const brain = this.vigia;
    if (brain) {
      const spots = POOL_PATROL[brain.part].filter(([x, z]) => this.map.vigiaMayStand(x, z, brain.part));
      spots.sort((a, b) => Math.hypot(b[0] - playerGridX, b[1] - playerGridZ) - Math.hypot(a[0] - playerGridX, a[1] - playerGridZ));
      const [x, z] = spots[0] ?? [this.gridX, this.gridZ];
      this.teleportTo(x, z);
      this.isAgitated = false;
      this.isChasing = false;
      brain.reset();
      this.updateVisualState();
      return;
    }

    // Search cells in quadrants opposite/far from player
    for (let x = 3; x < size - 3; x++) {
      for (let z = 3; z < size - 3; z++) {
        // Not solid
        if (this.map.grid[x][z] !== CellType.SOLID) {
          const dx = x - playerGridX;
          const dz = z - playerGridZ;
          const dist = Math.sqrt(dx * dx + dz * dz);
          // Half the map on small levels (Level G is only 18 cells across).
          const keepsToPart1 = this.map.networkLevel !== POOLROOMS_LEVEL || this.map.poolPartAt((x + 0.5) * this.map.cellSize, (z + 0.5) * this.map.cellSize) === 1;
          if (dist > Math.min(18, size * 0.5) && keepsToPart1 && this.map.isWalkableForEntities(x, z)) {
            candidates.push([x, z]);
          }
        }
      }
    }

    if (candidates.length > 0) {
      const select = candidates[Math.floor(this.decisionRandom() * candidates.length)];
      this.gridX = select[0];
      this.gridZ = select[1];
      this.targetGridX = select[0];
      this.targetGridZ = select[1];
      this.isMoving = false;
      this.isAgitated = false;
      this.isChasing = false;
      this.resetAlienBrain();
      this.resetBaseSpeed();
      this.syncWorldPosition();
      this.updateVisualState();
      console.log(`[Entity ${this.type}] Relocated safely to far cell (${this.gridX}, ${this.gridZ})`);
    } else {
      // Fallback
      this.gridX = size - 4;
      this.gridZ = size - 4;
      this.targetGridX = size - 4;
      this.targetGridZ = size - 4;
      this.isMoving = false;
      this.isAgitated = false;
      this.isChasing = false;
      this.resetAlienBrain();
      this.resetBaseSpeed();
      this.syncWorldPosition();
      this.updateVisualState();
    }
  }

  /**
   * Safely disposes materials & textures
   */
  public destroy(scene: THREE.Scene) {
    this.returnToPool(scene);
  }

  /**
   * Builds a standalone copy of a monster's body — no AI, no map, not pooled —
   * for the lobby's SKIN cheat, where a player wears a monster's body instead
   * of the hazmat suit. `Object.create` skips the constructor (which needs a
   * live ProceduralMap just to place itself); MobDefinition.build() only
   * touches the class-wide geometry/material caches (via buildCtx) and a
   * couple of per-instance fields, so a bare `tintMaterials` array is the
   * only state they need.
   *
   * Every geometry (and most materials) build() uses come from the
   * `sgeo`/`smat` class-wide caches — the same buffers live AI monsters of
   * that type are using right now — so the returned group must never be
   * disposed via a blind mesh traversal. `name` flags it for a caller doing
   * that (see GameEngine.removeRemotePlayer); `userData.tintMaterials` holds
   * the handful of genuinely per-instance materials (Duller, Skin-Stealer)
   * that *do* need disposing when a skinned player leaves.
   */
  public static buildSkinMesh(type: SkinBodyChoice): THREE.Group {
    // The two NPC looks build their own rig entirely outside MOB_DEFS, and
    // have no per-frame animation (animateSkinBody no-ops without a `rig`
    // in userData) — they just stand however they're posed.
    if (type === "OFFICE_WORKER") return OfficeWorker.buildSkinBody("senior");
    if (type === "PARTYGOER") {
      const body = new THREE.Group();
      body.add(funPartygoer(scratchKit(), { pose: "stand" }).object);
      body.name = "monsterSkinBody";
      body.userData.partygoer = true;
      return body;
    }
    const proto = Object.create(WanderingEntity.prototype) as WanderingEntity;
    proto.tintMaterials = [];
    proto.type = type;
    const group = new THREE.Group();
    const ctx = proto.buildCtx(group);
    MOB_DEFS[type].build(ctx);
    attachCreatureAsset(group, type);
    group.name = "monsterSkinBody";
    group.userData.tintMaterials = proto.tintMaterials;
    group.userData.rig = { type, joints: ctx.joints, phase: 0, time: 0, move: 0, run: 0 };
    return group;
  }

  /**
   * Animates a SKIN-cheat body (see buildSkinMesh) worn by a player avatar,
   * with the same rig animation the monster itself uses.
   * `speed`: the avatar's ground speed (m/s).
   */
  public static animateSkinBody(body: THREE.Group, delta: number, speed: number, running: boolean) {
    if (body.userData.partygoer) {
      const pg = body.children[0];
      if (pg) funAnimatePartygoer(pg, delta, speed);
      return;
    }
    if (body.userData.officeRig) {
      OfficeWorker.animateSkinBody(body, delta, speed, running);
      return;
    }
    const rig = body.userData.rig as { type: EntityType; joints: MobJoints; phase: number; time: number; move: number; run: number; anchorY?: number } | undefined;
    if (!rig) return;
    const def = MOB_DEFS[rig.type];
    const moving = speed > 0.3;
    rig.time += delta;
    rig.move = THREE.MathUtils.damp(rig.move, moving ? 1 : 0, 8, delta);
    rig.run = THREE.MathUtils.damp(rig.run, moving && running ? 1 : 0, 5, delta);
    rig.phase += (speed / def.strideLength) * Math.PI * 2 * delta;
    // The avatar sets the body's anchor height once (skinAnchorY); animate()
    // bounces it relative to 0, so remember the anchor and add it back.
    rig.anchorY ??= body.position.y;
    body.position.y = 0;
    body.rotation.set(0, 0, 0);
    def.animate({
      joints: rig.joints, body, time: rig.time, delta, phase: rig.phase,
      move: rig.move, run: rig.run, observe: 0, look: 0, lookYaw: 0, lookPitch: 0,
      agitated: false, chasing: running, ...NO_SCRIPTED_POSE,
    });
    body.position.y += rig.anchorY;
    updateCreatureAsset(body);
  }

  /** Height above the floor the type's body is centred at — mirrors syncWorldPosition's `ey`. */
  public static skinAnchorY(type: SkinBodyChoice): number {
    // Both NPC bodies are built floor-anchored (feet at y=0), unlike the
    // monster rigs, which are centred around baseHeight.
    if (type === "OFFICE_WORKER" || type === "PARTYGOER") return 0;
    return MOB_DEFS[type].baseHeight;
  }

  /**
   * Retrieves an entity from the static pool or instantiates a new one if empty
   */
  public static getOrCreate(map: ProceduralMap, startX: number, startZ: number, type: EntityType, scene: THREE.Scene): WanderingEntity {
    if (!this.entityPool.has(type)) {
      this.entityPool.set(type, []);
    }
    const poolList = this.entityPool.get(type)!;
    if (poolList.length > 0) {
      const entity = poolList.pop()!;
      entity.resetForReuse(map, startX, startZ);
      scene.add(entity.mesh);
      return entity;
    } else {
      const entity = new WanderingEntity(map, startX, startZ, type);
      scene.add(entity.mesh);
      return entity;
    }
  }

  /**
   * Releases this instance back to the object pool instead of destroying it
   */
  public returnToPool(scene: THREE.Scene) {
    scene.remove(this.mesh);
    if (this.bodyRoot) releaseCreatureAsset(this.bodyRoot);
    // Reset temporary runtime fields
    this.transitionProgress = 0.0;
    this.isMoving = false;
    this.pauseTimer = 0.0;
    this.bobTime = 0.0;
    this.glitchTimer = 0.0;
    this.isAgitated = false;
    this.speechBubbleTimer = 0.0;
    this.currentSpeechText = "";
    this.speechChangeTimer = 0.0;
    this.intimidatedTimer = 0.0;
    this.chaseTargetX = 0;
    this.chaseTargetZ = 0;
    this.isChasing = false;
    this.swimY = null;
    this.targetY = 1.6;
    this.goalOverride = null;
    this.calmTimer = 0;
    this.homeGX = this.homeGZ = -1;
    this.leash = 0;
    this.mesh.visible = true;
    this.resetBodyAnimation();
    // A pooled entity is dormant until resetForReuse() assigns its next map.
    // Keeping this link retains an entire cleared level after a transition.
    this.map = undefined!;

    if (!WanderingEntity.entityPool.has(this.type)) {
      WanderingEntity.entityPool.set(this.type, []);
    }
    WanderingEntity.entityPool.get(this.type)!.push(this);
  }

  /**
   * Resets the entity logic with a new map reference and coordinates
   */
  public resetForReuse(map: ProceduralMap, startX: number, startZ: number) {
    this.map = map;
    // A level may have hidden it before it was pooled (the Terror Hotel hides its mobs).
    this.mesh.visible = true;
    this.gridX = startX;
    this.gridZ = startZ;
    this.targetGridX = startX;
    this.targetGridZ = startZ;
    this.transitionProgress = 0.0;
    this.isMoving = false;
    this.pauseTimer = 0.0;
    this.bobTime = 0.0;
    this.glitchTimer = 0.0;
    this.isAgitated = false;
    this.speechBubbleTimer = 0.0;
    this.currentSpeechText = "";
    this.speechChangeTimer = 0.0;
    this.intimidatedTimer = 0.0;
    this.chaseTargetX = 0;
    this.chaseTargetZ = 0;
    this.isChasing = false;
    this.resetBodyAnimation();
    this.lastKnownX = -1;
    this.lastKnownZ = -1;
    this.searchTimer = 0.0;
    this.prevGridX = -1;
    this.prevGridZ = -1;
    this.resetAlienBrain();
    this.setupVigiaBrain();

    this.resetBaseSpeed();
    this.syncWorldPosition();
    if (this.bodyRoot) attachCreatureAsset(this.bodyRoot, this.type);
    // Forced: a reused entity must repaint immediately, not wait out the
    // coalescing window with the previous occupant's label on screen.
    this.updateVisualState();
  }

  /**
   * Clears the entire object pool to free GPU resources when the game engine
   * is disposed. Most geometries/materials are shared class-wide (sgeo/smat)
   * and freed once via disposeSharedAssets() below — per entity, only the
   * per-instance tint materials and the speech-bubble canvas texture are
   * actually unique to it.
   */
  public static clearPool() {
    this.entityPool.forEach((list) => {
      list.forEach((entity) => {
        if (entity.bodyRoot) releaseCreatureAsset(entity.bodyRoot);
        entity.tintMaterials.forEach((m) => m.dispose());
        entity.tintMaterials = [];
        if (entity.speechTexture) entity.speechTexture.dispose();
      });
    });
    this.entityPool.clear();
    WanderingEntity.disposeSharedAssets();
  }
}

/** Wraps an angle into (-PI, PI]. */
function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
