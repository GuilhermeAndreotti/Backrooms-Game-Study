/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * What every surface in the game is made of, as physical properties.
 *
 * A material's colour, artwork and glow stay where they were authored (a level's
 * palette is art direction); what it is *made of* comes from here. Metalness is
 * 0 for everything that isn't bare metal, roughness is kept inside the range the
 * real material has, and the fine relief is a tiling height pattern
 * (patterns.ts) sized in metres.
 */

import type { PatternId } from "./patterns";

export interface SurfaceProps {
  /** Fine relief: which height pattern, metres per repeat, and slope strength. */
  pattern: PatternId;
  size: number;
  normal: number;
  /** Allowed roughness: the authored value is clamped into it. */
  roughness: [number, number];
  /** How much roughness swings with the pattern (0..1). */
  roughnessVar: number;
  /** Bare metal is 1, everything else 0. In between only for mixes, e.g. rust over steel. */
  metalness: number;
  /** Bare metal showing through the paint where it has chipped (0..1). */
  wear?: number;
  /** Orange, saturated texels of the colour map are rust: rough and non-metallic. */
  rusts?: boolean;
  /** Index of refraction: sets how much a dielectric reflects head-on. */
  ior: number;
  /** Occlusion inside the pattern's pits, and how much they darken the base colour. */
  ao: number;
  albedoVar: number;
  /** Relief read from the material's own tiled colour map (grout, planks, bricks), as a bump scale. */
  mapRelief?: number;
  /** Depth in metres of that relief for parallax (ultra). */
  parallax?: number;
  /** Subsurface scattering: colour of the light that bleeds through, and how much. */
  scatter?: { color: number; strength: number };
  /** Fraction of light refracted through instead of scattered (ultra), and how thick the body is in metres. */
  transmission?: { amount: number; thickness: number };
}

const define = <K extends string>(t: Record<K, SurfaceProps>) => t;

export const SURFACES = define({
  // --- Organic ---
  wood: { pattern: "wood", size: 0.55, normal: 0.5, roughness: [0.55, 0.95], roughnessVar: 0.3, metalness: 0, ior: 1.5, ao: 0.4, albedoVar: 0.28, mapRelief: 0.8, parallax: 0.004 },
  varnishedWood: { pattern: "wood", size: 0.55, normal: 0.14, roughness: [0.25, 0.5], roughnessVar: 0.25, metalness: 0, ior: 1.52, ao: 0.2, albedoVar: 0.25, mapRelief: 0.4 },
  leather: { pattern: "leather", size: 0.16, normal: 0.55, roughness: [0.4, 0.75], roughnessVar: 0.35, metalness: 0, ior: 1.5, ao: 0.4, albedoVar: 0.15 },
  skin: { pattern: "skin", size: 0.07, normal: 0.3, roughness: [0.4, 0.65], roughnessVar: 0.3, metalness: 0, ior: 1.4, ao: 0.25, albedoVar: 0.08, scatter: { color: 0xff5a38, strength: 0.55 } },
  hair: { pattern: "brushed", size: 0.06, normal: 0.6, roughness: [0.5, 0.95], roughnessVar: 0.3, metalness: 0, ior: 1.55, ao: 0.4, albedoVar: 0.25 },
  eye: { pattern: "smooth", size: 0.2, normal: 0, roughness: [0.05, 0.16], roughnessVar: 0, metalness: 0, ior: 1.38, ao: 0, albedoVar: 0 },
  bone: { pattern: "pitted", size: 0.25, normal: 0.25, roughness: [0.4, 0.75], roughnessVar: 0.3, metalness: 0, ior: 1.55, ao: 0.4, albedoVar: 0.15, scatter: { color: 0xffd9a0, strength: 0.2 } },
  foliage: { pattern: "leaf", size: 0.35, normal: 0.4, roughness: [0.45, 0.9], roughnessVar: 0.3, metalness: 0, ior: 1.45, ao: 0.35, albedoVar: 0.25, scatter: { color: 0xa8e040, strength: 0.6 } },
  grass: { pattern: "pile", size: 0.9, normal: 0.7, roughness: [0.8, 1], roughnessVar: 0.1, metalness: 0, ior: 1.45, ao: 0.5, albedoVar: 0.35 },
  wax: { pattern: "peel", size: 0.3, normal: 0.12, roughness: [0.3, 0.6], roughnessVar: 0.2, metalness: 0, ior: 1.44, ao: 0.1, albedoVar: 0.05, scatter: { color: 0xffc890, strength: 0.5 } },
  food: { pattern: "pitted", size: 0.18, normal: 0.4, roughness: [0.45, 0.85], roughnessVar: 0.3, metalness: 0, ior: 1.45, ao: 0.4, albedoVar: 0.15, scatter: { color: 0xffc890, strength: 0.3 } },

  // --- Cloth and paper ---
  fabric: { pattern: "weave", size: 0.05, normal: 0.55, roughness: [0.8, 1], roughnessVar: 0.1, metalness: 0, ior: 1.46, ao: 0.45, albedoVar: 0.22, mapRelief: 0.6 },
  carpet: { pattern: "pile", size: 0.3, normal: 0.9, roughness: [0.9, 1], roughnessVar: 0.08, metalness: 0, ior: 1.46, ao: 0.6, albedoVar: 0.3, mapRelief: 0.2 },
  paper: { pattern: "paper", size: 0.2, normal: 0.14, roughness: [0.8, 0.98], roughnessVar: 0.08, metalness: 0, ior: 1.47, ao: 0.1, albedoVar: 0.06 },
  cardboard: { pattern: "corrugated", size: 0.12, normal: 0.3, roughness: [0.85, 1], roughnessVar: 0.08, metalness: 0, ior: 1.47, ao: 0.2, albedoVar: 0.12, mapRelief: 0.6 },
  wallpaper: { pattern: "paper", size: 0.35, normal: 0.22, roughness: [0.75, 0.95], roughnessVar: 0.12, metalness: 0, ior: 1.47, ao: 0.15, albedoVar: 0.07, mapRelief: 0.2 },

  // --- Mineral ---
  stone: { pattern: "stone", size: 1.1, normal: 1.0, roughness: [0.75, 1], roughnessVar: 0.2, metalness: 0, ior: 1.55, ao: 0.6, albedoVar: 0.25, mapRelief: 1.0, parallax: 0.012 },
  wetStone: { pattern: "stone", size: 1.1, normal: 0.7, roughness: [0.2, 0.5], roughnessVar: 0.6, metalness: 0, ior: 1.5, ao: 0.6, albedoVar: 0.25 },
  sand: { pattern: "stone", size: 0.45, normal: 0.4, roughness: [0.9, 1], roughnessVar: 0.08, metalness: 0, ior: 1.54, ao: 0.4, albedoVar: 0.2 },
  concrete: { pattern: "pitted", size: 0.8, normal: 0.5, roughness: [0.65, 0.98], roughnessVar: 0.25, metalness: 0, ior: 1.54, ao: 0.45, albedoVar: 0.15, mapRelief: 0.9, parallax: 0.006 },
  brick: { pattern: "pitted", size: 0.5, normal: 0.7, roughness: [0.8, 0.98], roughnessVar: 0.15, metalness: 0, ior: 1.54, ao: 0.5, albedoVar: 0.18, mapRelief: 1.2, parallax: 0.014 },
  plaster: { pattern: "peel", size: 0.5, normal: 0.3, roughness: [0.75, 0.95], roughnessVar: 0.15, metalness: 0, ior: 1.52, ao: 0.2, albedoVar: 0.07, mapRelief: 0.8, parallax: 0.004 },
  ceramic: { pattern: "smooth", size: 0.6, normal: 0.05, roughness: [0.08, 0.35], roughnessVar: 0.25, metalness: 0, ior: 1.6, ao: 0.1, albedoVar: 0.03, mapRelief: 0.8, parallax: 0.004 },
  crystal: { pattern: "scratched", size: 0.4, normal: 0.1, roughness: [0.03, 0.15], roughnessVar: 0.3, metalness: 0, ior: 1.9, ao: 0, albedoVar: 0.05, transmission: { amount: 0.6, thickness: 0.06 } },

  // --- Metal ---
  metal: { pattern: "brushed", size: 0.5, normal: 0.16, roughness: [0.25, 0.6], roughnessVar: 0.5, metalness: 1, ior: 1.5, ao: 0.2, albedoVar: 0.12, mapRelief: 0.6 },
  polishedMetal: { pattern: "scratched", size: 0.35, normal: 0.07, roughness: [0.12, 0.35], roughnessVar: 0.6, metalness: 1, ior: 1.5, ao: 0.05, albedoVar: 0.05 },
  darkMetal: { pattern: "pitted", size: 0.45, normal: 0.25, roughness: [0.4, 0.75], roughnessVar: 0.4, metalness: 0.7, ior: 1.5, ao: 0.3, albedoVar: 0.15 },
  rustedMetal: { pattern: "pitted", size: 0.5, normal: 0.6, roughness: [0.45, 0.85], roughnessVar: 0.45, metalness: 0.85, rusts: true, ior: 1.6, ao: 0.5, albedoVar: 0.25, mapRelief: 1.0, parallax: 0.004 },
  paintedMetal: { pattern: "peel", size: 0.45, normal: 0.2, roughness: [0.3, 0.65], roughnessVar: 0.3, metalness: 0, wear: 0.8, ior: 1.52, ao: 0.15, albedoVar: 0.08, mapRelief: 0.5 },
  carPaint: { pattern: "peel", size: 0.25, normal: 0.05, roughness: [0.12, 0.3], roughnessVar: 0.3, metalness: 0, wear: 0.15, ior: 1.7, ao: 0.05, albedoVar: 0.04 },
  foil: { pattern: "crumpled", size: 0.2, normal: 0.6, roughness: [0.18, 0.35], roughnessVar: 0.3, metalness: 1, ior: 1.5, ao: 0.2, albedoVar: 0.06 },

  // --- Synthetic ---
  plastic: { pattern: "peel", size: 0.2, normal: 0.12, roughness: [0.3, 0.65], roughnessVar: 0.25, metalness: 0, ior: 1.48, ao: 0.1, albedoVar: 0.05 },
  glossPlastic: { pattern: "scratched", size: 0.5, normal: 0.05, roughness: [0.12, 0.35], roughnessVar: 0.4, metalness: 0, ior: 1.5, ao: 0, albedoVar: 0.02 },
  rubber: { pattern: "peel", size: 0.12, normal: 0.3, roughness: [0.65, 0.95], roughnessVar: 0.15, metalness: 0, ior: 1.52, ao: 0.25, albedoVar: 0.12 },
  balloon: { pattern: "smooth", size: 0.4, normal: 0.03, roughness: [0.18, 0.35], roughnessVar: 0.2, metalness: 0, ior: 1.52, ao: 0, albedoVar: 0.02, scatter: { color: 0xffffff, strength: 0.35 } },
  paint: { pattern: "peel", size: 0.4, normal: 0.18, roughness: [0.5, 0.85], roughnessVar: 0.2, metalness: 0, ior: 1.5, ao: 0.15, albedoVar: 0.06 },

  // --- Transparent ---
  glass: { pattern: "scratched", size: 0.9, normal: 0.012, roughness: [0.02, 0.1], roughnessVar: 0.6, metalness: 0, ior: 1.52, ao: 0, albedoVar: 0, transmission: { amount: 0.92, thickness: 0.02 } },
  screen: { pattern: "smooth", size: 0.5, normal: 0, roughness: [0.06, 0.25], roughnessVar: 0.4, metalness: 0, ior: 1.52, ao: 0, albedoVar: 0 },
  liquid: { pattern: "smooth", size: 1.5, normal: 0.05, roughness: [0.02, 0.1], roughnessVar: 0, metalness: 0, ior: 1.33, ao: 0, albedoVar: 0 },
});

export type SurfaceId = keyof typeof SURFACES;

/**
 * Surface of a material shared through a map's kit, from its key: the keys say
 * what the thing is ("shelf_frame", "sp_mattress"). First match wins. Anything
 * that matches nothing gets `fallback`; colour is never used to guess.
 */
const BY_KEY: [RegExp, SurfaceId][] = [
  [/glass(?!_?off)|window_pane|bottle|_jug$|lens/, "glass"],
  [/water|puddle|_wet$|_tar$|juice|soda|blood/, "liquid"],
  [/screen|crt|monitor/, "screen"],
  [/crystal|jewel/, "crystal"],
  [/balloon/, "balloon"],
  [/tyre|tire|rubber|hose|cable|wire|gasket/, "rubber"],
  [/car_\w*(body|paint)|garage_car_/, "carPaint"],
  [/shiny|chrome|gold|brass|polish|trophy|crown|_bell/, "polishedMetal"],
  [/rust|iron|corrod/, "rustedMetal"],
  [/copper|steel|metal|pipe|rail|chain|grate|grill|vent|duct|leg|hinge|bolt|knob|handle|faucet|drain|plate$|switch_plate|spring/, "metal"],
  [/shutter|locker|cabinet|fridge|drum|barrel|kiosk|valve|wheel|lever|scaffold|door_?(frame|leaf)|_frame|_leaf|housing|_case|machine|panel|rack|server|scope|hazard|trim|deep_door|barrier|boiler|crate_iron/, "paintedMetal"],
  [/leather|sofa|couch/, "leather"],
  [/carpet|rug|_mat$|doormat/, "carpet"],
  [/fabric|cloth|curtain|mattress|sheet|pillow|cushion|chair|seat|blanket|towel|tent|flag|banner|robe|umbrella|streamer|bunting|rope|bed|linen|plush|felt|shirt|velvet/, "fabric"],
  [/cardboard|carton|_box$|boxes/, "cardboard"],
  [/paper|poster|note|book|newspaper|photo|sign|map|label|calendar|card|sticker|napkin|confetti|clue|hat|gift|chart|board_?text/, "paper"],
  [/bark|wood|plank|desk|table|shelf|board|door|crate|pallet|parquet|bench|stool|broom|counter|furniture|fence|log|beam|oak|pine|walnut|cork|straw/, "wood"],
  [/leaf|leaves|plant|foliage|bush|tree|kelp|fern|hedge|flower|petal|stem|moss|weed/, "foliage"],
  [/grass|lawn/, "grass"],
  [/candle|wax|egg_sac|soap/, "wax"],
  [/cake|pizza|food|frosting|donut|candy|bread|snack|apple|fruit|cream|icing|popcorn|cookie|cheese|chip|hotdog/, "food"],
  [/bone|skull|teeth/, "bone"],
  [/sand|seabed|dirt|soil/, "sand"],
  [/wet_rock/, "wetStone"],
  [/rock|stone|marble|cave|gravel|cobble|slab/, "stone"],
  [/brick|chimney/, "brick"],
  [/concrete|cement|asphalt|road|kerb|curb|sidewalk|column|pillar|street|pavement|ramp|patio|foundation/, "concrete"],
  [/tile|porcelain|ceramic|toilet|sink|bath|mug|cup|dish|plate|coping|vase|slide/, "ceramic"],
  [/wallpaper|damask|_wall/, "wallpaper"],
  [/plaster|ceiling|stucco|facade|house|roof|partition|siding/, "plaster"],
  [/skin|face|hand/, "skin"],
  [/plastic|keyboard|mouse|phone|toy|lane|float|mic|speaker|cone|bin|bucket|cooler|straw_|led|button|cup_/, "plastic"],
  [/paint|white|stripe|line/, "paint"],
];

/** Keys whose name alone would mislead the rules above. */
const EXACT: Record<string, SurfaceId> = {
  gold: "polishedMetal", pool_valve_plaque_mat: "ceramic", meg_chair: "plastic", meg_desk: "paintedMetal",
  level3_partition: "paintedMetal", toxic_water_floor: "concrete", water_floor: "concrete", ramp_lip_mat: "paint",
  exit_party_leaf: "wood", exit_party_frame: "wood", garage_car_tyre: "rubber", garage_car_lamp: "glossPlastic",
  crate_panel: "darkMetal", shelf_frame: "metal", shelf_board: "wood", scaffold_pole: "paintedMetal",
  pw_float_mat: "plastic", pw_umbrella_mat: "fabric", pw_wheel_mat: "paintedMetal", pw_drain_mat: "darkMetal",
  pw_lane_plate: "plastic", sp_wall: "paintedMetal", sp_floor: "paintedMetal", sp_ceil: "paintedMetal", sp_dark: "darkMetal",
  sp_crate: "plastic", sp_core: "glass", hotel_tex_plate: "metal", hotel_tex_grate: "metal", tf_ballmat: "rubber",
  deep2_iron: "darkMetal", deep2_valve: "paintedMetal", plain_tube_off: "glass", fun_glass: "glass",
};

export function surfaceForKey(key: string, fallback: SurfaceId): SurfaceId {
  return EXACT[key] ?? BY_KEY.find(([rule]) => rule.test(key))?.[1] ?? fallback;
}
