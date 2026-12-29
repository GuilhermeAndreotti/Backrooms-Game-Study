/** Development-only: every PBR surface side by side. Open /materials.html with npm run dev. */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "../game/Environment";
import { pbr, setPbrQuality } from "../game/pbr/material";
import { SURFACES, type SurfaceId } from "../game/pbr/surfaces";
import { getQualityProfile, type QualityLevel } from "../game/Quality";
import { createWaterMaterial, waterUniforms } from "../game/Water";

const params = new URLSearchParams(location.search);
document.head.insertAdjacentHTML("beforeend", `<style>body{margin:0;background:#111;font:13px system-ui;color:#ddd}canvas{display:block}aside{position:absolute;left:12px;top:12px;padding:12px;background:#141619ed;border-radius:8px}select{margin-left:8px}</style>`);
const panel = document.createElement("aside");
panel.innerHTML = `Qualidade<select id="q">${["minimal", "low", "medium", "high", "ultra"].map((q) => `<option>${q}</option>`).join("")}</select>`;
document.body.append(panel);
const select = panel.querySelector("select")!;
select.value = params.get("q") ?? "high";

const COLORS: Partial<Record<SurfaceId, number>> = {
  wood: 0x7a5634, varnishedWood: 0x6e4526, leather: 0x5a3622, skin: 0xb98268, hair: 0x3a2618, eye: 0xd9d2c4, bone: 0xd8cfb4, foliage: 0x4f8a34, grass: 0x5a7a34,
  wax: 0xf0e2c0, food: 0xe0b070, fabric: 0x6e1d26, carpet: 0xa08a4c, cardboard: 0xa8845a, wallpaper: 0xcdb873, stone: 0x8a8578, wetStone: 0x645a4f, sand: 0xd4bf90,
  concrete: 0x9a9a94, brick: 0x8a4030, crystal: 0x40ffd0, metal: 0xb0b4b8, polishedMetal: 0xd9b36c, darkMetal: 0x4a4e52, rustedMetal: 0x8a6a50, paintedMetal: 0x2f6f8f,
  carPaint: 0x9a1f1a, foil: 0xff3355, plastic: 0xc23a22, rubber: 0x2a2a2a, balloon: 0xe23b3b, glass: 0xd8f0f4, screen: 0x0a1418, liquid: 0x4a7a80,
};

const scene = new THREE.Scene(); scene.background = new THREE.Color(0x24262a);
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.append(renderer.domElement);
const env = new RoomEnvironment(renderer);
const lamp = new THREE.SpotLight(0xfff4e0, 90, 40, 0.9, 0.6, 1.6); lamp.position.set(-5, 6, 8); scene.add(lamp);
const back = new THREE.PointLight(0xaac4ff, 25, 30, 1.6); back.position.set(6, 2, -4); scene.add(back);

const ids = Object.keys(SURFACES) as SurfaceId[];
const COLS = 9, rows = Math.ceil((ids.length + 1) / COLS);
const place = (o: THREE.Object3D, i: number) => { o.position.set((i % COLS - (COLS - 1) / 2) * 1.25, ((rows - 1) / 2 - Math.floor(i / COLS)) * 1.45, 0); scene.add(o); };
const label = (text: string, i: number) => {
  const c = document.createElement("canvas"); c.width = 256; c.height = 40;
  const g = c.getContext("2d")!; g.font = "26px system-ui"; g.fillStyle = "#fff"; g.textAlign = "center"; g.fillText(text, 128, 28);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c) }));
  s.scale.set(1.2, 0.19, 1); place(s, i); s.position.y -= 0.62;
};
ids.forEach((id, i) => {
  const clear = id === "glass" || id === "crystal" || id === "liquid";
  const material = pbr(id, new THREE.MeshStandardMaterial({ color: COLORS[id] ?? 0xd8d4c8, roughness: 0.5, transparent: clear, opacity: clear ? 0.35 : 1 }));
  const group = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.4, 48, 32), material); ball.position.x = -0.08;
  const cube = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.34), material); cube.position.set(0.36, -0.3, 0.32); cube.rotation.set(0.3, -0.6, 0);
  group.add(ball, cube); place(group, i); label(id, i);
});
const pond = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1, 24, 24).rotateX(-Math.PI / 2), createWaterMaterial("clear"));
const bowl = new THREE.Group(); bowl.add(pond); bowl.rotation.x = 0.7;
const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.6, 0.12), pbr("brick", new THREE.MeshStandardMaterial({ color: 0xc04030 }))); post.position.y = -0.12; bowl.add(post);
place(bowl, ids.length); label("water", ids.length);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 60); camera.position.set(0, 0, 9.6);
const controls = new OrbitControls(camera, renderer.domElement);
const apply = () => {
  const profile = getQualityProfile(select.value as QualityLevel);
  setPbrQuality(profile);
  scene.environment = profile.environment ? env.textureFor(0xeae2c2) : null;
  scene.environmentIntensity = 0.45;
};
select.addEventListener("change", apply); apply();
renderer.setAnimationLoop(() => { waterUniforms.uTime.value += 0.016; controls.update(); renderer.render(scene, camera); });
