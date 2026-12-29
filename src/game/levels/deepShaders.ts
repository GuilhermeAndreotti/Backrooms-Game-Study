/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Procedural surface detail for Levels 7 & 8's natural materials, injected
 * into MeshStandardMaterial: colour that drifts across the rock in world
 * space (so no texture seams or tiling), optional horizontal strata, a bumpy
 * surface from noise (or sand ripples on the seabed), and — for whatever
 * lies under the sea — caustics near the surface and the water's absorption
 * with depth. Shapes come from geometry (deepCaveMesh.ts, deepOcean.ts);
 * this is what makes them read as stone and sand up close.
 */

import * as THREE from "three";
import { waterUniforms } from "../Water";

export interface StoneOptions {
  /** Program cache key (one per distinct option set). */
  key: string;
  /** Colour noise frequency (per metre). */
  scale?: number;
  /** Bump noise frequency and strength. */
  bumpScale?: number;
  bump?: number;
  /** A second colour the rock drifts towards in patches. */
  tint?: number;
  /** Horizontal bands of sediment. */
  strata?: boolean;
  /** Sand ripples instead of rough stone. */
  ripples?: boolean;
  /** How much darker overhangs and roofs get than floors (0..1): cheap occlusion that gives caves depth. */
  occlusion?: number;
  /** World Y of a water surface above: caustics and absorption below it. */
  sea?: number;
}

const NOISE_GLSL = /* glsl */ `
varying vec3 vStoneWorld;
float sHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float sNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sHash(i), sHash(i + vec3(1, 0, 0)), f.x), mix(sHash(i + vec3(0, 1, 0)), sHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(sHash(i + vec3(0, 0, 1)), sHash(i + vec3(1, 0, 1)), f.x), mix(sHash(i + vec3(0, 1, 1)), sHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float sFbm(vec3 p) { return sNoise(p) * 0.5 + sNoise(p * 2.07 + 3.1) * 0.3 + sNoise(p * 4.3 + 7.7) * 0.2; }
float sBump(vec3 p) { return sNoise(p) * 0.62 + sNoise(p * 2.31 + 5.3) * 0.38; }
`;

const CAUSTIC_GLSL = /* glsl */ `
uniform float uTime;
float sCaustic(vec2 p) {
  float a = sin(p.x * 2.1 + uTime * 0.9 + sin(p.y * 1.3 + uTime * 0.6) * 1.5);
  float b = sin(p.y * 2.4 - uTime * 0.7 + sin(p.x * 1.7 - uTime * 0.5) * 1.5);
  return pow(clamp(1.0 - abs(a + b) * 0.5, 0.0, 1.0), 6.0);
}
`;

/** Adds the procedural detail to `mat` (returns it). */
export function shadeStone(mat: THREE.MeshStandardMaterial, o: StoneOptions): THREE.MeshStandardMaterial {
  const tint = new THREE.Color(o.tint ?? 0xffffff);
  const uniforms = {
    uStoneScale: { value: o.scale ?? 0.45 },
    uStoneBumpScale: { value: o.bumpScale ?? 1.6 },
    uStoneBump: { value: o.bump ?? 0.35 },
    uStoneTint: { value: tint },
  };
  const sea = o.sea !== undefined;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    if (sea) shader.uniforms.uTime = waterUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vStoneWorld;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvStoneWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    let frag = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        ${NOISE_GLSL}
        ${sea ? CAUSTIC_GLSL : ""}
        uniform float uStoneScale, uStoneBumpScale, uStoneBump;
        uniform vec3 uStoneTint;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        {
          float sv = sFbm(vStoneWorld * uStoneScale);
          diffuseColor.rgb *= mix(0.7, 1.22, sv);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * uStoneTint * 1.4, smoothstep(0.5, 0.78, sNoise(vStoneWorld * uStoneScale * 0.31 + 11.0)) * 0.55);
          ${o.strata ? "diffuseColor.rgb *= 0.9 + 0.14 * smoothstep(0.35, 0.65, 0.5 + 0.5 * sin(vStoneWorld.y * 1.7 + sFbm(vStoneWorld * vec3(0.12, 0.05, 0.12)) * 9.0));" : ""}
          // Dark seams and pits in the rock.
          diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.18, 0.42, sNoise(vStoneWorld * uStoneScale * 2.7 + 4.0)));
        }`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        {
          vec3 nW = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          vec3 gW;
          ${o.ripples ? `
          // Sand ripples: long, wavering crests, plus a little grain.
          vec2 q = vStoneWorld.xz;
          float wob = sNoise(vec3(q * 0.08, 0.0)) * 6.0;
          float ph = dot(q, vec2(0.83, 0.56)) * 1.9 + wob;
          gW = vec3(0.83, 0.0, 0.56) * cos(ph) * 0.9;
          vec3 pw = vStoneWorld * uStoneBumpScale;
          float b0 = sNoise(pw);
          gW += vec3(sNoise(pw + vec3(0.15, 0, 0)) - b0, 0.0, sNoise(pw + vec3(0, 0, 0.15)) - b0) / 0.15 * 0.25;
          ` : `
          vec3 pw = vStoneWorld * uStoneBumpScale;
          float b0 = sBump(pw);
          gW = vec3(sBump(pw + vec3(0.13, 0, 0)) - b0, sBump(pw + vec3(0, 0.13, 0)) - b0, sBump(pw + vec3(0, 0, 0.13)) - b0) / 0.13;
          `}
          gW -= dot(gW, nW) * nW;
          ${o.occlusion ? `diffuseColor.rgb *= mix(${(1 - o.occlusion).toFixed(2)}, 1.0, smoothstep(-0.9, 0.6, nW.y));` : ""}
          nW = normalize(nW - gW * uStoneBump);
          normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
        }`);
    if (sea) {
      frag = frag
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          float below = ${o.sea!.toFixed(2)} - vStoneWorld.y;
          float under = smoothstep(0.0, 0.3, below) * exp(-max(below, 0.0) * 0.16);
          totalEmissiveRadiance += vec3(0.16, 0.30, 0.32) * sCaustic(vStoneWorld.xz * 0.45) * under;`)
        .replace("#include <opaque_fragment>", `
          float absorbed = 1.0 - exp(-max(below, 0.0) * 0.075);
          outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.16, 0.42, 0.52) + vec3(0.0, 0.035, 0.06), absorbed);
          #include <opaque_fragment>`);
    }
    shader.fragmentShader = frag;
  };
  mat.customProgramCacheKey = () => `deep-stone-v2-${o.key}`;
  return mat;
}
