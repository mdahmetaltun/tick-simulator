import * as THREE from './vendor/three.module.min.js';

// ============================================================================
// Canlı Modelleme Kiti (creature_kit.js)
// Kene ve böcek modellerinin ortak yapı taşları: gürültü, kapalı gövde/tüp/kıl
// geometrisi, kodla doku üretimi, bacak duruşu ve tek SkinnedMesh'e bağlama.
// ============================================================================

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const bump = (d, w) => Math.exp(-(d * d) / (w * w));   // d=0'da 1 olan yumuşak tepe
export const mixRgb = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const rgb = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
export const color = (hex) => new THREE.Color(hex);

// ---- Gürültü (deterministik: her açılışta aynı canlı) ----

export function hash2(ix, iy) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function noise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(
    lerp(hash2(ix, iy), hash2(ix + 1, iy), u),
    lerp(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), u), v);
}
export const fbm = (x, y) => noise(x, y) * 0.55 + noise(x * 2.1 + 7, y * 2.1) * 0.28 + noise(x * 4.3, y * 4.3 + 3) * 0.17;

// Kitin noktacıkları (punctation): hücre başına en fazla bir çukur → 0..1
export function pits(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let best = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i, cy = iy + j;
      const r = 0.14 + hash2(cx + 91, cy) * 0.24;
      const dx = cx + hash2(cx, cy) - x, dy = cy + hash2(cx, cy + 57) - y;
      best = Math.max(best, 1 - smooth(r * 0.35, r, Math.hypot(dx, dy)));
    }
  }
  return best;
}

// ---- Geometri ----

// Kılların örneklediği nötr atlas noktası (bake() burayı açık gri doldurur)
const hairUV = [0.995, 0.004];

export class MeshBuilder {
  constructor() { this.pos = []; this.uv = []; this.col = []; this.bone = []; this.idx = []; }

  vertex(x, y, z, u, v, c, bone) {
    this.pos.push(x, y, z); this.uv.push(u, v); this.col.push(c.r, c.g, c.b); this.bone.push(bone);
    return this.pos.length / 3 - 1;
  }

  // rows × cols köşe ızgarası; wrap: sütunlar kapalı halka oluşturur
  grid(first, rows, cols, wrap, flip) {
    const n = wrap ? cols : cols - 1;
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < n; c++) {
        const a = first + r * cols + c, b = first + r * cols + ((c + 1) % cols);
        const d = a + cols, e = b + cols;
        if (flip) this.idx.push(a, d, b, b, d, e); else this.idx.push(a, b, d, b, e, d);
      }
    }
  }

  // uvOf(a, i) verilirse dikey/yatay doku koordinatını o belirler
  // rings: { c: merkez, r: [dikey, yatay] yarıçap, col } dizisi boyunca tüp.
  // axis: tüpün ilerleme yönü; kesit up/side düzlemindedir.
  tube(rings, dir, bone, segs = 8, uvOf = null) {
    const D = new THREE.Vector3(...dir).normalize();
    const S = new THREE.Vector3(0, 1, 0).cross(D).normalize();
    const U = D.clone().cross(S);
    const first = this.pos.length / 3;
    let travelled = (first * 0.0137) % 1;
    rings.forEach((ring, i) => {
      if (i) travelled += Math.hypot(...ring.c.map((v, k) => v - rings[i - 1].c[k])) * 2.2;
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const cu = Math.cos(a) * ring.r[0], cs = Math.sin(a) * ring.r[1];
        const px = ring.c[0] + U.x * cu + S.x * cs;
        const py = ring.c[1] + U.y * cu + S.y * cs;
        const pz = ring.c[2] + U.z * cu + S.z * cs;
        const uv = uvOf ? uvOf(a, i, px, pz) : [0.875 + 0.105 * Math.cos(a), travelled];
        this.vertex(px, py, pz, uv[0], uv[1], ring.col, bone);
      }
    });
    this.grid(first, rings.length, segs, true, true);
  }

  ellipsoid(c, r, col, bone, segs = 10, rows = 7, uvOf = null) {
    const rings = [];
    for (let i = 0; i < rows; i++) {
      const a = (i / (rows - 1)) * Math.PI, k = Math.max(0.02, Math.sin(a));
      rings.push({ c: [c[0], c[1], c[2] - Math.cos(a) * r[2]], r: [r[1] * k, r[0] * k], col });
    }
    this.tube(rings, [0, 0, 1], bone, segs, uvOf);
  }

  // Kapalı gövde: enine kesitleri mercek biçimli, boyuna profili fonksiyonla verilen hacim.
  // half/top/belly(t): yarı genişlik ve yükseklikler · uvOf(x, t, z) · disp(x, t): sırt kabartması
  loft({ z0, len, y, half, top, belly, uvOf, bone = 0, rows = 32, cols = 36, col, under, power = 2.3, soft = 0.72, disp = null }) {
    const first = this.pos.length / 3;
    for (let r = 0; r < rows; r++) {
      const t = Math.min(0.9995, Math.max(0.0005, (1 - Math.cos((Math.PI * r) / (rows - 1))) / 2));
      const w = half(t), z = z0 + t * len, yc = typeof y === 'function' ? y(t) : y;
      for (let c = 0; c < cols; c++) {
        const a = (c / cols) * Math.PI * 2, q = Math.cos(a), x = q * w;
        const isTop = Math.sin(a) >= 0;
        const lens = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(q), power)), soft);
        let dy = isTop ? top(t) * lens : -belly(t) * Math.pow(lens, 0.8);
        if (disp && isTop) dy += disp(x, t) * smooth(0, 0.25, lens);
        const uv = uvOf(x, t, z);
        this.vertex(x, yc + dy, z, uv[0], uv[1], isTop ? col : (under || col), bone);
      }
    }
    this.grid(first, rows, cols, true, false);
  }

  // Üç yüzlü ince kıl (seta)
  seta(base, tip, w, col, bone) {
    const first = this.pos.length / 3;
    const D = new THREE.Vector3(...tip).sub(new THREE.Vector3(...base)).normalize();
    const S = new THREE.Vector3(0.31, 0.17, 0.93).cross(D).normalize();
    const U = D.clone().cross(S);
    for (let k = 0; k < 3; k++) {
      const cu = Math.cos((k / 3) * Math.PI * 2) * w, cs = Math.sin((k / 3) * Math.PI * 2) * w;
      this.vertex(base[0] + U.x * cu + S.x * cs, base[1] + U.y * cu + S.y * cs, base[2] + U.z * cu + S.z * cs, hairUV[0], hairUV[1], col, bone);
    }
    this.vertex(...tip, hairUV[0], hairUV[1], col, bone);
    this.idx.push(first, first + 3, first + 1, first + 1, first + 3, first + 2, first + 2, first + 3, first);
  }

  build() {
    const g = new THREE.BufferGeometry();
    const n = this.bone.length;
    const si = new Uint8Array(n * 4), sw = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { si[i * 4] = this.bone[i]; sw[i * 4] = 255; }
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(sw, 4, true));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

// ---- Doku atlası ----

function makeTexture(data, size, srgb) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/**
 * paint(u, v) → { col: [r,g,b] 0-255, height, rough, ao } çağrılarından albedo,
 * normal ve pürüzlülük/AO dokularını üretir. `height` 1024 px'lik atlasta piksel
 * birimindedir. seams: aralarında normal taşmaması gereken u sınırları.
 */
export function bakeMaps(size, seams, paint) {
  const n = size * size;
  const albedo = new Uint8Array(n * 4), normal = new Uint8Array(n * 4), orm = new Uint8Array(n * 4);
  const height = new Float32Array(n);
  const region = new Uint8Array(size);
  for (let i = 0; i < size; i++) region[i] = seams.filter((s) => (i + 0.5) / size >= s).length;

  for (let j = 0; j < size; j++) {
    const v = (j + 0.5) / size;
    for (let i = 0; i < size; i++) {
      const u = (i + 0.5) / size, k = j * size + i, o = k * 4;
      const p = (u > 0.985 && v < 0.012) ? { col: [225, 225, 225], height: 0, rough: 0.6, ao: 1 } : paint(u, v);
      for (let c = 0; c < 3; c++) albedo[o + c] = Math.max(0, Math.min(255, p.col[c]));
      orm[o] = clamp01(p.ao) * 255;
      orm[o + 1] = clamp01(p.rough) * 255;
      albedo[o + 3] = orm[o + 3] = 255;
      height[k] = p.height * (size / 1024);
    }
  }
  for (let j = 0; j < size; j++) {
    const up = Math.max(0, j - 1) * size, dn = Math.min(size - 1, j + 1) * size;
    for (let i = 0; i < size; i++) {
      const l = i > 0 && region[i - 1] === region[i] ? i - 1 : i;
      const r = i < size - 1 && region[i + 1] === region[i] ? i + 1 : i;
      const nx = -(height[j * size + r] - height[j * size + l]) * 0.5;
      const ny = -(height[dn + i] - height[up + i]) * 0.5;
      const inv = 1 / Math.hypot(nx, ny, 1), o = (j * size + i) * 4;
      normal[o] = (nx * inv * 0.5 + 0.5) * 255;
      normal[o + 1] = (ny * inv * 0.5 + 0.5) * 255;
      normal[o + 2] = (inv * 0.5 + 0.5) * 255;
      normal[o + 3] = 255;
    }
  }
  return { map: makeTexture(albedo, size, true), normalMap: makeTexture(normal, size, false), orm: makeTexture(orm, size, false) };
}

export function makeMaterial(tex, opts = {}) {
  return new THREE.MeshPhysicalMaterial({
    map: tex.map, normalMap: tex.normalMap, roughnessMap: tex.orm, aoMap: tex.orm,
    roughness: 1, metalness: 0, vertexColors: true, clearcoatRoughness: 0.3, ...opts,
  });
}

// ---- Fotoğraf okuma ----

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error(url));
    im.src = url;
  });
}


// Fotoğrafı istenen boyda piksel dizisine çevirir; (u, v) ile çift doğrusal örneklenir
export function imageSampler(image, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(image, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  return (u, v) => {
    const fx = clamp01(u) * w - 0.5, fy = clamp01(v) * h - 0.5;
    const x0 = Math.max(0, Math.floor(fx)), y0 = Math.max(0, Math.floor(fy));
    const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
    const tx = clamp01(fx - x0), ty = clamp01(fy - y0);
    const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, e = (y1 * w + x0) * 4, f = (y1 * w + x1) * 4;
    const m = (k) => lerp(lerp(d[a + k], d[b + k], tx), lerp(d[e + k], d[f + k], tx), ty);
    return [m(0), m(1), m(2)];
  };
}

/** Artık kullanılmayan tür varlıklarının ekran kartı belleğini bırakır. */
export function disposeAssets(a, keepGeometry = false) {
  for (const t of [a.material.map, a.material.normalMap, a.material.roughnessMap]) t?.dispose();
  a.material.dispose();
  if (!keepGeometry) a.geometry.dispose();
}

// ---- Bacak duruşu ve iskelet ----

export const BODY_BONE = 0;
export const boneOf = (leg, part) => 1 + leg * 4 + part;   // part: 0 koksa, 1 femur, 2 tibia, 3 tarsus

const _rot = new THREE.Euler();
// Duruş açıları: tarsus ucu tam zemine (y = 0) basacak biçimde tibia açısı çözülür
export function solveStance(hipY, f, t, ta, bend, femurZ, tarsusZ) {
  
  const p = new THREE.Vector3();
  const tip = (tibiaZ) => {
    p.set(ta, 0, 0).applyEuler(_rot.set(0, bend * 0.6, tarsusZ));
    p.x += t; p.applyEuler(_rot.set(0, bend, tibiaZ));
    p.x += f; p.applyEuler(_rot.set(0, 0, femurZ));
    return hipY + p.y;
  };
  let lo = -2.2, hi = 0.4;
  for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (tip(mid) > 0) hi = mid; else lo = mid; }
  return { femurZ, tibiaZ: (lo + hi) / 2, tarsusZ };
}

function makeBone(parent, x, y, z) {
  const bone = new THREE.Bone();
  bone.position.set(x, y, z);
  parent.add(bone);
  return bone;
}

const hitGeo = new THREE.SphereGeometry(1, 10, 8);
const hitMat = new THREE.MeshBasicMaterial();

/**
 * Paylaşılan tür varlıklarından ({ geometry, material, legs, feelers, hit }) bir
 * birey kurar. Dönen `legs`/`antennae`, creatures3d.js'teki ortak kinematiğin
 * beklediği pivot alanlarını taşır.
 * legs[]: { side, pairIdx, groupPhase, hip, yaw, bend, seg:{coxa,femur,tibia,tarsus}, st, yawAmp, liftAmp }
 * feelers[]: { side, at: [x,y,z] } (anten/palp kökü)
 */
export function instantiate({ geometry, material: shared, legs: layout, feelers = [], hit }) {
  const material = shared.clone();          // lazer ısınması/kararması bireye özgü
  const tone = 0.90 + Math.random() * 0.16; // bireyler arası doğal ton farkı
  material.color.setRGB(tone, tone * (0.98 + Math.random() * 0.04), tone * (0.96 + Math.random() * 0.06));
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const rootBone = new THREE.Bone();
  mesh.add(rootBone);
  const bones = [rootBone];
  const legs = layout.map((leg) => {
    const { side, seg, st } = leg;
    const coxaPivot = makeBone(rootBone, ...leg.hip);
    const femurPivot = makeBone(coxaPivot, side * seg.coxa, 0, 0);
    const tibiaPivot = makeBone(femurPivot, side * seg.femur, 0, 0);
    const tarsusPivot = makeBone(tibiaPivot, side * seg.tibia, 0, 0);
    bones.push(coxaPivot, femurPivot, tibiaPivot, tarsusPivot);
    return {
      side, pairIdx: leg.pairIdx, groupPhase: leg.groupPhase,
      baseYaw: side * leg.yaw, baseFemurZ: side * st.femurZ, baseTibiaZ: side * st.tibiaZ, baseTarsusZ: side * st.tarsusZ,
      yawAmp: leg.yawAmp ?? 0.24, liftAmp: leg.liftAmp ?? 0.24, isFrontSensor: !!leg.isFrontSensor,
      coxaPivot, femurPivot, tibiaPivot, tarsusPivot,
    };
  });
  const antennae = feelers.map((f) => {
    const pivot = makeBone(rootBone, ...f.at);
    bones.push(pivot);
    return { pivot, side: f.side };
  });

  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);
  // Bacaklar her pozda bu kürenin içinde kalır; her karede yeniden hesap gerekmez
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.1, 0), 0.95);

  legs.forEach((leg, i) => {                // bağlama pozundan sonra: duruş + kalıcı yatay kıvrım
    const bend = leg.side * (layout[i].bend || 0);
    leg.coxaPivot.rotation.y = leg.baseYaw;
    leg.femurPivot.rotation.z = leg.baseFemurZ;
    leg.tibiaPivot.rotation.set(0, bend, leg.baseTibiaZ);
    leg.tarsusPivot.rotation.set(0, bend * 0.6, leg.baseTarsusZ);
  });

  // Tıklama hedefi: çizilmeyen basit elipsoit (binlerce üçgende ışın testi yapılmaz)
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.visible = false;
  hitMesh.scale.set(...hit.size);
  hitMesh.position.set(...hit.at);

  return { mesh, hitMesh, material, legs, antennae, dispose() { skeleton.dispose(); material.dispose(); } };
}
