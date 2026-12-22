import * as THREE from './vendor/three.module.min.js';

// ============================================================================
// Prosedürel Anatomik Kene Modeli (tick_model.js)
// - Gövde (idiosoma), skutum, festonlar, gnathosoma (palp + hipostom) ve
//   8 bacak (koksa → trokanter → femur → patella/tibia → tarsus → pençe)
//   gerçek kapalı 3B geometridir; fotoğraf kartı veya şeffaflık kullanılmaz.
// - Bir kene = tek SkinnedMesh = tek çizim çağrısı. Geometri ve dokular tür
//   başına bir kez üretilir, aynı türün tüm bireyleri tarafından paylaşılır.
// - Dokular (albedo / normal / pürüzlülük+AO) kodla üretilir, indirme yoktur.
//
// Birim: gövde + bacak açıklığı ≈ 1. Kafa -Z, kuyruk +Z, zemin y = 0.
// ============================================================================

const TEX = 512;              // atlas kenarı (piksel)
const BODY_U = 0.75;          // atlasın sol %75'i gövde sırtı, kalanı bacak kitini
const FESTOON_COUNT = 11;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const bump = (d, w) => Math.exp(-(d * d) / (w * w));   // d=0'da 1 olan yumuşak tepe
const mixRgb = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const rgb = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];

// ============================================================================
// TÜR PROFİLLERİ
// halfW/len/top/belly: gövde yarı genişliği, boyu, sırt ve karın yüksekliği
// front: ön ucun genişlik oranı · square: >1 sivri, <1 köşeli uçlar
// scutum: 'full' (erkek: tüm sırt) veya { len, w } (dişi/nimf: yalnızca ön kalkan)
// ============================================================================

const SPECIES = {
  // Erkek: koyu kalkan, kızıl kenar, krem halkalı turuncu bacaklar
  hyalomma_marginatum: {
    halfW: 0.150, len: 0.52, top: 0.074, belly: 0.052, front: 0.80, square: 0.72,
    scutum: 'full', festoons: true, eyes: true, pits: 0.75, wrinkle: 0.9,
    colScutum: 0x2b211e, colScutum2: 0x4d3a33, colBody: 0x6b2413, colMargin: 0x7d2c15,
    colLeg: 0x954517, colBand: 0xf0cf94, bands: 1, colMouth: 0x8e3a16,
    mouth: { basisW: 0.056, palpLen: 0.092, palpW: 0.0155 },
    leg: { len: 0.85, r: 0.0274 }, rough: 0.36, coat: 0.55,
  },
  // Kan emmiş dişi: küçük kahverengi kalkan, krem-sarı şişkin ve belli gövde
  ixodes_ricinus_female: {
    halfW: 0.205, len: 0.66, top: 0.200, belly: 0.150, front: 0.86, square: 0.74,
    waist: 0.13, scutum: { len: 0.27, w: 0.112 }, festoons: false, eyes: false, pits: 0.35, wrinkle: 0.25,
    colScutum: 0x4c1f0f, colScutum2: 0x672f18, colBody: 0xc2a26c, colMargin: 0xa98a5e,
    colLeg: 0x6e2811, colBand: 0x9c4a22, bands: 0.35, colMouth: 0x7a3012,
    mouth: { basisW: 0.050, palpLen: 0.092, palpW: 0.0125 },
    leg: { len: 0.68, r: 0.0240 }, rough: 0.42, coat: 0.35,
  },
  // Erkek: parlak kızıl-kahve, noktalı kalkan, kısa palpler
  rhipicephalus_bursa: {
    halfW: 0.168, len: 0.50, top: 0.076, belly: 0.052, front: 0.66, square: 0.86,
    scutum: 'full', festoons: true, eyes: true, pits: 1.0, wrinkle: 0.45,
    colScutum: 0x491a0e, colScutum2: 0x672914, colBody: 0x602511, colMargin: 0x783418,
    colLeg: 0x7e3915, colBand: 0xc87a3c, bands: 0.45, colMouth: 0x7c2c0e,
    mouth: { basisW: 0.066, palpLen: 0.050, palpW: 0.0190 },
    leg: { len: 0.83, r: 0.0273 }, rough: 0.30, coat: 0.70,
  },
  // Aç nimf: koyu kalkan, yarı saydam gri-kahve arka gövde, oransal olarak iri bacak
  ixodes_nymph: {
    halfW: 0.166, len: 0.46, top: 0.074, belly: 0.056, front: 0.74, square: 0.90,
    scutum: { len: 0.25, w: 0.112 }, festoons: false, eyes: false, pits: 0.2, wrinkle: 0.35,
    colScutum: 0x2a120a, colScutum2: 0x43200f, colBody: 0x7a5434, colMargin: 0x8f6844,
    colLeg: 0x5c2c16, colBand: 0x8f5a35, bands: 0.4, colMouth: 0x4e2412,
    gut: 0.75,
    mouth: { basisW: 0.054, palpLen: 0.086, palpW: 0.0140 },
    leg: { len: 0.83, r: 0.0286 }, rough: 0.34, coat: 0.60,
  },
  // Erkek: gümüş-beyaz mine desenli (süslü) kahverengi kalkan, kısa kalın palpler
  dermacentor_adult: {
    halfW: 0.170, len: 0.52, top: 0.074, belly: 0.054, front: 0.78, square: 0.78,
    scutum: 'full', festoons: true, eyes: true, pits: 0.85, wrinkle: 0.4, enamel: 0.52,
    colScutum: 0x3a1f14, colScutum2: 0x563122, colBody: 0x5c2716, colMargin: 0x4a2114,
    colEnamel: 0xb9ab93,
    colLeg: 0x70331a, colBand: 0xc2a27c, bands: 0.6, colMouth: 0x5e2c18,
    mouth: { basisW: 0.072, palpLen: 0.050, palpW: 0.0215 },
    leg: { len: 0.83, r: 0.0286 }, rough: 0.40, coat: 0.45,
  },
  // Dişi: yuvarlak kızıl-kahve gövde, kalkan ucunda tek beyaz leke, uzun ağız
  amblyomma_adult: {
    halfW: 0.196, len: 0.48, top: 0.078, belly: 0.056, front: 0.78, square: 0.88,
    scutum: { len: 0.255, w: 0.135 }, festoons: true, eyes: true, pits: 0.8, wrinkle: 0.5, loneStar: true,
    colScutum: 0x4d2113, colScutum2: 0x65311c, colBody: 0x613019, colMargin: 0x703c22,
    colEnamel: 0xe9dfc4,
    colLeg: 0x77381b, colBand: 0xcf9560, bands: 0.5, colMouth: 0x74300f,
    mouth: { basisW: 0.058, palpLen: 0.112, palpW: 0.0145 },
    leg: { len: 0.82, r: 0.0284 }, rough: 0.34, coat: 0.55,
  },
};
const DEFAULT_SPECIES = 'rhipicephalus_bursa';

// ============================================================================
// GÜRÜLTÜ (deterministik: her açılışta aynı kene)
// ============================================================================

function hash2(ix, iy) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(
    lerp(hash2(ix, iy), hash2(ix + 1, iy), u),
    lerp(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), u), v);
}
const fbm = (x, y) => noise(x, y) * 0.55 + noise(x * 2.1 + 7, y * 2.1) * 0.28 + noise(x * 4.3, y * 4.3 + 3) * 0.17;

// Kitin noktacıkları (punctation): hücre başına en fazla bir çukur → 0..1
function pits(x, y) {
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

// ============================================================================
// GÖVDE BİÇİMİ + SIRT RÖLYEFİ
// ============================================================================

// t: 0 = ön uç, 1 = arka uç
function halfWidth(sp, t) {
  const cap = Math.pow(Math.max(0, 4 * t * (1 - t)), 0.5 * sp.square);
  const taper = lerp(sp.front, 1, smooth(0, 0.62, t));
  const waist = 1 - (sp.waist || 0) * bump(t - 0.47, 0.13);
  return sp.halfW * cap * taper * waist;
}

// Sırtın (x, t) noktasındaki kabartması ve rengi.
// macro: geometriye işlenen büyük şekiller · micro: yalnızca normal haritası
function dorsal(sp, x, t) {
  const w = Math.max(halfWidth(sp, t), 1e-4);
  const q = Math.min(1, Math.abs(x) / w);
  const z = (t - 0.5) * sp.len;
  const sx = Math.abs(x);
  const nx = x * 60, nz = z * 60;

  // Kenara yaklaşık dik uzaklık
  const dx = (1 - q) * w;
  const dz = (t > 0.5 ? 1 - t : t) * sp.len * (1 - q * q * 0.6);
  const edge = (dx * dz) / (Math.hypot(dx, dz) + 1e-6);

  let scutum;             // 1 = sert kalkan, 0 = yumuşak kütikula
  let scutumRim = 0;
  if (sp.scutum === 'full') {
    scutum = smooth(0.004, 0.012, edge);
  } else {
    // Ön kalkan: önde geniş, arkada yuvarlak uçlu
    const st = (t * sp.len) / sp.scutum.len;
    const sw = sp.scutum.w * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(st - 0.42) / 0.6, 2.4)), 0.5);
    const d = st < 1.02 ? sw - sx : -1;
    scutum = smooth(-0.002, 0.004, d);
    scutumRim = bump(d, 0.006);
  }

  // Servikal + marjinal + arka oluklar
  const cervical = bump(sx - lerp(0.030, 0.062, smooth(0.08, 0.36, t)), 0.007) * smooth(0.05, 0.1, t) * (1 - smooth(0.26, 0.38, t));
  const lateral = bump(edge - 0.021, 0.006) * smooth(0.28, 0.42, t);
  const postMid = bump(sx, 0.006) * smooth(0.60, 0.70, t) * (1 - smooth(0.88, 0.93, t));
  const postSide = bump(sx - 0.052 - (t - 0.6) * 0.05, 0.007) * smooth(0.58, 0.68, t) * (1 - smooth(0.82, 0.88, t));

  let festoon = 0;
  if (sp.festoons) {
    const ang = Math.atan2(x, z - sp.len * 0.02);
    const a = (ang / 2.15) * FESTOON_COUNT + 0.5;
    const inBand = (1 - smooth(0.024, 0.030, edge)) * (Math.abs(ang) < 1.08 ? 1 : 0) * smooth(0.7, 0.76, t);
    const f = a - Math.floor(a);
    festoon = Math.max(bump(f, 0.13), bump(1 - f, 0.13)) * inBand;
  }

  const groove = Math.max(cervical * 0.8, lateral, postMid * 0.8, postSide * 0.8);
  let macro = -0.0065 * groove - 0.0075 * festoon;
  if (sp.scutum !== 'full') macro += 0.0045 * scutum - 0.003 * scutumRim * (1 - scutum);

  // İnce doku: kalkanda çukurlar, yumuşak kütikulada ince boyuna kırışıklık
  const warp = fbm(nx * 0.35, nz * 0.35);
  const pit = pits(nx * 1.45 + warp, nz * 1.45) * sp.pits * scutum;
  const rugose = (fbm(nx * 0.55 + 11, nz * 0.4) - 0.5) * sp.wrinkle * scutum;
  const fold = Math.sin((x * 330) + warp * 9) * (1 - scutum) * (sp.gut ? 0.35 : 0.5);
  const grain = noise(nx * 5, nz * 5) - 0.5;
  const crease = 1 - Math.abs(fbm(nx * 0.8 + warp * 1.5, nz * 0.45 + 21) - 0.5) * 2;   // kırık kitin sırtları
  const micro = -0.0030 * pit + 0.0110 * rugose + 0.0060 * (crease - 0.75) * sp.wrinkle * scutum + 0.0005 * fold + 0.0008 * grain;

  // ---- Renk ----
  const mott = fbm(nx * 0.28 + 3, nz * 0.28 + 9);
  let col = mixRgb(sp._colBody, sp._colMargin, clamp01(q * q * 0.8 + (mott - 0.5) * 0.9));
  if (sp.gut) {
    // Nimfte saydam kütikulanın altından görünen koyu bağırsak dalları
    const lobes = bump(Math.sin(Math.atan2(x, z - 0.05) * 4) * 0.5 + (mott - 0.5), 0.42);
    col = mixRgb(col, [38, 20, 13], sp.gut * lobes * smooth(0.018, 0.05, edge) * smooth(0.35, 0.5, t));
  }
  const plate = mixRgb(sp._colScutum, sp._colScutum2, clamp01((mott - 0.32) * 1.9));
  col = mixRgb(col, plate, scutum * (sp.scutum === 'full' ? smooth(0.004, 0.020, edge) * 0.92 : 0.96));

  let enamel = 0;
  if (sp.enamel) {
    // Süslü kalkan: iki yanda simetrik mine lekeleri
    const p = fbm(sx * 30 + 4, z * 21 + 2) + 0.10 * smooth(0.02, 0.10, sx) - 0.05;
    enamel = smooth(sp.enamel, sp.enamel + 0.05, p) * scutum * (1 - groove) * (1 - festoon);
    enamel *= 1 - 0.75 * pit;
  }
  if (sp.loneStar) {
    const d = Math.hypot(x, (t * sp.len - sp.scutum.len * 0.88) * 0.95);
    enamel = 1 - smooth(0.017, 0.024, d + (mott - 0.5) * 0.008);
  }
  if (enamel > 0) col = mixRgb(col, sp._colEnamel, enamel * 0.9);

  let eye = 0;
  if (sp.eyes) {
    eye = 1 - smooth(0.006, 0.010, Math.hypot(edge - 0.013, z + sp.len * 0.21));
    col = mixRgb(col, [214, 172, 110], eye * 0.85);
    macro += 0.004 * eye;
  }

  const shade = 1 - (sp.belly > 0.1 ? 0.12 : 0.26) * groove - 0.42 * festoon - 0.42 * pit + grain * 0.22 + (warp - 0.5) * 0.45;
  col = [col[0] * shade, col[1] * shade, col[2] * shade];

  return {
    macro, micro, col,
    rough: clamp01(lerp(sp.rough + 0.12, sp.rough, scutum) + 0.28 * pit + 0.2 * groove + 0.15 * enamel - 0.2 * eye + grain * 0.10),
    ao: clamp01(1 - 0.3 * groove - 0.55 * festoon - 0.3 * pit),
  };
}

// ============================================================================
// DOKU ATLASI
// ============================================================================

const bodyU = (sp, x) => (0.5 + (x / sp.halfW) * 0.47) * BODY_U;
const bodyV = (t) => 0.015 + t * 0.97;

function makeTexture(data, srgb) {
  const t = new THREE.DataTexture(data, TEX, TEX, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function buildTextures(sp) {
  const n = TEX * TEX;
  const albedo = new Uint8Array(n * 4);
  const normal = new Uint8Array(n * 4);
  const orm = new Uint8Array(n * 4);      // R = AO, G = pürüzlülük
  const height = new Float32Array(n);     // piksel birimi
  const split = Math.floor(TEX * BODY_U);
  const pxPerUnit = (TEX * BODY_U * 0.47) / sp.halfW;

  for (let j = 0; j < TEX; j++) {
    const v = (j + 0.5) / TEX;
    const t = Math.min(0.999, Math.max(0.001, (v - 0.015) / 0.97));
    for (let i = 0; i < TEX; i++) {
      const k = j * TEX + i;
      let col, rough, ao;
      if (i < split) {
        const x = (((i + 0.5) / TEX / BODY_U) - 0.5) / 0.47 * sp.halfW;
        const lim = halfWidth(sp, t);
        const d = dorsal(sp, Math.max(-lim, Math.min(lim, x)), t);
        col = d.col; rough = d.rough; ao = d.ao;
        height[k] = (d.micro + d.macro * 0.6) * pxPerUnit;
      } else {
        // Bacak / ağız kitini: renk köşe renginden gelir, burada yalnızca ton + pürüz.
        // j ekseni 512'de kendini tekrarlar (v döşenir).
        const seam = smooth(0, 40, Math.min(j, TEX - 1 - j));
        const g = lerp(0.5, fbm(i * 0.10, j * 0.05), seam);
        const p = pits(i * 0.12, j * 0.0625) * seam;
        const f = noise(i * 0.7, j * 0.6) - 0.5;
        const s = 238 * (0.82 + 0.55 * (g - 0.42) - 0.20 * p + f * 0.16);
        col = [s, s, s];
        rough = sp.rough + 0.10 + p * 0.2 + f * 0.12;
        ao = 1 - 0.3 * p;
        height[k] = g * 2.2 - p * 0.9 + f * 0.40;
      }
      const o = k * 4;
      albedo[o] = Math.max(0, Math.min(255, col[0]));
      albedo[o + 1] = Math.max(0, Math.min(255, col[1]));
      albedo[o + 2] = Math.max(0, Math.min(255, col[2]));
      orm[o] = clamp01(ao) * 255;
      orm[o + 1] = clamp01(rough) * 255;
      albedo[o + 3] = orm[o + 3] = 255;
    }
  }

  for (let j = 0; j < TEX; j++) {
    const up = Math.max(0, j - 1), dn = Math.min(TEX - 1, j + 1);
    for (let i = 0; i < TEX; i++) {
      const lo = i < split ? 0 : split, hi = i < split ? split - 1 : TEX - 1;
      const dx = height[j * TEX + Math.min(hi, i + 1)] - height[j * TEX + Math.max(lo, i - 1)];
      const dy = height[dn * TEX + i] - height[up * TEX + i];
      const nx = -dx * 0.5, ny = -dy * 0.5;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const o = (j * TEX + i) * 4;
      normal[o] = (nx * inv * 0.5 + 0.5) * 255;
      normal[o + 1] = (ny * inv * 0.5 + 0.5) * 255;
      normal[o + 2] = (inv * 0.5 + 0.5) * 255;
      normal[o + 3] = 255;
    }
  }
  return { map: makeTexture(albedo, true), normalMap: makeTexture(normal, false), orm: makeTexture(orm, false) };
}

// ============================================================================
// GEOMETRİ
// ============================================================================

class MeshBuilder {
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

  // rings: { c: merkez, r: [dikey, yatay] yarıçap, col } dizisi boyunca tüp.
  // axis: tüpün ilerleme yönü; kesit up/side düzlemindedir.
  tube(rings, dir, bone, segs = 8, vScale = 2.2) {
    const D = new THREE.Vector3(...dir).normalize();
    const S = new THREE.Vector3(0, 1, 0).cross(D).normalize();
    const U = D.clone().cross(S);
    const first = this.pos.length / 3;
    let travelled = (first * 0.0137) % 1;
    rings.forEach((ring, i) => {
      if (i) travelled += Math.hypot(...ring.c.map((v, k) => v - rings[i - 1].c[k])) * vScale;
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const cu = Math.cos(a) * ring.r[0], cs = Math.sin(a) * ring.r[1];
        this.vertex(
          ring.c[0] + U.x * cu + S.x * cs, ring.c[1] + U.y * cu + S.y * cs, ring.c[2] + U.z * cu + S.z * cs,
          0.875 + 0.105 * Math.cos(a), travelled, ring.col, bone);   // cos: dikişsiz ayna
      }
    });
    this.grid(first, rings.length, segs, true, true);
  }

  ellipsoid(c, r, col, bone, segs = 10, rows = 7) {
    const rings = [];
    for (let i = 0; i < rows; i++) {
      const a = (i / (rows - 1)) * Math.PI, k = Math.max(0.02, Math.sin(a));
      rings.push({ c: [c[0], c[1], c[2] - Math.cos(a) * r[2]], r: [r[1] * k, r[0] * k], col });
    }
    this.tube(rings, [0, 0, 1], bone, segs);
  }

  // Üç yüzlü ince kıl (seta)
  seta(base, tip, w, col, bone) {
    const first = this.pos.length / 3;
    const D = new THREE.Vector3(...tip).sub(new THREE.Vector3(...base)).normalize();
    const S = new THREE.Vector3(0.31, 0.17, 0.93).cross(D).normalize();
    const U = D.clone().cross(S);
    for (let k = 0; k < 3; k++) {
      const cu = Math.cos((k / 3) * Math.PI * 2) * w, cs = Math.sin((k / 3) * Math.PI * 2) * w;
      this.vertex(base[0] + U.x * cu + S.x * cs, base[1] + U.y * cu + S.y * cs, base[2] + U.z * cu + S.z * cs, 0.875, 0.5, col, bone);
    }
    this.vertex(...tip, 0.875, 0.5, col, bone);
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

const color = (hex) => new THREE.Color(hex);
const BODY_BONE = 0;
const boneOf = (leg, part) => 1 + leg * 4 + part;   // part: 0 koksa, 1 femur, 2 tibia, 3 tarsus

function addBody(b, sp, bodyY) {
  const ROWS = 44, COLS = 48;
  const first = b.pos.length / 3;
  const white = color(0xffffff);
  const under = new THREE.Color(0.80, 0.72, 0.66);
  for (let r = 0; r < ROWS; r++) {
    const s = r / (ROWS - 1);
    const t = Math.min(0.9995, Math.max(0.0005, (1 - Math.cos(Math.PI * s)) / 2));
    const w = halfWidth(sp, t);
    const cap = Math.pow(4 * t * (1 - t), 0.42) * lerp(0.80, 1, smooth(0, 0.5, t));
    for (let c = 0; c < COLS; c++) {
      const a = (c / COLS) * Math.PI * 2;
      const q = Math.cos(a), x = q * w;
      const isTop = Math.sin(a) >= 0;
      // Mercek kesit: sırt bombeli, karın daha düz, yan kenar ince
      const lens = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(q), 2.3)), 0.72);
      let y = isTop ? sp.top * cap * lens : -sp.belly * cap * Math.pow(lens, 0.8);
      if (isTop) y += dorsal(sp, x * 0.999, t).macro * smooth(0, 0.25, lens) * cap;
      else y += 0.006 * bump(x, 0.02) * smooth(0.55, 0.7, t);        // anal oluk
      b.vertex(x, bodyY + y, (t - 0.5) * sp.len, bodyU(sp, x), bodyV(t), isTop ? white : under, BODY_BONE);
    }
  }
  b.grid(first, ROWS, COLS, true, false);

  // Gövde kenarındaki seyrek kıllar
  const hair = color(0xc9a678);
  for (let i = 0; i < 44; i++) {
    const t = 0.16 + hash2(i, 5) * 0.8, side = i % 2 ? 1 : -1;
    const w = halfWidth(sp, t), z = (t - 0.5) * sp.len;
    const len = 0.014 + hash2(i, 9) * 0.012, up = (hash2(i, 13) - 0.3) * 0.02;
    b.seta([side * w * 0.985, bodyY + 0.004, z],
      [side * (w + len), bodyY + 0.004 + up, z + len * (0.3 + (t - 0.4))], 0.0011, hair, BODY_BONE);
  }
}

function addMouthparts(b, sp, bodyY) {
  const m = sp.mouth, dark = color(sp.colMouth);
  const pale = dark.clone().lerp(color(sp.colBand), 0.35);
  const z0 = -sp.len / 2 + 0.018, y = bodyY - 0.004;
  const ring = (z, ry, rx, col = dark, x = 0, dy = 0) => ({ c: [x, y + dy, z], r: [ry, rx], col });
  const W = m.basisW;

  // Basis capituli (altıgenimsi taban)
  b.tube([
    ring(z0 + 0.028, 0.010, W * 0.45), ring(z0 + 0.012, 0.022, W * 0.72),
    ring(z0 - 0.010, 0.025, W * 0.98), ring(z0 - 0.024, 0.024, W * 0.90),
    ring(z0 - 0.036, 0.019, W * 0.62), ring(z0 - 0.040, 0.002, W * 0.10),
  ], [0, 0, -1], BODY_BONE, 12);

  // Hipostom (dişli alt iğne) + iki kelisera
  const L = m.palpLen, h0 = z0 - 0.030;
  const hypo = [];
  for (let i = 0; i <= 9; i++) {
    const s = i / 9, tooth = i % 2 ? 1.14 : 0.94;
    hypo.push(ring(h0 - s * L * 0.98, lerp(0.0085, 0.003, s * s), Math.max(0.001, lerp(0.0135, 0.0095, s) * tooth * (s > 0.95 ? 0.3 : 1)), pale, 0, -0.007));
  }
  b.tube(hypo, [0, 0, -1], BODY_BONE, 8);
  for (const sd of [-1, 1]) {
    b.tube([
      ring(h0, 0.006, 0.006, dark, sd * 0.0065, 0.005), ring(h0 - L * 0.8, 0.0045, 0.0048, dark, sd * 0.006, 0.003),
      ring(h0 - L * 0.95, 0.0005, 0.0005, dark, sd * 0.006, 0.002),
    ], [0, 0, -1], BODY_BONE, 6);

    // Palp: 3 görünür segment, aralarında boğum
    const px = sd * (0.016 + m.palpW), out = sd * 0.006, w = m.palpW;
    const prof = [[0, 0.62], [0.05, 0.85], [0.13, 0.66], [0.18, 0.90], [0.40, 1.08], [0.58, 0.95], [0.62, 0.74], [0.67, 0.96], [0.84, 0.86], [0.96, 0.50], [1.0, 0.04]];
    b.tube(prof.map(([s, k], i) => ring(h0 + 0.006 - s * L, w * k * 0.92, w * k, (i === 2 || i === 6) ? pale : dark, px + out * Math.sin(s * 3), 0.001)),
      [0, 0, -1], BODY_BONE, 8);
    for (let i = 0; i < 6; i++) {
      const z = h0 - L * (0.2 + i * 0.13);
      b.seta([px + sd * w * 0.9, y + 0.003, z], [px + sd * (w + 0.012), y + 0.006, z - 0.010], 0.0009, pale, BODY_BONE);
    }
  }
}

// Bacak çiftleri: gövdeye bağlanma (z, gövde boyuna oran), yön ve segment boyları
// bend: dizin yatay kıvrımı (+ öne, - arkaya); bacağa üstten bakışta yay verir
const LEG_PAIRS = [
  { z: -0.33, yaw: 0.62, bend: 0.34, femur: 0.132, tibia: 0.156, tarsus: 0.104 },
  { z: -0.20, yaw: 0.26, bend: -0.10, femur: 0.114, tibia: 0.138, tarsus: 0.088 },
  { z: -0.07, yaw: -0.12, bend: -0.26, femur: 0.122, tibia: 0.148, tarsus: 0.092 },
  { z: 0.06, yaw: -0.46, bend: -0.36, femur: 0.142, tibia: 0.174, tarsus: 0.108 },
];

const _rot = new THREE.Euler();
// Duruş açıları: tarsus ucu tam zemine (y = 0) basacak biçimde tibia açısı çözülür
function solveStance(hipY, f, t, ta, bend) {
  const femurZ = Math.min(0.62, Math.max(0.30, 0.52 - (hipY - 0.07) * 1.2));
  const tarsusZ = -0.20;
  const p = new THREE.Vector3();
  const tip = (tibiaZ) => {
    p.set(ta, 0, 0).applyEuler(_rot.set(0, bend * 0.6, tarsusZ));
    p.x += t; p.applyEuler(_rot.set(0, bend, tibiaZ));
    p.x += f; p.applyEuler(_rot.set(0, 0, femurZ));
    return hipY + p.y;
  };
  let lo = -1.9, hi = 0;
  for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (tip(mid) > 0) hi = mid; else lo = mid; }
  return { femurZ, tibiaZ: (lo + hi) / 2, tarsusZ };
}

function legLayout(sp, bodyY) {
  const legs = [];
  LEG_PAIRS.forEach((p, pairIdx) => {
    const t = p.z + 0.5;
    const hipX = halfWidth(sp, t) * (sp.belly > 0.1 ? 0.70 : 0.80);
    const hipY = bodyY - (sp.belly > 0.1 ? sp.belly * 0.55 : 0.018);
    const k = sp.leg.len;
    const seg = { femur: p.femur * k, tibia: p.tibia * k, tarsus: p.tarsus * k, coxa: 0.034 };
    const st = solveStance(hipY, seg.femur, seg.tibia, seg.tarsus, p.bend);
    for (const side of [-1, 1]) {
      const groupA = (pairIdx % 2 === 0) === (side === -1);
      legs.push({ side, pairIdx, groupPhase: groupA ? 0 : Math.PI, hip: [side * hipX, hipY, p.z * sp.len], yaw: p.yaw, bend: p.bend, seg, st });
    }
  });
  return legs;
}

// Bacak, tüm eklem açıları sıfırken (düz ±X boyunca) kurulur; pozu kemikler verir
function addLeg(b, sp, leg, li) {
  const { side, hip, seg } = leg;
  const R = sp.leg.r * (leg.pairIdx === 0 ? 1.06 : 1);
  const base = color(sp.colLeg), band = color(sp.colBand);
  const dark = base.clone().multiplyScalar(0.62);
  const joint = base.clone().lerp(band, 0.25 + sp.bands * 0.75);
  const dir = [side, 0, 0];

  // prof: [boy oranı, yarıçap oranı, renk, yay (y sapması)]
  const segment = (x0, len, prof, part, flat = 1.0) => b.tube(
    prof.map(([s, r, col, arc = 0]) => ({ c: [hip[0] + side * (x0 + s * len), hip[1] + arc * R, hip[2]], r: [R * r, R * r * flat], col })),
    dir, boneOf(li, part), 10);

  // Koksa plakası + trokanter (gövde altına gömülü başlar)
  segment(-0.045, 0.045 + seg.coxa, [
    [0, 0.05, dark], [0.12, 1.05, base], [0.42, 1.30, base], [0.60, 1.12, base], [0.66, 0.80, joint],
    [0.74, 0.98, base], [0.92, 0.92, base], [1.0, 0.62, joint],
  ], 0, 1.05);

  const xF = seg.coxa;
  segment(xF - R * 0.7, seg.femur + R * 0.7, [
    [0, 0.05, joint], [0.02, 0.45, joint], [0.06, 0.78, joint], [0.12, 0.92, base], [0.30, 1.12, base, 0.05], [0.55, 1.16, base, 0.08],
    [0.78, 1.02, base, 0.05], [0.88, 1.06, joint], [0.96, 0.96, joint], [1.0, 0.70, joint], [1.02, 0.05, joint],
  ], 1);

  // Patella + tibia: ortada boğumlu, hafif yay çizen iki segment
  const xT = xF + seg.femur;
  segment(xT - R * 0.8, seg.tibia + R * 0.8, [
    [0, 0.05, joint], [0.02, 0.50, joint], [0.06, 0.84, joint], [0.12, 1.00, base, 0.08], [0.28, 1.06, base, 0.18], [0.38, 1.02, joint, 0.2],
    [0.42, 0.72, joint, 0.2], [0.47, 0.94, joint, 0.2], [0.56, 0.98, base, 0.2], [0.76, 0.95, base, 0.13],
    [0.88, 1.00, joint, 0.06], [0.96, 0.86, joint], [1.0, 0.62, joint], [1.02, 0.05, joint],
  ], 2);

  const xA = xT + seg.tibia;
  segment(xA - R * 0.7, seg.tarsus - 0.013 + R * 0.7, [
    [0, 0.05, joint], [0.03, 0.45, joint], [0.09, 0.72, joint], [0.16, 0.80, base], [0.40, 0.86, base, 0.06], [0.62, 0.76, base, 0.05],
    [0.80, 0.50, dark], [0.94, 0.26, dark], [1.0, 0.10, dark],
  ], 3);

  // Pretarsus: iki kıvrık pençe + pulvillus yastığı
  const xE = hip[0] + side * (xA + seg.tarsus - 0.016);
  const clawBone = boneOf(li, 3);
  b.ellipsoid([xE + side * 0.004, hip[1] - 0.003, hip[2]], [0.0062, 0.0030, 0.0055], joint, clawBone, 6, 5);
  for (const c of [-1, 1]) {
    b.tube([
      { c: [xE, hip[1], hip[2] + c * 0.002], r: [0.0024, 0.0024], col: dark },
      { c: [xE + side * 0.009, hip[1] + 0.003, hip[2] + c * 0.006], r: [0.0018, 0.0018], col: dark },
      { c: [xE + side * 0.016, hip[1] - 0.001, hip[2] + c * 0.009], r: [0.0004, 0.0004], col: dark },
    ], dir, clawBone, 5);
  }

  // Duyu kılları: uçta sıklaşır
  const hair = color(0xd8b98c);
  const parts = [[xF, seg.femur, 1, 1.05, 4], [xT, seg.tibia, 2, 0.88, 7], [xA, seg.tarsus, 3, 0.66, 8]];
  parts.forEach(([x0, len, part, rad, count]) => {
    for (let i = 0; i < count; i++) {
      const s = 0.14 + ((i + hash2(li * 7 + i, part)) / count) * 0.74;
      const a = hash2(li * 13 + i, part + 20) * Math.PI * 2;
      const r = R * rad * 0.92, l = 0.011 + hash2(i, li + part) * 0.009;
      const cx = hip[0] + side * (x0 + s * len), cy = Math.cos(a), cz = Math.sin(a) * 0.86;
      b.seta([cx, hip[1] + cy * r, hip[2] + cz * r],
        [cx + side * l * 0.75, hip[1] + cy * (r + l), hip[2] + cz * (r + l)], 0.0010, hair, boneOf(li, part));
    }
  });
}

// ============================================================================
// PAYLAŞILAN TÜR VARLIKLARI + BİREY OLUŞTURMA
// ============================================================================

const assetCache = new Map();
const hitGeo = new THREE.SphereGeometry(1, 10, 8);
const hitMat = new THREE.MeshBasicMaterial();

function getSpeciesAssets(id) {
  const key = SPECIES[id] ? id : DEFAULT_SPECIES;
  if (assetCache.has(key)) return assetCache.get(key);

  const sp = { ...SPECIES[key] };
  for (const f of ['colScutum', 'colScutum2', 'colBody', 'colMargin', 'colEnamel']) sp[`_${f}`] = rgb(sp[f] || 0);

  const bodyY = sp.belly + 0.034;        // karın ile zemin arasındaki boşluk
  const legs = legLayout(sp, bodyY);
  const b = new MeshBuilder();
  addBody(b, sp, bodyY);
  addMouthparts(b, sp, bodyY);
  legs.forEach((leg, li) => addLeg(b, sp, leg, li));
  const geometry = b.build();

  const tex = buildTextures(sp);
  const material = new THREE.MeshPhysicalMaterial({
    map: tex.map,
    normalMap: tex.normalMap,
    normalScale: new THREE.Vector2(1.6, 1.6),
    roughnessMap: tex.orm,
    aoMap: tex.orm,
    roughness: 1,
    metalness: 0,
    vertexColors: true,
    clearcoat: sp.coat,
    clearcoatRoughness: 0.34,
  });

  const assets = { sp, bodyY, legs, geometry, material };
  assetCache.set(key, assets);
  return assets;
}

/** Türün geometri + dokularını önceden üretir (ilk doğuşta kare takılmasını önler). */
export function preloadTickModel(speciesId) {
  getSpeciesAssets(speciesId);
}

function makeBone(parent, x, y, z) {
  const bone = new THREE.Bone();
  bone.position.set(x, y, z);
  parent.add(bone);
  return bone;
}

/**
 * Tek bir kene bireyi. Dönen `legs`, creatures3d.js'teki ortak bacak
 * kinematiğinin beklediği pivot/duruş alanlarını taşır.
 */
export function createTickModel(speciesId) {
  const { sp, bodyY, legs: layout, geometry, material: shared } = getSpeciesAssets(speciesId);
  const material = shared.clone();       // lazer ısınması/kararması bireye özgü
  const tone = 0.88 + Math.random() * 0.2;  // bireyler arası doğal ton farkı
  material.color.setRGB(tone, tone * (0.97 + Math.random() * 0.05), tone * (0.95 + Math.random() * 0.07));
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
      side,
      pairIdx: leg.pairIdx,
      groupPhase: leg.groupPhase,
      baseYaw: side * leg.yaw,
      baseFemurZ: side * st.femurZ,
      baseTibiaZ: side * st.tibiaZ,
      baseTarsusZ: side * st.tarsusZ,
      yawAmp: 0.24,
      liftAmp: 0.24,
      isFrontSensor: leg.pairIdx === 0,
      coxaPivot, femurPivot, tibiaPivot, tarsusPivot,
    };
  });

  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);
  // Bacaklar her pozda bu kürenin içinde kalır; her karede yeniden hesap gerekmez
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, bodyY, 0), 0.75);

  legs.forEach((leg, i) => {             // kalıcı yatay kıvrım (bağlama pozundan sonra)
    const bend = leg.side * layout[i].bend;
    leg.tibiaPivot.rotation.y = bend;
    leg.tarsusPivot.rotation.y = bend * 0.6;
  });
  for (const leg of legs) {              // ilk kare için duruş pozu
    leg.coxaPivot.rotation.y = leg.baseYaw;
    leg.femurPivot.rotation.z = leg.baseFemurZ;
    leg.tibiaPivot.rotation.z = leg.baseTibiaZ;
    leg.tarsusPivot.rotation.z = leg.baseTarsusZ;
  }

  // Tıklama hedefi: çizilmeyen basit elipsoit (binlerce üçgende ışın testi yapılmaz)
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.visible = false;
  hitMesh.scale.set(sp.halfW * 1.35, sp.top + sp.belly, sp.len * 0.62);
  hitMesh.position.y = bodyY;

  return {
    mesh, hitMesh, material, legs,
    footprint: [sp.halfW * 2, sp.len],
    dispose() { skeleton.dispose(); material.dispose(); },
  };
}
