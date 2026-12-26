import * as THREE from '../vendor/three.module.min.js';
import { RGBELoader } from '../vendor/RGBELoader.js';
import { createGround, bareness } from '../meadow_ground.js';
import {
  createRng, grassLayer, grassMaterials, scatter, Mini, cloverGeometry, plantainGeometry, daisyGeometry, seedHeadGeometry, rockGeometry,
} from '../meadow_plants.js';
import { loadPBRSet, buildRealisticTargetMat, buildPhotorealisticHardware, MAT_HALF } from '../meadow_scene.js';
import { fbm, noise } from '../creature_kit.js';
import { createLeafModel } from '../insect_models.js';

// ============================================================================
// 15 × 10 m ev bahçesi (garden.js): biçilmiş çim, kenarlarda uzun ot, çit, ev
// cephesi, ağaç, çalı, taş yol, KeneLazer cihazı ve drone iniş platformu.
// Çim 1,25 m'lik karolara bölünür; her karo kameraya uzaklığına göre seyrelir.
// ============================================================================

export const GARDEN = { x0: -7.5, x1: 7.5, z0: -5, z1: 5 };
export const SCAN_AREA = { x0: -7.1, x1: 7.1, z0: -4.6, z1: 4.6 };
export const SHORT_AREA = { x0: 1.2, x1: 5.2, z0: 1.6, z1: 4.6 };     // kısa görev: otlu güneydoğu köşe
export const DEVICE = { x: -5.6, z: -2.9 };
export const PAD = { x: DEVICE.x - 0.56 - 0.36, y: 1.8, z: DEVICE.z };
const GATE = { x: 2.0, half: 0.55 };
const TREE = { x: 4.3, z: -2.5 };
const SHRUBS = [{ x: -6.5, z: 3.7, r: 0.62 }, { x: 6.5, z: 3.9, r: 0.55 }, { x: 6.7, z: 0.1, r: 0.48 }, { x: -3.4, z: -4.45, r: 0.45 }];

// Uçuş engelleri: sabit cihaz kendi matını koruduğu için drone oraya girmez
export const OBSTACLES = [
  { x: DEVICE.x - 0.28, z: DEVICE.z, r: 0.72, name: 'KeneLazer cihazı' },
  { x: TREE.x, z: TREE.z, r: 0.17, canopy: 1.55, name: 'ağaç' },
  ...SHRUBS.map((s) => ({ ...s, name: 'çalı' })),
];

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

export function gardenHeight(x, z) {
  const flat = smooth(0.7, 2.0, Math.hypot(x - DEVICE.x, z - DEVICE.z)) * smooth(-5.2, -3.8, z);
  const roll = Math.sin(x * 0.55 + 0.9) * Math.cos(z * 0.62 - 0.4) * 0.055 + Math.sin(x * 1.3 - z * 1.1) * 0.014;
  return (roll + Math.sin(x * 4.1 + z * 3.3) * 0.0035) * flat;
}

/** 0 = biçilmiş çim, 1 = biçilmemiş kenar otu */
export function tallness(x, z) {
  const edge = Math.min(x - GARDEN.x0, GARDEN.x1 - x, GARDEN.z1 - z);
  const wob = (fbm(x * 0.9 + 30, z * 0.9 + 30) - 0.5) * 1.1;
  const tree = 1 - smooth(0.25, 0.60, Math.hypot(x - TREE.x, z - TREE.z) + wob * 0.2);
  let v = Math.max(1 - smooth(0.45, 1.05, edge + wob), tree);
  for (const s of SHRUBS) v = Math.max(v, 1 - smooth(s.r, s.r + 0.45, Math.hypot(x - s.x, z - s.z)));
  return v * smooth(GATE.half, GATE.half + 0.3, Math.abs(x - GATE.x) + (z < 3.6 ? 9 : 0));
}

const BIAS = -0.21;    // çim ağırlıklı zemin
const slabs = [];
{
  const rnd = createRng(812);
  for (let i = 0; i < 17; i++) {
    const t = i / 16, z = 4.75 - t * 9.6;
    slabs.push({ x: GATE.x - 1.1 * smooth(0, 1, t) + 0.28 * Math.sin(t * 7) + (rnd() - 0.5) * 0.06, z, rx: 0.20 + rnd() * 0.05, rz: 0.17 + rnd() * 0.04, a: rnd() * 0.6 - 0.3, seed: i });
  }
}
export const isPaved = (x, z, pad = 0) => slabs.some((s) => {
  const c = Math.cos(s.a), q = Math.sin(s.a), dx = x - s.x, dz = z - s.z;
  return ((dx * c - dz * q) / (s.rx + pad)) ** 4 + ((dx * q + dz * c) / (s.rz + pad)) ** 4 < 1;
});
const onMat = (x, z, pad) => Math.max(Math.abs(x - DEVICE.x), Math.abs(z - DEVICE.z)) < MAT_HALF + pad;

// ---- Kodla üretilen yüzey dokuları ----
function canvasTexture(w, h, paint, repeat = null) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'), img = x.createImageData(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const [r, g, b] = paint(i / w, j / h), k = (j * w + i) * 4;
    img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b; img.data[k + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  return t;
}
const woodTexture = () => canvasTexture(128, 512, (u, v) => {
  const g = fbm(u * 26 + 3, v * 2.2 + 7), f = noise(u * 90, v * 5), knot = Math.exp(-(((u - 0.62) * 5) ** 2 + ((v - 0.35) * 22) ** 2));
  const k = 0.62 + g * 0.55 + (f - 0.5) * 0.14 - knot * 0.35;
  return [150 * k, 124 * k, 96 * k];
});
const plasterTexture = () => canvasTexture(512, 256, (u, v) => {
  const n = fbm(u * 60, v * 30), s = fbm(u * 5 + 9, v * 3), k = 0.90 + (n - 0.5) * 0.13 + (s - 0.5) * 0.12 - 0.20 * smooth(0.80, 1, v) * s;
  return [226 * k, 214 * k, 192 * k];
});
const barkTexture = () => canvasTexture(256, 512, (u, v) => {
  const w = Math.abs(((u * 11 + fbm(u * 5, v * 7) * 2.4) % 1) - 0.5) * 2, n = fbm(u * 24, v * 34), k = 0.34 + w * 0.42 + n * 0.45;
  return [104 * k, 84 * k, 66 * k];
}, [2, 2]);

function mesh(geo, mat, x = 0, y = 0, z = 0, parent = null, cast = true) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = true;
  parent?.add(m);
  return m;
}

/** Serpilmiş bitkileri 12 bölgeye ayırır: kameranın görmediği bölge çizilmez. */
function cells(src) {
  const NX = 4, NZ = 3, groups = Array.from({ length: NX * NZ }, () => []), m = src.instanceMatrix.array, col = src.instanceColor?.array;
  const at = (v, a, b, n) => Math.min(n - 1, Math.max(0, Math.floor((v - a) / (b - a) * n)));
  for (let i = 0; i < src.count; i++) groups[at(m[i * 16 + 14], GARDEN.z0, GARDEN.z1, NZ) * NX + at(m[i * 16 + 12], GARDEN.x0, GARDEN.x1, NX)].push(i);
  return groups.filter((g) => g.length).map((g) => {
    const im = new THREE.InstancedMesh(src.geometry, src.material, g.length);
    if (col) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(g.length * 3), 3);
    g.forEach((i, k) => { im.instanceMatrix.array.set(m.subarray(i * 16, i * 16 + 16), k * 16); if (col) im.instanceColor.array.set(col.subarray(i * 3, i * 3 + 3), k * 3); });
    im.castShadow = src.castShadow; im.receiveShadow = true;
    return im;
  });
}

// ---- Çit, kapı ve ev cephesi ----
function buildFence() {
  const g = new THREE.Group(), wood = new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.86 });
  const plankShape = new THREE.Shape();
  plankShape.moveTo(-0.045, 0); plankShape.lineTo(0.045, 0); plankShape.lineTo(0.045, 0.80); plankShape.lineTo(0, 0.86); plankShape.lineTo(-0.045, 0.80);
  const plank = new THREE.ExtrudeGeometry(plankShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 1 });
  const uv = plank.attributes.uv, pp = plank.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, pp.getX(i) / 0.1 + 0.5, pp.getY(i) / 0.9);
  const at = [], rails = [], posts = [], P = 0.125;
  const side = (x0, z0, x1, z1, skip) => {
    const L = Math.hypot(x1 - x0, z1 - z0), n = Math.round(L / P), ry = Math.atan2(-(z1 - z0), x1 - x0);
    for (let i = 0; i <= n; i++) {
      const x = x0 + (x1 - x0) * i / n, z = z0 + (z1 - z0) * i / n;
      if (!skip?.(x)) at.push([x, z, ry]);
      if (i % 14 === 0 && !skip?.(x)) posts.push([x, z]);
    }
    const spans = skip ? [[x0, GATE.x - GATE.half], [GATE.x + GATE.half, x1]] : [null];
    for (const s of spans) {
      const a = s ? s[0] : x0, b = s ? s[1] : x1, len = s ? b - a : L;
      for (const y of [0.22, 0.62]) rails.push([(a + b) / 2, y, (z0 + z1) / 2, ry, len]);
    }
  };
  side(GARDEN.x0 - 0.1, GARDEN.z0 - 0.4, GARDEN.x0 - 0.1, GARDEN.z1 + 0.1);
  side(GARDEN.x1 + 0.1, GARDEN.z1 + 0.1, GARDEN.x1 + 0.1, GARDEN.z0 - 0.4);
  side(GARDEN.x0 - 0.1, GARDEN.z1 + 0.1, GARDEN.x1 + 0.1, GARDEN.z1 + 0.1, (x) => Math.abs(x - GATE.x) < GATE.half);
  const rnd = createRng(9), im = new THREE.InstancedMesh(plank, wood, at.length), o = new THREE.Object3D(), c = new THREE.Color();
  at.forEach(([x, z, ry], i) => {
    o.position.set(x, gardenHeight(x, z) + 0.03 + rnd() * 0.012, z); o.rotation.set((rnd() - 0.5) * 0.03, ry, (rnd() - 0.5) * 0.025); o.updateMatrix();
    const v = 0.78 + rnd() * 0.38; im.setMatrixAt(i, o.matrix); im.setColorAt(i, c.setRGB(v, v * 0.99, v * 0.97));
  });
  im.castShadow = im.receiveShadow = true; im.frustumCulled = false; g.add(im);
  for (const [x, y, z, ry, len] of rails) { const r = mesh(new THREE.BoxGeometry(len, 0.07, 0.03), wood, x, y + 0.04, z, g); r.rotation.y = ry; r.translateZ(-0.022); }
  for (const [x, z] of posts) mesh(new THREE.BoxGeometry(0.075, 0.95, 0.075), wood, x, gardenHeight(x, z) + 0.45, z, g);
  // Açık duran bahçe kapısı
  const gate = new THREE.Group(); gate.position.set(GATE.x + GATE.half, 0.05, GARDEN.z1 + 0.1); gate.rotation.y = -1.95;
  for (let i = 0; i < 8; i++) mesh(plank, wood, -0.07 - i * 0.135, 0, 0, gate);
  for (const y of [0.22, 0.62]) mesh(new THREE.BoxGeometry(1.06, 0.07, 0.03), wood, -0.53, y, -0.02, gate);
  g.add(gate);
  return g;
}

function buildHouse() {
  const g = new THREE.Group(), z = GARDEN.z0 - 0.55, W = 10.5, cx = 1.0, H = 2.9;
  const wall = new THREE.MeshStandardMaterial({ map: plasterTexture(), roughness: 0.95 });
  const white = new THREE.MeshStandardMaterial({ color: 0xe9e6de, roughness: 0.55 }), stone = new THREE.MeshStandardMaterial({ color: 0x8b857b, roughness: 0.92 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x1b2630, roughness: 0.06, metalness: 0.1, clearcoat: 1, envMapIntensity: 1.3 });
  mesh(new THREE.BoxGeometry(W, H, 0.3), wall, cx, H / 2, z - 0.15, g);
  mesh(new THREE.BoxGeometry(W + 0.06, 0.42, 0.36), stone, cx, 0.16, z - 0.15, g);
  // Çatı saçağı ve kiremitler
  const tile = new THREE.MeshStandardMaterial({ color: 0x9a4f36, roughness: 0.85 });
  const tileGeo = new THREE.CylinderGeometry(0.075, 0.085, 0.42, 10, 1, true, -Math.PI / 2, Math.PI), n = Math.floor((W + 0.7) / 0.15);
  const roof = new THREE.InstancedMesh(tileGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide }), n * 5), o = new THREE.Object3D(), c = new THREE.Color(), rnd = createRng(44);
  for (let r = 0, k = 0; r < 5; r++) for (let i = 0; i < n; i++, k++) {
    o.position.set(cx - (W + 0.7) / 2 + 0.075 + i * 0.15, H + 0.02 + r * 0.17, z + 0.42 - r * 0.33); o.rotation.set(-1.1 + Math.PI, 0, 0); o.updateMatrix();
    roof.setMatrixAt(k, o.matrix); const v = 0.75 + rnd() * 0.45; roof.setColorAt(k, c.setRGB(0.42 * v, 0.15 * v, 0.085 * v));
  }
  roof.castShadow = true; g.add(roof);
  const deck = mesh(new THREE.BoxGeometry(W + 0.7, 0.05, 1.9), tile, cx, H + 0.28, z - 0.30, g); deck.rotation.x = 0.47;
  mesh(new THREE.BoxGeometry(W + 0.7, 0.14, 0.03), white, cx, H - 0.08, z + 0.56, g);
  const window_ = (x, w, h, y) => {
    mesh(new THREE.BoxGeometry(w + 0.14, h + 0.14, 0.06), white, x, y, z + 0.02, g);
    for (const s of [-1, 1]) mesh(new THREE.BoxGeometry(w / 2 - 0.05, h - 0.06, 0.02), glass, x + s * w / 4, y, z + 0.045, g);
    mesh(new THREE.BoxGeometry(w + 0.26, 0.05, 0.17), stone, x, y - h / 2 - 0.09, z + 0.07, g);
  };
  window_(-2.3, 1.3, 1.1, 1.55); window_(3.9, 1.3, 1.1, 1.55);
  mesh(new THREE.BoxGeometry(1.06, 2.16, 0.07), white, 0.9, 1.10, z + 0.02, g);
  mesh(new THREE.BoxGeometry(0.90, 2.0, 0.05), new THREE.MeshStandardMaterial({ color: 0x35513f, roughness: 0.5 }), 0.9, 1.06, z + 0.05, g);
  mesh(new THREE.BoxGeometry(0.60, 0.75, 0.02), glass, 0.9, 1.55, z + 0.08, g);
  mesh(new THREE.SphereGeometry(0.028, 14, 10), new THREE.MeshStandardMaterial({ color: 0xb9a673, metalness: 0.9, roughness: 0.25 }), 1.27, 1.02, z + 0.10, g);
  mesh(new THREE.BoxGeometry(1.5, 0.11, 0.55), stone, 0.9, 0.03, z + 0.30, g);
  return g;
}

function buildPath() {
  const g = new THREE.Group(), mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93 });
  for (const s of slabs) {
    const N = 44, R = 7, pos = [], col = [], idx = [];
    const edge = (a) => (Math.abs(Math.cos(a)) ** 4 + Math.abs(Math.sin(a)) ** 4) ** -0.25 * (0.95 + 0.07 * noise(Math.cos(a) * 3 + 50 + s.seed * 5, Math.sin(a) * 3 + 50));
    for (let r = 0; r <= R; r++) for (let i = 0; i < N; i++) {
      const a = i / N * 6.2832, t = r <= 5 ? r / 5 * 0.965 : 1, e = edge(a) * t;
      const x = Math.cos(a) * e * s.rx, z = Math.sin(a) * e * s.rz, y = r <= 5 ? 0.013 + fbm(x * 22 + s.seed * 9 + 60, z * 22 + 60) * 0.006 : r === 6 ? 0.009 : -0.03;
      pos.push(x, y, z);
      const v = 0.75 + fbm(x * 40 + 70, z * 40 + s.seed + 70) * 0.55, moss = smooth(0.75, 1, t) * 0.5;
      col.push(0.27 * v * (1 - moss * 0.5), 0.255 * v, 0.225 * v * (1 - moss * 0.6));
    }
    for (let r = 0; r < R; r++) for (let i = 0; i < N; i++) { const a = r * N + i, b = r * N + (i + 1) % N; idx.push(a, b, a + N, b, b + N, a + N); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); geo.setIndex(idx); geo.computeVertexNormals();
    const m = mesh(geo, mat, s.x, gardenHeight(s.x, s.z), s.z, g); m.rotation.y = s.a;
  }
  return g;
}

// ---- Ağaç ve çalılar: kıvrık dallar + tek tek yapraklar ----
function leafGeometry(len, wide) {
  const m = new Mini();
  m.leaf(0, len, (t) => wide * Math.sin(Math.PI * Math.min(0.97, t * 0.93 + 0.04)), (t) => -0.12 * len * t * t, (t) => [0.9 + 0.1 * t, 1, 0.9], { segs: 3, fold: 0.35 });
  return m.build();
}
function leafCloud(points, geo, rnd, size, hue) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.62, envMapIntensity: 0.5 });
  const im = new THREE.InstancedMesh(geo, mat, points.length), o = new THREE.Object3D(), c = new THREE.Color();
  points.forEach((p, i) => {
    o.position.copy(p); o.rotation.set((rnd() - 0.5) * 1.5, rnd() * 6.283, (rnd() - 0.5) * 1.5); o.scale.setScalar(size * (0.7 + rnd() * 0.6)); o.updateMatrix();
    im.setMatrixAt(i, o.matrix);
    const v = 0.65 + rnd() * 0.75, y = rnd() * 0.4; im.setColorAt(i, c.setRGB(hue[0] * v * (1 + y), hue[1] * v, hue[2] * v));
  });
  im.castShadow = im.receiveShadow = true;
  return im;
}
function branchTube(pts, r0, r1, mat) {
  const curve = new THREE.CatmullRomCurve3(pts), T = 14, S = 11, g = new THREE.TubeGeometry(curve, T, 1, S, false), p = g.attributes.position;
  for (let i = 0; i <= T; i++) {
    const c = curve.getPointAt(i / T), r = r0 + (r1 - r0) * (i / T) ** 0.8;
    for (let k = 0; k <= S; k++) {
      const j = i * (S + 1) + k, q = r * (1 + 0.10 * Math.sin(k / S * 6.283 * 3 + i * 0.4));
      p.setXYZ(j, c.x + (p.getX(j) - c.x) * q, c.y + (p.getY(j) - c.y) * q, c.z + (p.getZ(j) - c.z) * q);
    }
  }
  g.computeVertexNormals();
  return mesh(g, mat);
}
function buildTree() {
  const g = new THREE.Group(), rnd = createRng(2024), bark = new THREE.MeshStandardMaterial({ map: barkTexture(), roughness: 0.95 }), V = (x, y, z) => new THREE.Vector3(x, y, z);
  g.add(branchTube([V(0, -0.08, 0), V(0.03, 0.5, 0.02), V(-0.03, 1.2, 0.05), V(0.04, 1.9, 0), V(0.02, 2.5, -0.04)], 0.155, 0.075, bark));
  g.add(branchTube([V(0, -0.1, 0), V(0.01, 0.06, 0.005), V(0.02, 0.24, 0.01)], 0.215, 0.13, bark));
  const leaves = [];
  for (let i = 0; i < 13; i++) {
    const a = i * 2.4 + rnd() * 0.5, y = 1.75 + (i / 13) * 0.8, L = 0.8 + rnd() * 0.75, up = 0.35 + rnd() * 0.7;
    const pts = [V(0, y, 0), V(Math.cos(a) * L * 0.4, y + up * 0.35, Math.sin(a) * L * 0.4), V(Math.cos(a) * L, y + up, Math.sin(a) * L)];
    g.add(branchTube(pts, 0.045, 0.010, bark));
    const curve = new THREE.CatmullRomCurve3(pts);
    for (let k = 0; k < 620; k++) {
      const c = curve.getPointAt(0.30 + rnd() * 0.70), r = 0.42 * Math.cbrt(rnd()), th = rnd() * 6.283, ph = Math.acos(2 * rnd() - 1);
      leaves.push(V(c.x + r * Math.sin(ph) * Math.cos(th), c.y + r * Math.cos(ph) * 0.8 + 0.1, c.z + r * Math.sin(ph) * Math.sin(th)));
    }
  }
  g.add(leafCloud(leaves, leafGeometry(0.075, 0.021), rnd, 1, [0.085, 0.165, 0.030]));
  g.position.set(TREE.x, gardenHeight(TREE.x, TREE.z), TREE.z);
  return g;
}
function buildShrubs() {
  const g = new THREE.Group(), geo = leafGeometry(0.042, 0.013), bark = new THREE.MeshStandardMaterial({ color: 0x5b4636, roughness: 0.95 });
  SHRUBS.forEach((s, k) => {
    const rnd = createRng(300 + k), pts = [], y0 = gardenHeight(s.x, s.z);
    for (let i = 0; i < 2700; i++) {
      const th = rnd() * 6.283, u = rnd(), R = s.r * (0.80 + 0.22 * fbm(Math.cos(th) * 2 + 20 + k * 3, u * 4 + Math.sin(th) * 2 + 20)) * (0.72 + 0.28 * Math.sqrt(rnd()));
      const ph = Math.acos(1 - u * 1.12);
      pts.push(new THREE.Vector3(s.x + R * Math.sin(ph) * Math.cos(th), y0 + 0.10 + Math.max(0, R * Math.cos(ph) * 1.15 + 0.05), s.z + R * Math.sin(ph) * Math.sin(th)));
    }
    g.add(leafCloud(pts, geo, rnd, 1, k % 2 ? [0.060, 0.130, 0.035] : [0.095, 0.170, 0.030]));
    for (let i = 0; i < 7; i++) { const a = i * 0.9; const t = branchTube([new THREE.Vector3(0, 0, 0), new THREE.Vector3(Math.cos(a) * s.r * 0.25, s.r * 0.4, Math.sin(a) * s.r * 0.25), new THREE.Vector3(Math.cos(a) * s.r * 0.6, s.r * 0.8, Math.sin(a) * s.r * 0.6)], 0.014, 0.004, bark); t.position.set(s.x, y0, s.z); g.add(t); }
  });
  return g;
}

// ---- KeneLazer cihazı + direğin arkasında 1,8 m yükseklikte iniş platformu ----
function buildDevice(metalPBR, canvasPBR) {
  const g = new THREE.Group(); g.position.set(DEVICE.x, gardenHeight(DEVICE.x, DEVICE.z), DEVICE.z);
  const { hardwareGroup, beaconMat, safetyCone } = buildPhotorealisticHardware(metalPBR);
  safetyCone.visible = false;
  g.add(hardwareGroup, buildRealisticTargetMat(canvasPBR, metalPBR).matGroup);
  const alu = new THREE.MeshStandardMaterial({ color: 0xc4cad2, metalness: 0.45, roughness: 0.38 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x20262f, metalness: 0.4, roughness: 0.55 });
  hardwareGroup.traverse((o) => { if (o.material?.metalness > 0.8) o.material = alu; });
  const X = -0.56, px = PAD.x - DEVICE.x, Y = PAD.y;
  mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.46, 24), alu, X, Y - 0.24, 0, g);                 // direk uzatması
  mesh(new THREE.CylinderGeometry(0.030, 0.030, 0.09, 24), dark, X, 1.37, 0, g);
  // Tırmanma önleyici huni
  const cone = mesh(new THREE.CylinderGeometry(0.030, 0.19, 0.17, 40, 1, true), new THREE.MeshStandardMaterial({ color: 0xbfc6cf, metalness: 0.55, roughness: 0.4, side: THREE.DoubleSide }), X, 1.52, 0, g);
  cone.name = 'huni';
  // Platform: çerçeve, kauçuk yüzey, H işareti, merkezleme rampası, şarj temasları
  const R = 0.34;
  mesh(new THREE.CylinderGeometry(R, R, 0.022, 56), dark, px, Y - 0.013, 0, g);
  const rim = mesh(new THREE.TorusGeometry(R, 0.012, 12, 72), alu, px, Y, 0, g); rim.rotation.x = Math.PI / 2;
  const c = document.createElement('canvas'); c.width = c.height = 512; const q = c.getContext('2d');
  q.fillStyle = '#23282f'; q.fillRect(0, 0, 512, 512); q.strokeStyle = '#e8eaee'; q.lineWidth = 12; q.beginPath(); q.arc(256, 256, 200, 0, 7); q.stroke();
  q.lineWidth = 30; q.beginPath(); q.moveTo(190, 165); q.lineTo(190, 347); q.moveTo(322, 165); q.lineTo(322, 347); q.moveTo(190, 256); q.lineTo(322, 256); q.stroke();
  const top = new THREE.CanvasTexture(c); top.colorSpace = THREE.SRGBColorSpace; top.anisotropy = 8;
  const pad = mesh(new THREE.CircleGeometry(R - 0.012, 56), new THREE.MeshStandardMaterial({ map: top, roughness: 0.88 }), px, Y - 0.001, 0, g, false); pad.rotation.x = -Math.PI / 2;
  const gold = new THREE.MeshStandardMaterial({ color: 0xd9b45a, metalness: 0.9, roughness: 0.28 });
  for (const s of [-1, 1]) mesh(new THREE.BoxGeometry(0.30, 0.004, 0.026), gold, px, Y + 0.001, s * 0.125, g);
  for (const s of [-1, 1]) {
    const a = new THREE.Vector3(X, Y - 0.36, 0), b = new THREE.Vector3(px - 0.10, Y - 0.03, s * 0.19), d = b.clone().sub(a);
    const strut = mesh(new THREE.CylinderGeometry(0.009, 0.009, d.length(), 12), alu, 0, 0, 0, g); strut.position.copy(a.add(b).multiplyScalar(0.5)); strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  }
  mesh(new THREE.BoxGeometry(0.40, 0.030, 0.040), alu, (X + px) / 2, Y - 0.038, 0, g);
  const led = new THREE.MeshStandardMaterial({ color: 0x19e3c8, emissive: 0x19e3c8, emissiveIntensity: 1.6 });
  for (let i = 0; i < 6; i++) { const a = i / 6 * 6.283 + 0.5; mesh(new THREE.SphereGeometry(0.007, 10, 8), led, px + Math.cos(a) * (R - 0.028), Y + 0.002, Math.sin(a) * (R - 0.028), g, false); }
  return { group: g, beaconMat, padLed: led };
}

// ============================================================================
const LIGHT = {
  day: { hdri: 'meadow_day', sun: [2.6, 3.8, 1.9], col: 0xfff3de, int: 2.7, sky: 0xb9dcff, gnd: 0x334020, hemi: 0.45, env: 0.95, fog: 0xa9bccb, exp: 1.04 },
  cloudy: { hdri: 'meadow_cloudy', sun: [1.5, 4.2, 1.4], col: 0xdce6f2, int: 1.05, sky: 0xc5d2df, gnd: 0x2d3623, hemi: 0.72, env: 1.05, fog: 0x9aa9b5, exp: 1.02 },
  dusk: { hdri: 'meadow_dusk', sun: [-3.2, 1.35, 2.2], col: 0xff9a56, int: 1.8, sky: 0x5c73a8, gnd: 0x171d12, hemi: 0.36, env: 0.75, fog: 0x4a4550, exp: 1.10 },
};

/** quality: 1 tam yoğunluk; düşük değer zayıf bilgisayarda çimi seyreltir. */
export async function createGarden(scene, renderer, { quality = 1 } = {}) {
  const aniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const turf = loadPBRSet('grass_turf', 1, 1, aniso), leaves = loadPBRSet('forest_leaves', 1, 1, aniso);
  const metal = loadPBRSet('brushed_metal', 2, 2, aniso), canvas = loadPBRSet('canvas_mat', 3.5, 3.5, aniso);

  // İçeride 10 cm'lik düzgün ızgara, çitin dışında ufka doğru seyrekleşir
  const spread = (t) => { const a = Math.abs(t); return Math.sign(t) * (a < 0.8 ? a * 10 : 8 + ((a - 0.8) / 0.2) ** 2 * 26); };
  const ground = createGround({ height: gardenHeight, turf, leaves, matHalf: -100, maxAniso: aniso, bias: BIAS, seg: 200, spread, farShade: false, tint: [0.62, 0.98, 0.42] });
  ground.setSurface('grass', 0.8);
  scene.add(ground.mesh);

  const uniforms = { uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.4) }, uSunColor: { value: new THREE.Color() }, uWash: { value: new THREE.Vector4() }, uLodGain: { value: 2.0 }, uThick: { value: 1 } };
  const materials = grassMaterials(uniforms), tiles = [], TILE = 1.25;
  const plant = (x, z) => {
    if (onMat(x, z, 0.012) || isPaved(x, z, 0.012)) return 0;
    const tall = tallness(x, z);
    return (1 - bareness(x, z, 0, BIAS) * 0.75) * (1 + tall * 3.3 * (0.75 + 0.5 * fbm(x * 3 + 5, z * 3 + 5)));
  };
  for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) {
    const x0 = GARDEN.x0 + i * TILE, z0 = GARDEN.z0 + j * TILE, cx = x0 + TILE / 2, cz = z0 + TILE / 2;
    const layer = grassLayer({
      count: Math.round(12500 * quality), segs: 4, uniforms, materials, height: gardenHeight, tuft: [4, 6], size: 0.046, width: 0.0038, dryRate: 0.05, seed: 1000 + i * 31 + j * 7, shadow: true,
      place: (rnd) => { const x = x0 + rnd() * TILE, z = z0 + rnd() * TILE, s = plant(x, z); return s && rnd() > bareness(x, z, 0, BIAS) * 0.85 ? { x, z, scale: s } : null; },
    });
    layer.bound(new THREE.Sphere(new THREE.Vector3(cx, 0.1, cz), 1.05));
    scene.add(layer.mesh);
    tiles.push({ ...layer, cx, cz });
    if (j === 7) await new Promise((r) => setTimeout(r));   // sayfa donmasın
  }
  // Çitin dışındaki çayır
  const farParts = Array.from({ length: 10 }, (_, k) => grassLayer({
    count: Math.round(15000 * quality), segs: 3, uniforms, materials, height: gardenHeight, tuft: [6, 8], size: 0.24, width: 0.013, dryRate: 0.20, seed: 991 + k, shadow: false,
    place: (rnd) => { const a = (k + rnd()) * 0.6283, r = 6 + rnd() ** 0.7 * 15, x = Math.cos(a) * r * 1.15, z = Math.sin(a) * r; return Math.abs(x) < 7.7 && z < 5.2 && z > -14 || z < -4.9 && Math.abs(x - 1) < 6 ? null : { x, z, scale: 1 }; },
  }));
  farParts.forEach(({ mesh: m, bound }, k) => { const a = (k + 0.5) * 0.6283; bound(new THREE.Sphere(new THREE.Vector3(Math.cos(a) * 14.5, 0, Math.sin(a) * 13), 11)); scene.add(m); });

  const leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.75, envMapIntensity: 0.4 });
  const dryMat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.85 });
  const stoneMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  const spot = (test) => (r) => { const x = GARDEN.x0 + r() * 15, z = GARDEN.z0 + r() * 10; return !onMat(x, z, 0.04) && !isPaved(x, z, 0.02) && test(x, z, r) ? [x, z] : null; };
  const grey = (lo, hi) => (r) => { const v = lo + r() * (hi - lo); return [v, v, v]; };
  const H = gardenHeight, perches = [];
  const plots = [], put = (m) => { for (const c of cells(m)) { scene.add(c); if (c.castShadow) { c.computeBoundingSphere(); plots.push(c); } } };
  put(scatter(cloverGeometry(), leafMat, 9000, 11, { height: H, tilt: 0.3, scale: (r) => 0.75 + r() * 0.8, tint: grey(0.75, 1.25), place: spot((x, z) => fbm(x * 1.4 + 70, z * 1.4 + 31) > 0.56), shadow: false }));
  put(scatter(plantainGeometry(), leafMat, 260, 17, { height: H, tilt: 0.12, scale: (r) => 0.7 + r() * 0.7, tint: grey(0.8, 1.2), place: spot(() => true) }));
  put(scatter(daisyGeometry(), leafMat, 420, 23, { height: H, tilt: 0.2, scale: (r) => 0.6 + r() * 0.5, place: spot((x, z) => fbm(x * 1.1 + 9, z * 1.1 + 80) > 0.55) }));
  // Başaklar kenelerin pusu yeridir: sapı bilinen her başak bir tünek olarak saklanır
  put(scatter(seedHeadGeometry(), dryMat, 900, 29, {
    height: H, tilt: 0, scale: (r) => { const s = 0.75 + r() * 0.6; perches[perches.length - 1].s = s; return s; },
    tint: (r) => { const v = 0.8 + r() * 0.4; return [v, v * 0.98, v * 0.9]; },
    place: (r) => { const p = spot((x, z) => tallness(x, z) > 0.45)(r); if (p) perches.push({ x: p[0], z: p[1], y: H(...p) }); return p; },
  }));
  // Yerdeki döküntü
  const straw = new Mini(); straw.leaf(0, 1, (t) => 0.030 * (1 - 0.6 * t), (t) => 0.05 * Math.sin(t * 3.1), [1, 1, 1], { base: [-0.5, 0, 0], segs: 4, fold: 0.4 });
  const twig = new Mini(); twig.stem([[-0.5, 0.03, 0], [-0.25, 0.05, 0.03], [0, 0.035, 0.01], [0.22, 0.06, -0.03], [0.5, 0.03, -0.01]], 0.028, [1, 1, 1], 6);
  const dead = createLeafModel(), nearTree = (x, z) => Math.hypot(x - TREE.x, z - TREE.z);
  put(scatter(straw.build(), dryMat, 5200, 41, { height: H, lift: 0.0012, tilt: 0.1, shadow: false, place: spot(() => true), scale: (r) => [0.012 + r() * r() * 0.055, 0.03, 0.028 + r() * 0.02], tint: (r) => { const v = 0.55 + r() * 0.5; return [0.36 * v, 0.275 * v, 0.155 * v]; } }));
  put(scatter(twig.build(), dryMat, 260, 43, { height: H, lift: 0.001, tilt: 0.06, place: spot((x, z, r) => r() < 1.3 - nearTree(x, z) * 0.35), scale: (r) => { const l = 0.03 + r() * 0.08; return [l, l * 0.8, l]; }, tint: (r) => { const v = 0.6 + r() * 0.5; return [0.20 * v, 0.145 * v, 0.10 * v]; } }));
  put(scatter(dead.mesh.geometry, dead.material, 420, 47, { height: H, lift: 0.004, tilt: 0.25, shadow: false, place: spot((x, z, r) => r() < 1.25 - nearTree(x, z) * 0.30 || r() < 0.03), scale: (r) => 0.028 + r() * 0.035, tint: (r) => { const v = 0.6 + r() * 0.5; return [v, v * 0.95, v * 0.9]; } }));
  for (const [i, [count, r0, r1, col, rough]] of [[260, 0.004, 0.014, [0.36, 0.33, 0.28], 0.10], [1500, 0.002, 0.007, [0.150, 0.098, 0.060], 0.42]].entries()) {
    put(scatter(rockGeometry(i + 1, rough), stoneMat, count, 60 + i, { height: H, tilt: 0.5, place: spot((x, z) => i === 0 || bareness(x, z, 0, BIAS) > 0.3), scale: (r) => { const s = r0 + r() ** 2.4 * (r1 - r0); return [s * (0.8 + r() * 0.5), s, s * (0.8 + r() * 0.5)]; }, tint: (r) => { const v = 0.75 + r() * 0.5; return col.map((q) => q * v); } }));
  }

  const device = buildDevice(metal, canvas);
  scene.add(buildFence(), buildHouse(), buildPath(), buildTree(), buildShrubs(), device.group);

  // ---- Işık: gölge haritası bütün bahçeyi kaplar ----
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { near: 1, far: 30, left: -9.5, right: 9.5, top: 8, bottom: -8 });
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.006;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x334020, 0.5);
  scene.add(sun, sun.target, hemi);
  const pmrem = new THREE.PMREMGenerator(renderer), skies = new Map();
  let preset = null;
  async function setLight(name) {
    const L = LIGHT[name]; preset = name;
    const dir = new THREE.Vector3(...L.sun).normalize();
    sun.position.copy(dir).multiplyScalar(15); sun.color.setHex(L.col); sun.intensity = L.int;
    hemi.color.setHex(L.sky); hemi.groundColor.setHex(L.gnd); hemi.intensity = L.hemi;
    renderer.toneMappingExposure = L.exp;
    scene.fog = new THREE.FogExp2(L.fog, 0.022);
    uniforms.uSunDir.value.copy(dir); uniforms.uSunColor.value.setHex(L.col).multiplyScalar(L.int * 0.42);
    if (!skies.has(name)) {
      const raw = await new RGBELoader().loadAsync(`/static/hdri/${L.hdri}.hdr`);
      raw.mapping = THREE.EquirectangularReflectionMapping;
      skies.set(name, { env: pmrem.fromEquirectangular(raw).texture, raw });
    }
    if (preset !== name) return;
    scene.environment = skies.get(name).env; scene.environmentIntensity = L.env;
    scene.background = skies.get(name).raw; scene.backgroundBlurriness = 0.02;
  }

  return {
    perches, device, setLight, height: gardenHeight,
    /** Aşağı bakan drone kamerası çitin dışını görmez. */
    setFar(on) { for (const f of farParts) f.mesh.visible = on; },
    setTime(t) { uniforms.uTime.value = t; },
    setWash(x, y, z, power) { uniforms.uWash.value.set(x, y, z, power); },
    /** Her çizimden önce: karoların yoğunluğunu bakış noktasına göre ayarlar. */
    setView(p, focus = null, thin = 1) {
      // Seyreltilen çimde yaprak genişler: örtü aynı kalır, yalnız çizilen yaprak azalır
      uniforms.uThick.value = thin ** -0.75;
      for (const f of farParts) f.setCount(thin);
      for (const m of plots) { const s = m.boundingSphere; m.castShadow = Math.hypot(s.center.x - p.x, s.center.z - p.z) < s.radius + 2.0; }     // uzaktaki küçük bitkinin gölgesi seçilmez
      for (const t of tiles) {
        const d = Math.hypot(t.cx - p.x, Math.max(0, p.y - 0.8), t.cz - p.z);
        t.mesh.renderOrder = d * 0.01;                        // yakındaki ot önce: arkasında kalanlar boyanmaz
        t.setCount(Math.min(1, Math.max(0.16, 1.28 - d / 6.5)) * thin, d > 2.6);
        t.mesh.castShadow = d < 3.2 || (focus && Math.hypot(t.cx - focus.x, t.cz - focus.z) < 1.6);
      }
    },
  };
}
