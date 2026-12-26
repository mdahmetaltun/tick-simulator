import * as THREE from './vendor/three.module.min.js';
import { bareness } from './meadow_ground.js';
import { fbm, noise, hash2 } from './creature_kit.js';
import { createLeafModel } from './insect_models.js';

// ============================================================================
// Bitki örtüsü (meadow_plants.js): çimen, başak, yonca, papatya, saman, taş
// Çimen yaprakları gölge alır, gölge düşürür ve arkadan ışıkta parlar.
// Tüm türler InstancedMesh/InstancedBufferGeometry'dir: tür başına tek çizim.
// ============================================================================

export function createRng(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

// ---- Çimen yaprağı: kökte dar kın, ortada geniş, uzun sivri uç ----
function bladeGeometry(segs) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const w = 0.5 * Math.min(1, 0.55 + t * 2.2) * Math.pow(1 - t, 0.62) * (t > 0.999 ? 0 : 1);
    pos.push(-w, t, 0, w, t, 0);
    uv.push(0, t, 1, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2);
    if (i < segs - 1) idx.push(a + 1, a + 3, a + 2);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// iRoot: kök konumu + yön · iShape: boy, en, eğiklik, faz
const BLADE_VERTEX = /* glsl */ `
  attribute vec4 iRoot; attribute vec4 iShape; attribute vec3 iTint;
  uniform float uTime, uLodGain, uThick;
  uniform vec4 uWash;                      // pervane rüzgârı: konum (xyz) + güç
  float gWide = 1.0;                       // uzaktaki seyrek yaprakları genişletir
  varying vec3 vTint; varying float vT; varying float vS; varying vec3 vWP;
  vec3 bladeN;
  vec3 blade() {
    float t = uv.y, h = iShape.x;
    float gust = sin(iRoot.x * 1.8 + iRoot.z * 1.1 + uTime * 1.5) + 0.45 * sin(iRoot.x * 4.3 - iRoot.z * 3.1 + uTime * 2.7);
    float bend = iShape.z + gust * 0.045 + sin(uTime * 4.6 + iShape.w * 40.0) * 0.012;
    // Yay boyunca ilerleyen yaprak: boyu korunur, ucu yere döner
    float a = bend * t * 1.9;
    float s = max(abs(bend * 1.9), 0.001) * sign(bend + 0.0001);
    float y = h * sin(a) / s, f = h * (1.0 - cos(a)) / s;
    float twist = (iShape.w - 0.5) * 1.6 * t;
    float w = position.x * iShape.y * gWide * uThick;
    vec3 p = vec3(w * cos(twist), y, f + w * sin(twist));
    vec3 n = normalize(vec3(position.x * 1.5 - sin(twist) * 0.6, sin(a) + 0.55, -cos(a) * 0.8));
    float c = cos(iRoot.w), d = sin(iRoot.w);
    p.xz = mat2(c, -d, d, c) * p.xz; n.xz = mat2(c, -d, d, c) * n.xz;
    p.x += gust * 0.05 * h * t * t;
    if (uWash.w > 0.001) {
      // Yere çarpıp yana yayılan hava: tam altta zayıf, çevresinde güçlü
      vec2 away = iRoot.xz - uWash.xz;
      float r = length(away), k = r / 0.24;
      float push = uWash.w * k * exp(1.0 - k) * (0.78 + 0.22 * sin(uTime * 21.0 + iShape.w * 40.0 - r * 18.0));
      p.xz += away / max(r, 0.02) * push * h * t * 0.85;
      p.y *= 1.0 - 0.42 * push * t;
    }
    bladeN = n;
    return p + iRoot.xyz;
  }
`;

export function grassMaterials(uniforms) {
  const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.78, metalness: 0, envMapIntensity: 0.38 });
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${BLADE_VERTEX}`)
      .replace('#include <beginnormal_vertex>', 'gWide = 1.0 + uLodGain * smoothstep(2.0, 9.0, distance(cameraPosition, iRoot.xyz)); vec3 bladeP = blade(); vec3 objectNormal = bladeN;')
      .replace('#include <begin_vertex>', 'vec3 transformed = bladeP; vTint = iTint; vT = uv.y; vS = uv.x; vWP = bladeP;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTint; varying float vT; varying float vS; varying vec3 vWP;
        uniform vec3 uSunDir, uSunColor;`)
      .replace('#include <map_fragment>', `
        // Kökte soluk kın, ortada canlı renk, uçta hafif kuruma; boyuna damarlar
        vec3 sheath = mix(vTint, vec3(0.21, 0.22, 0.085), 0.50);
        vec3 tip = mix(vTint, vec3(0.24, 0.21, 0.055), 0.35);
        vec3 bc = mix(sheath, vTint, smoothstep(0.02, 0.28, vT));
        bc = mix(bc, tip, smoothstep(0.72, 1.0, vT));
        float vein = 0.90 + 0.10 * cos(vS * 44.0);
        float rib = 1.0 + 0.22 * exp(-pow((vS - 0.5) * 9.0, 2.0));
        float occ = mix(0.26, 1.0, smoothstep(0.0, 0.62, vT));
        diffuseColor.rgb = bc * vein * rib * occ;`)
      // İki yüz de aynı yumuşak normali kullanır: arka yüzler kararmaz
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 vDir = normalize(cameraPosition - vWP);
        float through = pow(max(dot(-vDir, uSunDir), 0.0), 2.5) * 0.75 + 0.09;
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.95, 1.20, 0.30) * uSunColor * through * smoothstep(0.1, 0.8, vT);`);
  };
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depth.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${BLADE_VERTEX}`)
      .replace('#include <begin_vertex>', 'vec3 transformed = blade(); vTint = iTint; vT = uv.y; vS = uv.x; vWP = transformed;');
  };
  return { material, depth };
}

const GREENS = [[0.080, 0.165, 0.022], [0.110, 0.200, 0.028], [0.062, 0.130, 0.024], [0.150, 0.215, 0.036]];
const DRY = [[0.27, 0.20, 0.080], [0.21, 0.145, 0.060], [0.31, 0.245, 0.110]];

// place(rnd) → { x, z, scale } veya null; tutam tutam yerleştirir
export function grassLayer({ count, segs, uniforms, height, place, tuft, size, width, dryRate, seed, shadow, materials = null }) {
  const g = bladeGeometry(segs), lite = bladeGeometry(2), rnd = createRng(seed);
  const root = new Float32Array(count * 4), shape = new Float32Array(count * 4), tint = new Float32Array(count * 3);
  let n = 0, guard = 0;
  while (n < count && guard++ < count * 6) {
    const c = place(rnd);
    if (!c) continue;
    const blades = tuft[0] + Math.floor(rnd() * tuft[1]);
    const green = GREENS[Math.floor(rnd() * GREENS.length)], dryTuft = rnd() < dryRate * 0.6;
    const tall = 0.62 + 0.75 * fbm(c.x * 2.6 + 40, c.z * 2.6 + 9) + rnd() * 0.22;
    for (let b = 0; b < blades && n < count; b++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * 0.018 * (0.6 + c.scale);
      const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
      root.set([x, height(x, z) - 0.002, z, Math.PI / 2 - a + (rnd() - 0.5) * 1.5], n * 4);
      const h = size * tall * c.scale * (0.45 + rnd() * 0.75);
      const thin = rnd();
      shape.set([h, width * (thin < 0.45 ? 0.42 + rnd() * 0.25 : 0.75 + rnd() * 0.55), 0.24 + rnd() * rnd() * 1.15, rnd()], n * 4);
      const dry = dryTuft || rnd() < dryRate, src = dry ? DRY[Math.floor(rnd() * 3)] : green;
      const v = 0.78 + rnd() * 0.44;
      tint.set([src[0] * v * (0.9 + rnd() * 0.25), src[1] * v, src[2] * v * (0.8 + rnd() * 0.4)], n * 3);
      n++;
    }
  }
  // Yoğunluk kaydırıcısı baştan keserek azaltır: sıra rastgele olmalı ki her yer eşit seyrelsin
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    for (const [arr, w] of [[root, 4], [shape, 4], [tint, 3]]) {
      for (let k = 0; k < w; k++) { const t = arr[i * w + k]; arr[i * w + k] = arr[j * w + k]; arr[j * w + k] = t; }
    }
  }
  for (const [name, arr, w] of [['iRoot', root, 4], ['iShape', shape, 4], ['iTint', tint, 3]]) { const a = new THREE.InstancedBufferAttribute(arr, w); g.setAttribute(name, a); lite.setAttribute(name, a); }
  g.instanceCount = n;
  const { material, depth } = materials || grassMaterials(uniforms);
  const mesh = new THREE.Mesh(g, material);
  mesh.customDepthMaterial = depth;
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  // Uzaktan bakılan yaprak iki parçayla çizilir: biçimi aynı görünür, köşe sayısı yarıya iner
  return { mesh, setCount(f, far = false) { mesh.geometry = far ? lite : g; mesh.geometry.instanceCount = Math.round(n * f); mesh.visible = f > 0; }, bound(s) { g.boundingSphere = lite.boundingSphere = s; mesh.frustumCulled = true; } };
}

// ---- Küçük geometri kurucusu: renkli üçgen listesi ----
export class Mini {
  constructor() { this.p = []; this.c = []; this.i = []; }
  v(x, y, z, c) { this.p.push(x, y, z); this.c.push(...c); return this.p.length / 3 - 1; }
  tri(a, b, c) { this.i.push(a, b, c); }
  stem(pts, r, c, sides = 4) {
    const first = this.p.length / 3;
    pts.forEach(([x, y, z], k) => {
      const q = r * (1 - 0.45 * (k / (pts.length - 1)));
      for (let s = 0; s < sides; s++) { const a = (s / sides) * 6.2832; this.v(x + Math.cos(a) * q, y, z + Math.sin(a) * q, c); }
    });
    for (let k = 0; k < pts.length - 1; k++) for (let s = 0; s < sides; s++) {
      const a = first + k * sides + s, b = first + k * sides + ((s + 1) % sides);
      this.tri(a, a + sides, b); this.tri(b, a + sides, b + sides);
    }
  }
  // Kavisli yaprak şeridi: genişlik(t), yükselme(t); yön = açı
  leaf(ang, len, widthOf, riseOf, col, { base = [0, 0, 0], segs = 6, fold = 0.25 } = {}) {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    let prev = null;
    for (let k = 0; k <= segs; k++) {
      const t = k / segs, w = widthOf(t), y = base[1] + riseOf(t), d = t * len, c = typeof col === 'function' ? col(t) : col;
      const at = (s, up) => this.v(base[0] + ca * d - sa * s, y + up, base[2] + sa * d + ca * s, up ? c : c.map((q) => q * 1.18));
      const row = [at(-w, w * fold), at(0, 0), at(w, w * fold)];
      if (prev) for (const j of [0, 1]) { this.tri(prev[j], prev[j + 1], row[j]); this.tri(prev[j + 1], row[j + 1], row[j]); }
      prev = row;
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    return g;
  }
}

export function cloverGeometry() {
  const m = new Mini(), stem = [0.16, 0.20, 0.06];
  m.stem([[0, 0, 0], [0.002, 0.012, 0.001], [0.001, 0.026, 0.003]], 0.0006, stem);
  for (let k = 0; k < 3; k++) {
    m.leaf(k * 2.094 + 0.3, 0.0115, (t) => 0.0056 * Math.sin(Math.PI * Math.min(0.92, t * 0.80 + 0.06)), (t) => 0.0022 * Math.sin(t * 2.4),
      (t) => (t > 0.42 && t < 0.62 ? [0.20, 0.27, 0.13] : [0.070, 0.150, 0.035]), { base: [0.001, 0.026, 0.003], segs: 6, fold: 0.18 });
  }
  return m.build();
}

export function plantainGeometry() {
  const m = new Mini(), rnd = createRng(77);
  for (let k = 0; k < 9; k++) {
    const L = 0.040 + rnd() * 0.034, h = 0.010 + rnd() * 0.016;
    m.leaf(k * 2.4 + rnd() * 0.4, L, (t) => 0.0098 * Math.sin(Math.PI * Math.pow(t, 0.72)) * (0.9 + rnd() * 0.12) + 0.0012 * (1 - t), (t) => h * Math.sin(t * 2.5) + 0.002,
      (t) => [0.085 + t * 0.03, 0.155 + t * 0.02, 0.040], { segs: 8, fold: 0.30 });
  }
  return m.build();
}

export function daisyGeometry() {
  const m = new Mini(), rnd = createRng(31);
  const H = 0.085, top = [0.006, H, 0.004];
  m.stem([[0, 0, 0], [0.002, H * 0.4, 0.001], [0.004, H * 0.75, 0.003], top], 0.0009, [0.13, 0.20, 0.06], 5);
  for (let k = 0; k < 17; k++) {
    m.leaf((k / 17) * 6.283 + rnd() * 0.12, 0.0085 + rnd() * 0.0015, (t) => 0.0013 * Math.sin(Math.PI * Math.min(0.9, t * 0.75 + 0.15)), (t) => 0.0014 * Math.sin(t * 2.2) - 0.0008 * t,
      (t) => [0.80, 0.80, 0.76].map((q) => q * (0.78 + 0.22 * t)), { base: [top[0], top[1] + 0.0006, top[2]], segs: 4, fold: 0.35 });
  }
  const c = m.v(top[0], top[1] + 0.0032, top[2], [0.80, 0.52, 0.04]);
  let prev = null, firstV = null;
  for (let k = 0; k <= 10; k++) {
    const a = (k / 10) * 6.283, q = m.v(top[0] + Math.cos(a) * 0.0032, top[1] + 0.001, top[2] + Math.sin(a) * 0.0032, [0.62, 0.36, 0.03]);
    if (prev !== null) m.tri(c, q, prev);
    prev = q; firstV ??= q;
  }
  for (let k = 0; k < 6; k++) m.leaf(k * 1.05, 0.026, (t) => 0.0042 * Math.sin(Math.PI * Math.pow(t, 1.5)) + 0.0008, (t) => 0.006 * Math.sin(t * 2.4), [0.09, 0.16, 0.045], { segs: 5 });
  return m.build();
}

export function seedHeadGeometry() {
  const m = new Mini(), rnd = createRng(53), H = 0.205;
  const at = (t) => [0.030 * t * t, H * t, 0.010 * t * t];
  m.stem([0, 0.25, 0.5, 0.75, 1].map(at), 0.0009, [0.34, 0.30, 0.13]);
  for (let k = 0; k < 34; k++) {
    const t = 0.74 + (k / 34) * 0.27, b = at(t), a = k * 2.4;
    m.leaf(a, 0.0075 * (1.1 - (t - 0.74) * 1.8), (q) => 0.0011 * Math.sin(Math.PI * Math.min(0.95, q + 0.08)), (q) => q * 0.0085, [0.33 + rnd() * 0.08, 0.255 + rnd() * 0.05, 0.11], { base: b, segs: 2, fold: 0.5 });
  }
  m.leaf(0.8, 0.075, (t) => 0.0017 * (1 - t * t), (t) => 0.075 + 0.045 * Math.sin(t * 2.6), [0.17, 0.21, 0.06], { base: [0.002, 0, 0], segs: 6 });
  return m.build();
}

export function rockGeometry(seed, rough) {
  const g = new THREE.IcosahedronGeometry(1, 3), p = g.attributes.position, c = [];
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    const big = fbm(v.x * 1.1 + seed * 7 + 20, v.y * 1.1 + v.z * 1.7 + 20), fine = noise(v.x * 6 + 50 + seed, v.y * 6 + v.z * 5 + 50);
    v.multiplyScalar(0.72 + big * 0.55 + (fine - 0.5) * rough);
    p.setXYZ(i, v.x, Math.max(v.y * 0.68, -0.28), v.z);
    const q = 0.72 + fine * 0.4 + big * 0.2;
    c.push(q, q * 0.98, q * 0.95);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  return g;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

// opts.place(rnd) → [x, z] veya null
export function scatter(geometry, material, count, seed, { place, height, scale, tilt = 0.15, lift = 0, tint = null, shadow = true }) {
  const mesh = new THREE.InstancedMesh(geometry, material, count), rnd = createRng(seed);
  let n = 0, guard = 0;
  while (n < count && guard++ < count * 30) {
    const at = place(rnd);
    if (!at) continue;
    const s = scale(rnd);
    _s.set(...(Array.isArray(s) ? s : [s, s, s]));
    _e.set((rnd() - 0.5) * 2 * tilt, rnd() * Math.PI * 2, (rnd() - 0.5) * 2 * tilt);
    _p.set(at[0], height(at[0], at[1]) + lift, at[1]);
    mesh.setMatrixAt(n, _m.compose(_p, _q.setFromEuler(_e), _s));
    if (tint) mesh.setColorAt(n, _c.setRGB(...tint(rnd)));
    n++;
  }
  mesh.count = n;
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

export function createVegetation({ height, matHalf }) {
  const group = new THREE.Group();
  const uniforms = { uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.4) }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uWash: { value: new THREE.Vector4() }, uLodGain: { value: 0 }, uThick: { value: 1 } };
  const offMat = (x, z, pad) => Math.max(Math.abs(x), Math.abs(z)) > matHalf + pad;
  const disc = (rnd, r0, r1, power) => {
    const a = rnd() * Math.PI * 2, r = r0 + Math.pow(rnd(), power) * (r1 - r0);
    return [Math.cos(a) * r, Math.sin(a) * r];
  };
  // Çıplak toprakta çimen seyrekleşir ve kısalır; mat kenarında kısa kalır
  const placeGrass = (r0, r1, power, pad) => (rnd) => {
    const [x, z] = disc(rnd, r0, r1, power);
    if (!offMat(x, z, pad)) return null;
    const bare = bareness(x, z, matHalf);
    if (rnd() < bare * 0.93) return null;
    const near = Math.max(Math.abs(x), Math.abs(z)) - matHalf;
    return { x, z, scale: (1 - bare * 0.45) * (0.42 + 0.58 * Math.min(1, near / 0.42)) };
  };

  const near = grassLayer({ count: 105000, segs: 5, uniforms, height, place: placeGrass(0.34, 2.1, 0.62, 0.010), tuft: [5, 9], size: 0.150, width: 0.0044, dryRate: 0.10, seed: 4452, shadow: true });
  const far = grassLayer({ count: 85000, segs: 3, uniforms, height, place: placeGrass(1.9, 6.6, 0.72, 0.1), tuft: [6, 8], size: 0.175, width: 0.0085, dryRate: 0.10, seed: 991, shadow: false });
  // Mat kaldırıldığında ortadaki kısa çayır
  const inner = grassLayer({
    count: 9500, segs: 4, uniforms, height, tuft: [4, 6], size: 0.052, width: 0.0034, dryRate: 0.16, seed: 773, shadow: true,
    place: (rnd) => {
      const x = (rnd() * 2 - 1) * (matHalf + 0.03), z = (rnd() * 2 - 1) * (matHalf + 0.03), bare = bareness(x, z);
      return rnd() < bare * 0.9 ? null : { x, z, scale: 1 - bare * 0.4 };
    },
  });
  group.add(near.mesh, far.mesh, inner.mesh);

  const leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.75, envMapIntensity: 0.4 });
  const dryMat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.85 });
  const stoneMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });

  const cloverPatch = (x, z) => fbm(x * 1.9 + 70, z * 1.9 + 31) > 0.53;
  const plants = [
    scatter(cloverGeometry(), leafMat, 3200, 11, {
      height, scale: (r) => 0.65 + r() * 0.75, tilt: 0.3, tint: (r) => { const v = 0.75 + r() * 0.5; return [v, v, v]; },
      place: (r) => { const [x, z] = disc(r, 0.36, 1.9, 0.6); return offMat(x, z, 0.012) && cloverPatch(x, z) && bareness(x, z, matHalf) < 0.7 ? [x, z] : null; },
    }),
    scatter(plantainGeometry(), leafMat, 85, 17, {
      height, scale: (r) => 0.7 + r() * 0.8, tilt: 0.12, tint: (r) => { const v = 0.8 + r() * 0.4; return [v, v, v * 0.95]; },
      place: (r) => { const [x, z] = disc(r, 0.42, 2.3, 0.6); return offMat(x, z, 0.06) ? [x, z] : null; },
    }),
    scatter(daisyGeometry(), leafMat, 95, 23, {
      height, scale: (r) => 0.65 + r() * 0.6, tilt: 0.2,
      place: (r) => { const [x, z] = disc(r, 0.5, 3.2, 0.7); return offMat(x, z, 0.09) && fbm(x * 1.3 + 9, z * 1.3 + 80) > 0.5 && bareness(x, z) < 0.6 ? [x, z] : null; },
    }),
    scatter(seedHeadGeometry(), dryMat, 420, 29, {
      height, scale: (r) => 0.7 + r() * 0.65, tilt: 0.2, tint: (r) => { const v = 0.8 + r() * 0.4; return [v, v * (0.92 + r() * 0.12), v * 0.9]; },
      place: (r) => { const [x, z] = disc(r, 0.75, 4.6, 0.8); return bareness(x, z) < 0.75 ? [x, z] : null; },
    }),
  ];

  // ---- Yerdeki döküntü: saman, dal, kuru yaprak, kesek, taş ----
  const straw = new Mini();
  straw.leaf(0, 1, (t) => 0.030 * (1 - 0.6 * t), (t) => 0.05 * Math.sin(t * 3.1), [1, 1, 1], { base: [-0.5, 0, 0], segs: 4, fold: 0.4 });
  const twig = new Mini();
  twig.stem([[-0.5, 0.03, 0], [-0.25, 0.05, 0.03], [0, 0.035, 0.01], [0.22, 0.06, -0.03], [0.5, 0.03, -0.01]], 0.028, [1, 1, 1], 6);
  twig.stem([[0.02, 0.04, 0.01], [0.14, 0.08, 0.10], [0.24, 0.06, 0.19]], 0.016, [1, 1, 1], 5);
  const leaf = createLeafModel();
  const around = (r1, pad, power = 0.6) => (r) => { const [x, z] = disc(r, 0.30, r1, power); return offMat(x, z, pad) ? [x, z] : null; };
  const litter = [
    scatter(straw.build(), dryMat, 3000, 41, {
      height, lift: 0.0012, tilt: 0.10, shadow: false, place: around(2.0, 0.02),
      scale: (r) => { const l = 0.014 + r() * r() * 0.070; return [l, 0.03, 0.030 + r() * 0.025]; },
      tint: (r) => { const v = 0.55 + r() * 0.55; return [0.36 * v, 0.275 * v, 0.155 * v]; },
    }),
    scatter(twig.build(), dryMat, 110, 43, {
      height, lift: 0.001, tilt: 0.06, place: around(2.2, 0.05), scale: (r) => { const l = 0.035 + r() * 0.085; return [l, l * 0.8, l]; },
      tint: (r) => { const v = 0.6 + r() * 0.5; return [0.20 * v, 0.145 * v, 0.10 * v]; },
    }),
    scatter(leaf.mesh.geometry, leaf.material, 55, 47, {
      height, lift: 0.001, tilt: 0.25, place: around(2.2, 0.05), scale: (r) => 0.028 + r() * 0.034,
      tint: (r) => { const v = 0.6 + r() * 0.5; return [v, v * 0.95, v * 0.9]; },
    }),
  ];
  for (const [i, [count, r0, r1, col, rough]] of [[90, 0.004, 0.017, [0.36, 0.33, 0.28], 0.10], [70, 0.004, 0.013, [0.26, 0.25, 0.235], 0.08], [420, 0.002, 0.009, [0.150, 0.098, 0.060], 0.42]].entries()) {
    litter.push(scatter(rockGeometry(i + 1, rough), stoneMat, count, 60 + i, {
      height, tilt: 0.5, place: (r) => { const p = around(2.1, 0.03)(r); return p && (i < 2 || bareness(p[0], p[1], matHalf) > 0.35) ? p : null; },
      scale: (r) => { const s = r0 + Math.pow(r(), 2.4) * (r1 - r0); return [s * (0.8 + r() * 0.5), s, s * (0.8 + r() * 0.5)]; },
      tint: (r) => { const v = 0.75 + r() * 0.5; return col.map((q) => q * v); },
    }));
  }
  group.add(...plants, ...litter);
  const full = plants.map((m) => m.count);

  return {
    group,
    setDensity(density, surface) {
      near.setCount(density); far.setCount(density);
      inner.setCount(surface === 'mat' ? 0 : surface === 'grass' ? Math.max(0.25, density) : density * 0.5);
      plants.forEach((m, i) => { m.count = Math.round(full[i] * Math.min(1, density * 1.15)); });
    },
    setSun(dir, colorHex, strength) {
      uniforms.uSunDir.value.copy(dir);
      uniforms.uSunColor.value.setHex(colorHex).multiplyScalar(strength);
    },
    setTime(t) { uniforms.uTime.value = t; },
  };
}
