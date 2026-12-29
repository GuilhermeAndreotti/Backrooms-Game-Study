/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Turns a MeshStandardMaterial into a physically coherent surface: `pbr()`
 * applies the properties in surfaces.ts and injects the shader that reads its
 * detail pattern. Works on any mesh, with or without useful UVs: the pattern
 * is projected along the object's own axes at real-world size (or in world
 * space for walls and floors, so neighbouring cells line up).
 *
 * Plain rasterisation throughout: direct lights plus the prefiltered room
 * environment (Environment.ts). Nothing here traces rays.
 *
 * Cost follows the graphics preset (`QualityProfile.pbr`):
 *   0  constants only — no texture, no extra shader code
 *   1  one projection: normal, roughness, occlusion, reflectance, scattering
 *   2  three blended projections (no seams on curved meshes)
 *   3  + parallax on tiled surfaces, and glass and water that refract
 *
 * It composes with shaders that already patch the same material (weathering,
 * caustics, stone): theirs runs first, this one wraps it.
 */

import * as THREE from "three";
import type { QualityProfile } from "../Quality";
import { disposePatterns, patternMean, patternTexture } from "./patterns";
import { SURFACES, surfaceForKey, type SurfaceId, type SurfaceProps } from "./surfaces";

export interface PbrOptions {
  /** Project the detail in world space: for static surfaces built out of cells. */
  world?: boolean;
  /** Overrides the surface's own refraction (ultra). */
  transmission?: SurfaceProps["transmission"];
}

type Compile = THREE.Material["onBeforeCompile"];

interface Dressed {
  surface: SurfaceId;
  opts: PbrOptions;
  metalness: number;
  opacity: number;
  color: THREE.Color;
  base: Compile | null;
  baseKey: string;
}

let tier = 2;
let environment = true;
const dressed = new WeakMap<THREE.Material, Dressed>();
/** Every dressed material, so a preset change reaches the ones not in the scene right now. Weak: props are dropped without dispose(). */
const live = new Set<WeakRef<THREE.MeshStandardMaterial>>();

const WHITE = new THREE.Color(1, 1, 1);
const NO_COMPILE = THREE.Material.prototype.onBeforeCompile;

/** Applies a graphics preset to every material, existing and future. */
export function setPbrQuality(profile: QualityProfile) {
  if (tier === profile.pbr && environment === profile.environment) return;
  tier = profile.pbr;
  environment = profile.environment;
  for (const ref of live) {
    const m = ref.deref();
    if (m) sync(m);
    else live.delete(ref);
  }
}

export function disposePbr() {
  disposePatterns();
}

/** Makes `material` physically a `surface`. Returns the material to use (glass becomes a MeshPhysicalMaterial). */
export function pbr<T extends THREE.Material>(surface: SurfaceId, material: T, opts: PbrOptions = {}): T {
  if (!(material instanceof THREE.MeshStandardMaterial) || dressed.has(material)) return material;
  const props: SurfaceProps = SURFACES[surface];
  let m: THREE.MeshStandardMaterial = material;
  if ((opts.transmission ?? props.transmission) && !(m instanceof THREE.MeshPhysicalMaterial) && m.onBeforeCompile === NO_COMPILE) m = toPhysical(m);
  if (m instanceof THREE.MeshPhysicalMaterial) m.ior = props.ior;

  if (!m.roughnessMap) m.roughness = THREE.MathUtils.clamp(m.roughness, props.roughness[0], props.roughness[1]);
  // Near-black "metal" is oxidised or blackened: a pure metal that dark reflects nothing real.
  const c = m.color;
  const blackened = !m.map && 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.03;
  m.userData.surface = surface;
  dressed.set(m, { surface, opts, metalness: blackened ? Math.min(props.metalness, 0.7) : props.metalness, opacity: m.opacity, color: m.color.clone(), base: null, baseKey: "" });
  m.clone = function (this: THREE.MeshStandardMaterial) {
    const copy = new (this.constructor as new () => THREE.MeshStandardMaterial)().copy(this);
    const own = dressed.get(this)!;
    if (own.base) { copy.onBeforeCompile = own.base; copy.customProgramCacheKey = () => own.baseKey; }
    copy.opacity = own.opacity;
    copy.color.copy(own.color);
    return pbr(own.surface, copy, own.opts);
  } as typeof m.clone;
  live.add(new WeakRef(m));
  redress(m);
  return m as unknown as T;
}

/** `pbr()` with the surface named by the material's shared key. */
export function pbrForKey<T extends THREE.Material>(key: string, material: T): T {
  if (!(material instanceof THREE.MeshStandardMaterial) || dressed.has(material) || material.userData.creaturePBR) return material;
  const fallback: SurfaceId = material.metalness >= 0.5 ? "metal" : material.map ? "paper" : "plastic";
  return pbr(surfaceForKey(key, fallback), material, { world: /wall|floor|ceil|carpet|road|street|concrete|facade|lawn|sidewalk/.test(key) });
}

/** Call after replacing a material's onBeforeCompile (weathering does, on every preset change). */
export function redress(m: THREE.MeshStandardMaterial) {
  const d = dressed.get(m);
  if (!d) return;
  d.base = m.onBeforeCompile === NO_COMPILE ? null : m.onBeforeCompile;
  d.baseKey = d.base ? m.customProgramCacheKey() : "";
  m.onBeforeCompile = (shader, renderer) => {
    d.base?.call(m, shader, renderer);
    if (tier > 0) inject(shader, m, d);
  };
  m.customProgramCacheKey = () => `${d.baseKey}|${tier > 0 ? variantKey(m, d) : "pbr-off"}`;
  sync(m);
}

function sync(m: THREE.MeshStandardMaterial) {
  const d = dressed.get(m);
  if (!d) return;
  // With no environment to reflect, a true metal would just render black.
  m.metalness = environment ? d.metalness : Math.min(d.metalness, 0.3);
  if (m instanceof THREE.MeshPhysicalMaterial) {
    const t = tier >= 3 ? d.opts.transmission ?? SURFACES[d.surface].transmission : undefined;
    m.transmission = t?.amount ?? 0;
    m.thickness = t?.thickness ?? 0;
    // Refraction replaces alpha blending; the material's colour tints what shows through.
    m.opacity = t ? 1 : d.opacity;
    // Seen through, the colour filters the light instead of coating the surface: thinner bodies tint less.
    m.color.copy(d.color);
    if (t) m.color.lerp(WHITE, 1 - d.opacity);
  }
  m.needsUpdate = true;
}

function toPhysical(m: THREE.MeshStandardMaterial): THREE.MeshPhysicalMaterial {
  const p = new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(p, m);
  p.defines = { STANDARD: "", PHYSICAL: "" };
  m.dispose();
  return p;
}

// ---------------------------------------------------------------------------
// Shader
// ---------------------------------------------------------------------------

function features(m: THREE.MeshStandardMaterial, d: Dressed) {
  const p: SurfaceProps = SURFACES[d.surface];
  const tiled = !!m.map && m.map.wrapS === THREE.RepeatWrapping && !m.bumpMap && !!p.mapRelief;
  return {
    world: !!d.opts.world,
    blend: tier >= 2,
    relief: tiled,
    parallax: tiled && tier >= 3 && !!p.parallax && !m.alphaMap && !m.emissiveMap,
    wear: !!p.wear,
    rusts: !!p.rusts,
    scatter: !!p.scatter,
    clear: m.transparent && !d.base && (d.surface === "glass" || d.surface === "liquid" || d.surface === "crystal"),
  };
}

function variantKey(m: THREE.MeshStandardMaterial, d: Dressed): string {
  return "pbr1:" + Object.values(features(m, d)).map((on) => (on ? 1 : 0)).join("");
}

type Shader = Parameters<Compile>[0];

function inject(shader: Shader, m: THREE.MeshStandardMaterial, d: Dressed) {
  const p: SurfaceProps = SURFACES[d.surface];
  const f = features(m, d);
  const f0 = ((p.ior - 1) / (p.ior + 1)) ** 2;
  Object.assign(shader.uniforms, {
    pbrMap: { value: patternTexture(p.pattern) },
    pbrA: { value: new THREE.Vector4(1 / p.size, p.normal, p.roughnessVar, p.ao) },
    pbrB: { value: new THREE.Vector4(p.albedoVar, f0, p.mapRelief ?? 0, p.parallax ?? 0) },
    pbrWear: { value: p.wear ?? 0 },
    pbrMean: { value: patternMean(p.pattern) },
    pbrScatter: { value: p.scatter ? new THREE.Color(p.scatter.color).multiplyScalar(p.scatter.strength) : new THREE.Color(0) },
  });
  shader.defines = { ...(shader.defines ?? {}) };
  for (const [name, on] of Object.entries(f)) if (on) shader.defines[`PBR_${name.toUpperCase()}`] = "";
  // three.js asks again for every material, even when the program already
  // exists: hundreds of props share a handful of patched sources.
  const key = d.base ? "" : `${m.type}${f.scatter}`;
  const known = key ? patched.get(key) : undefined;
  if (known) {
    shader.vertexShader = known.vertex;
    shader.fragmentShader = known.fragment;
    return;
  }
  patchVertex(shader);
  patchFragment(shader);
  if (f.scatter) patchScatter(shader);
  if (key) patched.set(key, { vertex: shader.vertexShader, fragment: shader.fragmentShader });
}

/** Patched sources of the unmodified built-in shaders (features are #defines, except scattering). */
const patched = new Map<string, { vertex: string; fragment: string }>();

function patchVertex(shader: Shader) {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec3 vPbrPos;\nvarying vec3 vPbrN;")
    .replace("#include <project_vertex>", `#include <project_vertex>
      {
        mat4 pbrM = modelMatrix;
        #ifdef USE_INSTANCING
          pbrM = modelMatrix * instanceMatrix;
        #endif
        #ifdef PBR_WORLD
          vPbrPos = (pbrM * vec4(position, 1.0)).xyz;
          vPbrN = mat3(pbrM) * normal;
        #else
          // Object space at real size: stretched unit boxes keep their texel density.
          vPbrPos = position * vec3(length(pbrM[0].xyz), length(pbrM[1].xyz), length(pbrM[2].xyz));
          vPbrN = normal;
        #endif
      }`);
}

const FRAGMENT_PARS = /* glsl */ `
  uniform sampler2D pbrMap;
  uniform vec4 pbrA; // 1/size, normal, roughness variation, occlusion
  uniform vec4 pbrB; // albedo variation, F0, map relief, parallax depth
  uniform float pbrWear;
  uniform float pbrMean;
  varying vec3 vPbrPos;
  varying vec3 vPbrN;

  float pbrLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

  // Slope (in the projection's own axes), height and roughness variation at this fragment.
  void pbrDetail(out vec3 slope, out vec2 hr) {
    vec3 q = vPbrPos * pbrA.x;
    vec3 gx = dFdx(q), gy = dFdy(q);
    vec3 w = abs(vPbrN);
    #ifdef PBR_BLEND
      w = pow(w / max(max(w.x, max(w.y, w.z)), 1e-4), vec3(6.0));
      w /= w.x + w.y + w.z;
    #else
      w = w.x > w.y && w.x > w.z ? vec3(1, 0, 0) : w.y > w.z ? vec3(0, 1, 0) : vec3(0, 0, 1);
    #endif
    slope = vec3(0.0);
    hr = vec2(0.0);
    // Flat faces, almost everything here, take a single branch.
    if (w.x > 0.02) { vec4 t = textureGrad(pbrMap, q.zy, gx.zy, gy.zy); slope += w.x * vec3(0.0, t.g - 0.5, t.r - 0.5); hr += w.x * t.ba; }
    if (w.y > 0.02) { vec4 t = textureGrad(pbrMap, q.xz, gx.xz, gy.xz); slope += w.y * vec3(t.r - 0.5, 0.0, t.g - 0.5); hr += w.y * t.ba; }
    if (w.z > 0.02) { vec4 t = textureGrad(pbrMap, q.xy, gx.xy, gy.xy); slope += w.z * vec3(t.r - 0.5, t.g - 0.5, 0.0); hr += w.z * t.ba; }
  }

  // Tilts normal n by a height gradient given as its change per pixel (Mikkelsen's
  // surface gradient): needs no tangents, so it survives skinning and instancing.
  vec3 pbrTilt(vec3 n, vec3 sx, vec3 sy, vec2 dH) {
    vec3 r1 = cross(sy, n), r2 = cross(n, sx);
    float det = dot(sx, r1);
    return normalize(max(abs(det), 1e-12) * n - sign(det) * (dH.x * r1 + dH.y * r2));
  }
`;

/** After the uv varyings: lets parallax shift every colour-map lookup, whoever makes it. */
const PARALLAX_PARS = /* glsl */ `
  #if defined(PBR_PARALLAX) && defined(USE_MAP)
    vec2 pbrShift = vec2(0.0);
    vec2 pbrMapUv() { return vMapUv + pbrShift; }
    #define vMapUv pbrMapUv()
  #endif
`;

const PARALLAX = /* glsl */ `
  #if defined(PBR_PARALLAX) && defined(USE_MAP)
  if (vViewPosition.z < 7.0) {
    vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
    vec2 ux = dFdx(vMapUv), uy = dFdy(vMapUv);
    vec3 V = normalize(vViewPosition);
    vec3 N = normalize(cross(px, py));
    N *= sign(dot(N, V));
    vec3 c1 = cross(py, N), c0 = cross(N, px);
    float det = dot(px, c1);
    if (abs(det) > 1e-12) {
      // How far the uv slides per metre of depth along the view ray.
      vec3 slide = -(V - N * dot(N, V)) / max(dot(N, V), 0.25);
      vec2 perMetre = vec2(dot(slide, (c1 * ux.x + c0 * uy.x) / det), dot(slide, (c1 * ux.y + c0 * uy.y) / det));
      vec2 stride = perMetre * pbrB.w * (1.0 - smoothstep(4.0, 7.0, vViewPosition.z)) / 6.0;
      float ref = max(pbrLum(textureLod(map, vMapUv, 9.0).rgb), 0.02) * 1.15;
      vec2 at = vMapUv;
      float ray = 0.0;
      for (int i = 0; i < 6; i++) {
        if (1.0 - clamp(pbrLum(textureGrad(map, at, ux, uy).rgb) / ref, 0.0, 1.0) <= ray) break;
        at += stride;
        ray += 1.0 / 6.0;
      }
      pbrShift = at - vMapUv;
    }
  }
  #endif
`;

function patchFragment(shader: Shader) {
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>\n${FRAGMENT_PARS}`)
    .replace("#include <uv_pars_fragment>", `#include <uv_pars_fragment>\n${PARALLAX_PARS}`)
    .replace("#include <map_fragment>", `${PARALLAX}
      #include <map_fragment>
      vec3 pbrSlope; vec2 pbrHR;
      pbrDetail(pbrSlope, pbrHR);
      // Every screen derivative is taken here, before the alpha test: next to a
      // discarded pixel they are undefined (chain-link fences turned to NaN).
      vec3 pbrSx = dFdx(-vViewPosition), pbrSy = dFdy(-vViewPosition);
      vec2 pbrDH = vec2(dot(pbrSlope, dFdx(vPbrPos)), dot(pbrSlope, dFdy(vPbrPos))) * pbrA.y * 2.0;
      // Grout, gaps and stains of the tiled colour map: 1 on the surface, 0 down in them.
      float pbrCavity = 1.0;
      #if defined(PBR_RELIEF) && defined(USE_MAP)
        float pbrMapH = pbrLum(sampledDiffuseColor.rgb);
        vec2 pbrMapDH = (vec2(pbrLum(texture2D(map, vMapUv + dFdx(vMapUv)).rgb), pbrLum(texture2D(map, vMapUv + dFdy(vMapUv)).rgb)) - pbrMapH) * pbrB.z;
        pbrCavity = clamp(pbrMapH / max(pbrLum(textureLod(map, vMapUv, 9.0).rgb) * 0.8, 0.01), 0.0, 1.0);
        // Shallow reliefs are mostly print: dark ink is not a pit.
        pbrCavity = mix(1.0, pbrCavity, min(pbrB.z, 1.0));
      #endif
      diffuseColor.rgb *= 1.0 + pbrB.x * 1.4 * (pbrHR.x - pbrMean);
      float pbrMetal = metalness;
      float pbrBare = 0.0;
      #ifdef PBR_WEAR
        // Chips through the paint: the steel underneath.
        pbrBare = pbrWear * smoothstep(0.34, 0.2, pbrHR.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.4), pbrBare);
        pbrMetal = mix(pbrMetal, 1.0, pbrBare);
      #endif
      float pbrRust = 0.0;
      #ifdef PBR_RUSTS
        pbrRust = smoothstep(0.35, 0.75, (diffuseColor.r - diffuseColor.b) / max(diffuseColor.r, 0.001) + (0.5 - pbrHR.x) * 0.5);
        pbrMetal *= 1.0 - pbrRust;
      #endif`)
    .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
      roughnessFactor *= 1.0 + pbrA.z * (pbrHR.y - 0.5) * 2.0;
      roughnessFactor = mix(roughnessFactor, 0.4, pbrBare);
      roughnessFactor = mix(roughnessFactor, 0.92, max(pbrRust * 0.8, (1.0 - pbrCavity) * 0.7));
      roughnessFactor = clamp(roughnessFactor, 0.02, 1.0);`)
    .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
      metalnessFactor = clamp(metalnessFactor * pbrMetal / max(metalness, 0.001) + (metalness < 0.001 ? pbrMetal : 0.0), 0.0, 1.0);`)
    .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      {
        normal = pbrTilt(normal, pbrSx, pbrSy, pbrDH);
        #if defined(PBR_RELIEF) && defined(USE_MAP)
          normal = pbrTilt(normal, normalize(pbrSx), normalize(pbrSy), pbrMapDH);
        #endif
      }`)
    .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>
      #ifndef IOR
        material.specularColor = vec3(pbrB.y);
        material.specularColorBlended = mix(material.specularColor, diffuseColor.rgb, metalnessFactor);
      #endif`)
    .replace("#include <aomap_fragment>", `#include <aomap_fragment>
      {
        // Pits and joints see less of the room; their highlights go first.
        float pbrAO = (1.0 - pbrA.w * 1.3 * clamp(pbrMean - pbrHR.x, 0.0, 0.7)) * mix(0.55, 1.0, pbrCavity);
        reflectedLight.indirectDiffuse *= pbrAO;
        reflectedLight.indirectSpecular *= pbrAO * pbrAO;
        reflectedLight.directSpecular *= pbrAO;
      }`)
    .replace("#include <opaque_fragment>", `
      #if defined(PBR_CLEAR) && !defined(USE_TRANSMISSION)
      {
        // Clear bodies stay see-through, but what they reflect is opaque light.
        float pbrF = pbrB.y + (1.0 - pbrB.y) * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 5.0);
        float a = saturate(diffuseColor.a + (1.0 - diffuseColor.a) * max(pbrF, min(pbrLum(totalSpecular), 1.0)));
        outgoingLight = mix(outgoingLight, (outgoingLight - totalSpecular) * (diffuseColor.a / max(a, 0.001)) + totalSpecular, 1.0);
        diffuseColor.a = a;
      }
      #endif
      #include <opaque_fragment>`);
}

/**
 * Subsurface scattering for direct lights, without extra passes: light wraps
 * past the terminator tinted by the tissue under the surface, and thin parts
 * glow a little when lit from behind. Also used by the creature skins.
 */
export function patchScatter(shader: Shader) {
  shader.fragmentShader = shader.fragmentShader.replace("#include <lights_physical_pars_fragment>", `#include <lights_physical_pars_fragment>
    uniform vec3 pbrScatter;
    void RE_Direct_Scatter(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
      RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
      float nl = dot(geometryNormal, directLight.direction);
      float wrapped = max(0.0, (nl + 0.5) / 2.25) - max(0.0, nl) / 2.25;
      float through = pow(saturate(dot(geometryViewDir, -normalize(directLight.direction + geometryNormal * 0.35))), 4.0) * 0.35;
      reflectedLight.directDiffuse += directLight.color * BRDF_Lambert(material.diffuseContribution) * pbrScatter * (max(wrapped, 0.0) * 2.0 + through);
    }
    #undef RE_Direct
    #define RE_Direct RE_Direct_Scatter`);
}
