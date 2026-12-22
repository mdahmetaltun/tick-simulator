import * as THREE from './vendor/three.module.min.js';
import {
  clamp01, lerp, smooth, bump, mixRgb, rgb, color, hash2, noise, fbm, pits,
  MeshBuilder, bakeMaps, makeMaterial, solveStance, instantiate, BODY_BONE, boneOf, loadImage, imageSampler, disposeAssets,
} from './creature_kit.js';

// ============================================================================
// Kene Modeli (tick_model.js): gerçek geometri + gerçek fotoğraf dokusu
// - Gövde konturu ve yüzey dokusu makro fotoğraflardan gelir
//   (static/ticks/, build_tick_textures.py). Gövde bu konturdan kurulduğu için
//   fotoğraf, hacimli modelin üzerine birebir oturur.
// - Makro fotoğrafı olmayan türlerde renk/desen kodla çizilir, kitin ayrıntısı
//   yakın bir türün fotoğrafından aktarılır (donor).
// - Bir kene = tek SkinnedMesh = tek çizim çağrısı; geometri ve dokular tür
//   başına bir kez üretilir ve paylaşılır.
//
// Birim: gövde boyu ≈ 0,5. Kafa -Z, kuyruk +Z, zemin y = 0.
// ============================================================================

// Mikroskop LED'i altında çekilmiş renkleri gün ışığına uyarlar
function grade(c, gain, gamma, sat) {
  const g = c.map((x, i) => 255 * Math.pow(x / 255, gamma) * gain[i]);
  const l = g[0] * 0.35 + g[1] * 0.5 + g[2] * 0.15;
  return g.map((x) => l + (x - l) * sat);
}

const BODY_U = 0.75;          // atlasın sol %75'i üstten gövde+ağız, kalanı bacak şeridi
const FESTOON_COUNT = 11;

// ============================================================================
// TÜR PROFİLLERİ
// photo: kendi fotoğrafı var · donor: kitin ayrıntısı aktarılan tür
// halfW/front/square: fotoğrafı olmayan türlerde gövde konturu
// scutum: 'full' (erkek: tüm sırt) veya { len, w } (dişi/nimf: yalnızca ön kalkan)
// mouth: basis (yarı genişlik, derinlik), palp (eksene uzaklık, yarı kalınlık, boy)
// leg: boy çarpanı, yarıçap, hangi fotoğraf şeridi ve renk çarpanı
// ============================================================================

const SPECIES = {
  // Erkek: koyu metalik kalkan, kızıl kenar, krem halkalı turuncu bacaklar
  hyalomma_marginatum: {
    photo: true, gain: [0.80, 0.77, 0.75], gamma: 1.15, sat: 0.80,
    len: 0.52, top: 0.078, belly: 0.052, relief: 10,
    mouth: { basis: [0.046, 0.036], palp: [0.0265, 0.0165, 0.086] },
    leg: { len: 0.82, r: 0.0284, strip: 'hyalomma_marginatum', tint: [0.82, 0.80, 0.78] },
    colMouth: 0x8e3a16, rough: 0.40, coat: 0.27,
  },
  // Kan emmiş dişi: küçük kahverengi kalkan, krem-sarı şişkin ve belli gövde
  ixodes_ricinus_female: {
    photo: true, gain: [0.80, 0.80, 0.80], gamma: 1.1, sat: 0.70,
    len: 0.66, top: 0.190, belly: 0.140, relief: 5,
    mouth: { basis: [0.038, 0.022], palp: [0.0290, 0.0100, 0.072] },
    leg: { curl: 1.2, len: 0.67, r: 0.0256, strip: 'rhipicephalus_bursa', tint: [0.46, 0.42, 0.42] },
    colMouth: 0x7a3012, rough: 0.40, coat: 0.21,
  },
  // Erkek: parlak kızıl-kahve kalkan, kısa palpler
  rhipicephalus_bursa: {
    photo: true, gain: [0.74, 0.98, 0.66], gamma: 1.0, sat: 0.72,
    len: 0.50, top: 0.080, belly: 0.052, relief: 10,
    mouth: { basis: [0.052, 0.038], palp: [0.0330, 0.0190, 0.062] },
    leg: { curl: 1.2, len: 0.76, r: 0.0298, strip: 'rhipicephalus_bursa', tint: [0.72, 0.70, 0.70] },
    colMouth: 0x7c2c0e, rough: 0.32, coat: 0.39,
  },
  // Aç nimf: koyu kalkan, yarı saydam gri-kahve arka gövde
  ixodes_nymph: {
    donor: 'rhipicephalus_bursa', detail: 0.8, relief: 8,
    halfW: 0.162, len: 0.46, top: 0.078, belly: 0.056, front: 0.72, square: 0.92,
    scutum: { len: 0.25, w: 0.112 }, festoons: false, eyes: false, gut: 0.75,
    colScutum: 0x2c140b, colScutum2: 0x4a2612, colBody: 0x86603c, colMargin: 0x9c7850, colMouth: 0x54290f,
    mouth: { basis: [0.044, 0.024], palp: [0.0270, 0.0115, 0.078] },
    leg: { len: 0.77, r: 0.0284, strip: 'rhipicephalus_bursa', tint: [0.60, 0.62, 0.64] }, rough: 0.36, coat: 0.33,
  },
  // Erkek: gümüş-beyaz mine desenli (süslü) kahverengi kalkan, kısa kalın palpler
  dermacentor_adult: {
    donor: 'hyalomma_marginatum', detail: 1.0, relief: 10,
    halfW: 0.168, len: 0.52, top: 0.078, belly: 0.054, front: 0.72, square: 0.80,
    scutum: 'full', festoons: true, eyes: true, enamel: 0.50,
    colScutum: 0x41271b, colScutum2: 0x6a4430, colBody: 0x5c2f1c, colMargin: 0x4e2a1a, colMouth: 0x5e2c18,
    colEnamel: 0xa89b84,
    mouth: { basis: [0.056, 0.030], palp: [0.0290, 0.0170, 0.050] },
    leg: { len: 0.76, r: 0.0305, strip: 'hyalomma_marginatum', tint: [0.54, 0.52, 0.54] }, rough: 0.42, coat: 0.24,
  },
  // Dişi: yuvarlak kızıl-kahve gövde, kalkan ucunda tek beyaz leke, uzun ağız
  amblyomma_adult: {
    donor: 'rhipicephalus_bursa', detail: 1.0, relief: 10,
    halfW: 0.192, len: 0.48, top: 0.082, belly: 0.056, front: 0.74, square: 0.92,
    scutum: { len: 0.255, w: 0.135 }, festoons: true, eyes: true, loneStar: true,
    colScutum: 0x552815, colScutum2: 0x743c20, colBody: 0x743c20, colMargin: 0x86502e, colMouth: 0x74300f,
    colEnamel: 0xe9dfc4,
    mouth: { basis: [0.044, 0.026], palp: [0.0260, 0.0130, 0.100] },
    leg: { len: 0.80, r: 0.0284, strip: 'rhipicephalus_bursa', tint: [0.66, 0.65, 0.66] }, rough: 0.36, coat: 0.33,
  },
};
const DEFAULT_SPECIES = 'rhipicephalus_bursa';

// Bacak şeritlerindeki eklem çizgileri: koksa/trokanter | femur | patella | tibia | tarsus
const STRIP_JOINTS = {
  hyalomma_marginatum: [0, 0.09, 0.31, 0.55, 0.81, 1],
  rhipicephalus_bursa: [0, 0.05, 0.28, 0.53, 0.75, 1],
};

// ============================================================================
// FOTOĞRAF DOKULARININ YÜKLENMESİ
// ============================================================================

const photos = { images: {}, outlines: null };

let photosReady = null;
function loadPhotos() {
  photosReady ??= (async () => {
    const outlines = await (await fetch('/static/ticks/outlines.json')).json();
    const jobs = [];
    for (const id of Object.keys(outlines)) {
      for (const kind of ['top', 'detail', 'leg']) {
        if (kind === 'leg' && !STRIP_JOINTS[id]) continue;
        jobs.push(loadImage(`/static/ticks/${id}_${kind}.jpg`).then((im) => { photos.images[`${id}_${kind}`] = im; }));
      }
    }
    await Promise.all(jobs);
    photos.outlines = outlines;            // yalnızca hepsi geldiyse kullanılır
  })().catch((e) => console.warn('Kene fotoğraf dokuları yüklenemedi, çizim dokular kullanılacak:', e.message));
  return photosReady;
}

// ============================================================================
// GÖVDE KONTURU + SIRT DESENİ
// ============================================================================

function outlineAt(table, t) {
  const f = clamp01(t) * (table.length - 1), i = Math.min(table.length - 2, Math.floor(f));
  return lerp(table[i], table[i + 1], f - i);
}

// t: 0 = ön uç, 1 = arka uç
function halfWidth(sp, t) {
  if (sp.outline) {
    // Uçlarda kontur yuvarlanarak kapanır
    const close = Math.sqrt(Math.min(1, t / 0.03)) * Math.sqrt(Math.min(1, (1 - t) / 0.03));
    return outlineAt(sp.outline.halfWidth, t) * sp.len * close;
  }
  const cap = Math.pow(Math.max(0, 4 * t * (1 - t)), 0.5 * sp.square);
  return sp.halfW * cap * lerp(sp.front, 1, smooth(0, 0.62, t));
}

// Fotoğrafı olmayan türlerde sırtın (x, t) noktasındaki desen ve kabartma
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

  const wob = (fbm(nx * 0.5, nz * 0.5) - 0.5) * 0.006;    // sınırlar cetvelle çizilmiş gibi durmasın
  let scutum, scutumRim = 0;
  if (sp.scutum === 'full') {
    scutum = smooth(0.004, 0.012, edge);
  } else {
    const st = (t * sp.len) / sp.scutum.len;
    const sw = sp.scutum.w * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(st - 0.42) / 0.6, 2.4)), 0.5);
    const d = (st < 1.02 ? sw - sx : -1) + wob * 0.5;
    scutum = smooth(-0.002, 0.004, d);
    scutumRim = bump(d, 0.005);
  }

  const cervical = bump(sx - lerp(0.030, 0.062, smooth(0.08, 0.36, t)) + wob, 0.007) * smooth(0.05, 0.1, t) * (1 - smooth(0.26, 0.38, t));
  const lateral = bump(edge - 0.021 + wob, 0.005) * smooth(0.28, 0.42, t);
  const postMid = bump(sx + wob, 0.005) * smooth(0.60, 0.70, t) * (1 - smooth(0.88, 0.93, t));
  const postSide = bump(sx - 0.052 - (t - 0.6) * 0.05 + wob, 0.006) * smooth(0.58, 0.68, t) * (1 - smooth(0.82, 0.88, t));

  let festoon = 0;
  if (sp.festoons) {
    const ang = Math.atan2(x, z - sp.len * 0.02);
    const a = (ang / 2.15) * FESTOON_COUNT + 0.5, f = a - Math.floor(a);
    const inBand = (1 - smooth(0.022, 0.030, edge)) * (Math.abs(ang) < 1.08 ? 1 : 0) * smooth(0.7, 0.76, t);
    festoon = Math.max(bump(f, 0.10), bump(1 - f, 0.10)) * inBand;
  }

  const groove = Math.max(cervical * 0.8, lateral * 0.8, postMid * 0.6, postSide * 0.6);
  const mott = fbm(nx * 0.28 + 3, nz * 0.28 + 9);
  let macro = -0.0050 * groove - 0.0060 * festoon;
  if (sp.scutum !== 'full') macro += 0.0045 * scutum - 0.003 * scutumRim * (1 - scutum);

  let col = mixRgb(sp._colBody, sp._colMargin, clamp01(q * q * 0.8 + (mott - 0.5) * 0.9));
  if (sp.gut) {
    // Nimfte saydam kütikulanın altından görünen koyu bağırsak dalları
    const lobes = bump(Math.sin(Math.atan2(x, z - 0.05) * 4 + (mott - 0.5) * 3) * 0.5 + (mott - 0.5) * 1.6, 0.45);
    col = mixRgb(col, [38, 20, 13], sp.gut * lobes * smooth(0.018, 0.05, edge) * smooth(0.35, 0.5, t));
  }
  const plate = mixRgb(sp._colScutum, sp._colScutum2, clamp01((mott - 0.32) * 1.9));
  col = mixRgb(col, plate, scutum * (sp.scutum === 'full' ? smooth(0.004, 0.020, edge) * 0.92 : 0.96));

  let enamel = 0;
  if (sp.enamel) {
    // Süslü kalkan: iki yanda simetrik, kenarları erimiş mine lekeleri
    const p = fbm(sx * 30 + 4, z * 21 + 2) + 0.10 * smooth(0.02, 0.10, sx) - 0.05 + (noise(nx * 2.2, nz * 2.2) - 0.5) * 0.10;
    enamel = smooth(sp.enamel, sp.enamel + 0.09, p) * scutum * (1 - groove) * (1 - festoon);
  }
  if (sp.loneStar) {
    const d = Math.hypot(x, (t * sp.len - sp.scutum.len * 0.88) * 0.95);
    enamel = 1 - smooth(0.014, 0.024, d + (noise(nx * 1.5, nz * 1.5) - 0.5) * 0.012);
  }
  if (enamel > 0) col = mixRgb(col, sp._colEnamel, enamel * 0.85);

  let eye = 0;
  if (sp.eyes) {
    eye = 1 - smooth(0.005, 0.009, Math.hypot(edge - 0.011, z + sp.len * 0.21));
    col = mixRgb(col, [190, 146, 92], eye * 0.8);
    macro += 0.003 * eye;
  }
  const shade = 1 - 0.30 * groove - 0.45 * festoon;
  return { macro, col: col.map((c) => c * shade), scutum, groove, festoon, enamel };
}

// ============================================================================
// DOKU ATLASI: [0, 0.75] üstten gövde + ağız · [0.75, 1] bacak şeridi
// ============================================================================

function buildTextures(sp, size) {
  const ph = photos.outlines;
  const bw = Math.round(size * BODY_U), lw = size - bw;
  const top = sp.photo && ph ? imageSampler(photos.images[`${sp.id}_top`], bw, size) : null;
  const source = sp.photo ? sp.id : sp.donor;
  const detail = ph ? imageSampler(photos.images[`${source}_detail`], bw, size) : null;
  const donor = ph ? ph[source] : null;
  const strip = ph ? imageSampler(photos.images[`${sp.leg.strip}_leg`], lw, size) : null;
  const mouthCol = rgb(sp.colMouth);
  // Bacak rengi kullanıcının fotoğrafından geliyorsa şeridin yalnızca açık-koyu dokusu kullanılır
  let stripMean = 0;
  if (strip && sp.leg.color) {
    for (let k = 0; k < 200; k++) { const c = strip(0.2 + (k % 10) * 0.066, (k + 0.5) / 200); stripMean += (c[0] + c[1] + c[2]) / 600; }
  }

  return bakeMaps(size, [BODY_U], (u, v) => {
    if (u >= BODY_U) {
      const s = (u - BODY_U) / (1 - BODY_U);
      if (!strip) {
        const g = fbm(u * 100, v * 50);
        const k = 200 + (g - 0.5) * 90;
        return { col: [k, k, k], height: g * 3, rough: sp.rough + 0.1, ao: 1 };
      }
      const c = strip(s, v), lum = (c[0] + c[1] + c[2]) / 3;
      // Şeridin çözünürlüğünün altında kalan kitin dokusu: gözenek + boyuna lif
      const grain = fbm(s * 9, v * 60) - 0.5, fiber = noise(s * 26, v * 34) - 0.5;
      const pore = pits(s * 9, v * 62) * smooth(0.02, 0.12, s) * smooth(0.02, 0.12, 1 - s);
      const k = 0.94 + grain * 0.75 + fiber * 0.22 - pore * 0.18;
      return {
        col: (stripMean ? sp.leg.color.map((q) => q * (0.35 + 0.65 * lum / stripMean)) : grade(c, sp.leg.tint, 1.12, 0.66)).map((x) => x * k),
        height: lum * 0.03 + grain * 4 + fiber * 1.6 - pore * 2.2,
        rough: clamp01(sp.rough + 0.12 + pore * 0.2 - grain * 0.3), ao: 1 - pore * 0.35,
      };
    }

    const bu = u / BODY_U;
    const z = lerp(sp.z0, sp.len / 2, v);
    const t = Math.min(0.998, Math.max(0.002, z / sp.len + 0.5));
    if (top) {
      // Gövdenin en ön kenarı fotoğrafta bulanık: birkaç piksel içeriden örnekle
      const vs = z > -sp.len / 2 ? Math.max(v, (0.018 + sp.outline.mouth) / (1 + sp.outline.mouth)) : v;
      const c = top(bu, vs), d = detail(bu, vs)[0] / 128 - 1;
      return {
        col: grade(c, sp.gain, sp.gamma, sp.sat),
        height: Math.max(-0.7, Math.min(0.9, d)) * sp.relief,
        rough: sp.rough - Math.min(0.12, Math.max(-0.2, d * 0.35)), ao: clamp01(1 + Math.min(0, d) * 0.7),
      };
    }

    const lim = halfWidth(sp, t);
    const x = Math.max(-lim, Math.min(lim, (bu - 0.5) * 2 * sp.halfMax));
    const inMouth = z < -sp.len / 2;
    const p = dorsal(sp, x, t);
    let d;
    if (donor) {                          // yakın türün gerçek kitin ayrıntısı, aynı (q, t) noktasından
      const q = (x / Math.max(lim, 1e-4)) * 0.94;
      const du = 0.5 + (q * outlineAt(donor.halfWidth, t)) / (2 * donor.halfMax);
      d = (detail(du, (t + donor.mouth) / (1 + donor.mouth))[0] / 128 - 1) * sp.detail;
    } else {
      d = -0.4 * pits(x * 87, z * 87) + (fbm(x * 33, z * 24) - 0.5) * 0.6;
    }
    d *= lerp(0.55, 1, p.scutum);
    const k = inMouth ? 0.9 + noise(x * 300, z * 300) * 0.25 : 1 + d * 0.75;
    return {
      col: (inMouth ? mouthCol : p.col).map((c) => c * k),
      height: inMouth ? 0 : (p.macro * 0.6 / sp.halfMax) * 384 + d * sp.relief,
      rough: clamp01(lerp(sp.rough + 0.10, sp.rough, p.scutum) + 0.2 * p.groove + 0.12 * p.enamel - d * 0.2),
      ao: clamp01(1 - 0.3 * p.groove - 0.5 * p.festoon + Math.min(0, d) * 0.6),
    };
  });
}

// ============================================================================
// GEOMETRİ
// ============================================================================

function addBody(b, sp, bodyY) {
  b.loft({
    z0: -sp.len / 2, len: sp.len, y: bodyY, rows: 46, cols: 48,
    half: (t) => halfWidth(sp, t),
    top: (t) => sp.top * Math.pow(4 * t * (1 - t), 0.42) * lerp(0.42, 1, smooth(0, 0.42, t)),
    belly: (t) => sp.belly * Math.pow(4 * t * (1 - t), 0.42) * lerp(0.42, 1, smooth(0, 0.42, t)),
    uvOf: (x, t, z) => sp.uv(x, z),
    disp: sp.outline ? null : (x, t) => dorsal(sp, x * 0.999, t).macro,
    col: color(0xffffff), under: new THREE.Color(0.62, 0.55, 0.50),
  });

  // Gövde kenarındaki seyrek kıllar
  const hair = color(0xb08a5c);
  for (let i = 0; i < 60; i++) {
    const t = 0.12 + hash2(i, 5) * 0.84, side = i % 2 ? 1 : -1;
    const w = halfWidth(sp, t), z = (t - 0.5) * sp.len;
    const len = 0.008 + hash2(i, 9) * 0.010, up = (hash2(i, 13) - 0.3) * 0.014;
    b.seta([side * w * 0.985, bodyY + 0.004, z],
      [side * (w + len), bodyY + 0.004 + up, z + len * (0.3 + (t - 0.4))], 0.0007, hair, BODY_BONE);
  }
}

function addMouthparts(b, sp, bodyY) {
  const { basis: [W, depth], palp: [px, pw, L] } = sp.mouth;
  const white = color(0xffffff), z0 = -sp.len / 2, y = bodyY - 0.002;
  const uv = (a, i, x, z) => sp.uv(x, z);       // ağız parçaları da fotoğrafı üstten alır
  const ring = (z, ry, rx, x = 0, dy = 0) => ({ c: [x, y + dy, z], r: [ry, rx], col: white });

  // Basis capituli: gövdenin içinden çıkan altıgenimsi taban
  b.tube([
    ring(z0 + 0.045, 0.020, W * 0.80), ring(z0 + 0.010, 0.024, W * 0.92), ring(z0 - depth * 0.35, 0.025, W),
    ring(z0 - depth * 0.75, 0.023, W * 0.92), ring(z0 - depth, 0.018, W * 0.74), ring(z0 - depth * 1.06, 0.002, W * 0.10),
  ], [0, 0, -1], BODY_BONE, 14, uv);

  // Hipostom (dişli alt iğne) + iki kelisera kını
  const h0 = z0 - depth * 0.85, gap = Math.max(0.006, px - pw * 0.9);
  const hypo = [];
  for (let i = 0; i <= 11; i++) {
    const s = i / 11, tooth = i % 2 ? 1.08 : 0.95;
    hypo.push(ring(h0 - s * L * 0.96, lerp(0.010, 0.003, s * s), Math.max(0.001, gap * lerp(1, 0.75, s) * tooth * (s > 0.95 ? 0.3 : 1)), 0, -0.005));
  }
  b.tube(hypo, [0, 0, -1], BODY_BONE, 10, uv);
  for (const sd of [-1, 1]) {
    b.tube([ring(h0, 0.006, gap * 0.42, sd * gap * 0.42, 0.005), ring(h0 - L * 0.75, 0.0045, gap * 0.36, sd * gap * 0.40, 0.003),
      ring(h0 - L * 0.90, 0.0005, 0.0005, sd * gap * 0.38, 0.002)], [0, 0, -1], BODY_BONE, 6, uv);

    // Palp: üç görünür segment; dış yüzü bombeli, içi düzce
    const prof = [[-0.06, 0.55], [0.04, 0.80], [0.12, 0.74], [0.17, 0.90], [0.36, 1.04], [0.56, 1.02], [0.61, 0.90], [0.67, 1.0], [0.84, 0.90], [0.95, 0.60], [1.0, 0.05]];
    b.tube(prof.map(([s, k]) => ring(h0 - s * (L + depth * 0.15), pw * k * 0.95, pw * k, sd * px, 0.002)), [0, 0, -1], BODY_BONE, 10, uv);
    for (let i = 0; i < 9; i++) {
      const s = 0.12 + i * 0.1, z = h0 - L * s;
      b.seta([sd * (px + pw * 0.9), y + 0.003, z], [sd * (px + pw + 0.007), y + 0.005 + hash2(i, 3) * 0.005, z - 0.006], 0.0006, color(0xc9a678), BODY_BONE);
    }
  }
}

// Bacak çiftleri: gövdeye bağlanma (z, gövde boyuna oran), yön ve segment boyları
// bend: dizin yatay kıvrımı (+ öne, - arkaya); bacağa üstten bakışta yay verir
const LEG_PAIRS = [
  { z: -0.34, yaw: 0.60, bend: 1.15, femur: 0.122, tibia: 0.172, tarsus: 0.092 },
  { z: -0.22, yaw: 0.20, bend: -0.28, femur: 0.112, tibia: 0.156, tarsus: 0.082 },
  { z: -0.10, yaw: -0.20, bend: -0.77, femur: 0.122, tibia: 0.168, tarsus: 0.088 },
  { z: 0.03, yaw: -0.56, bend: -0.95, femur: 0.140, tibia: 0.196, tarsus: 0.102 },
];

function legLayout(sp, bodyY) {
  const legs = [];
  const fat = sp.belly > 0.1;
  LEG_PAIRS.forEach((p, pairIdx) => {
    const hipX = halfWidth(sp, p.z + 0.5) * (fat ? 0.66 : 0.80);
    const hipY = bodyY - (fat ? sp.belly * 0.60 : 0.018);
    const k = sp.leg.len;
    const seg = { femur: p.femur * k, tibia: p.tibia * k, tarsus: p.tarsus * k, coxa: 0.036 };
    const femurZ = Math.min(0.55, Math.max(0.30, 0.46 - (hipY - 0.07) * 1.2));
    const bend = p.bend * (sp.leg.curl || 1);
    const st = solveStance(hipY, seg.femur, seg.tibia, seg.tarsus, bend, femurZ, -0.24);
    for (const side of [-1, 1]) {
      const groupA = (pairIdx % 2 === 0) === (side === -1);
      legs.push({
        side, pairIdx, groupPhase: groupA ? 0 : Math.PI, hip: [side * hipX, hipY, p.z * sp.len],
        yaw: p.yaw, bend, seg, st, isFrontSensor: pairIdx === 0,
      });
    }
  });
  return legs;
}

// Bacak, tüm eklem açıları sıfırken (düz ±X boyunca) kurulur; pozu kemikler verir
function addLeg(b, sp, leg, li) {
  const { side, hip, seg } = leg;
  const R = sp.leg.r * (leg.pairIdx === 3 ? 1.06 : 1);
  const white = color(0xffffff), dir = [side, 0, 0];
  const J = STRIP_JOINTS[sp.leg.strip];

  // prof: [boy oranı, yarıçap oranı, yay (y sapması)] · v0..v1: fotoğraf şeridindeki aralık
  const segment = (x0, len, prof, part, v0, v1, flat = 0.92) => b.tube(
    prof.map(([s, r, arc = 0]) => ({ c: [hip[0] + side * (x0 + s * len), hip[1] + arc * R, hip[2]], r: [R * r, R * r * flat], col: white })),
    dir, boneOf(li, part), 12,
    (a, i) => [0.875 + 0.112 * Math.sin(a), lerp(v0, v1, clamp01(prof[i][0]))]);

  // Koksa plakası + trokanter (gövde altına gömülü başlar)
  segment(-0.050, 0.050 + seg.coxa, [
    [0, 0.05], [0.10, 1.05], [0.42, 1.38], [0.56, 1.20], [0.62, 0.92], [0.70, 1.02], [0.90, 0.96], [0.97, 0.80], [1.03, 0.05],
  ], 0, J[0], J[1], 1.05);

  const xF = seg.coxa;
  segment(xF - R * 0.6, seg.femur + R * 0.6, [
    [0, 0.05], [0.02, 0.50], [0.06, 0.78], [0.12, 0.90], [0.30, 1.06, 0.05], [0.55, 1.12, 0.08],
    [0.80, 1.06, 0.05], [0.90, 1.08], [0.95, 1.02], [0.99, 0.72], [1.01, 0.05],
  ], 1, J[1], J[2]);

  // Patella ve tibia: tek kemikte, boğumla ayrılan iki segment
  const xT = xF + seg.femur, patella = seg.tibia * 0.46;
  segment(xT - R * 0.6, patella + R * 0.6, [
    [0, 0.05], [0.03, 0.50], [0.09, 0.78], [0.20, 0.90, 0.10], [0.45, 1.0, 0.22], [0.75, 0.98, 0.24], [0.88, 1.0, 0.22], [0.95, 0.94, 0.20], [1.0, 0.66, 0.20], [1.02, 0.05, 0.20],
  ], 2, J[2], J[3]);
  segment(xT + patella - R * 0.5, seg.tibia - patella + R * 0.5, [
    [0, 0.05, 0.20], [0.03, 0.48, 0.20], [0.09, 0.72, 0.20], [0.20, 0.82, 0.20], [0.50, 0.90, 0.16], [0.78, 0.86, 0.08], [0.90, 0.88, 0.03], [0.96, 0.80], [1.0, 0.56], [1.02, 0.05],
  ], 2, J[3], J[4]);

  const xA = xT + seg.tibia;
  segment(xA - R * 0.5, seg.tarsus - 0.012 + R * 0.5, [
    [0, 0.05], [0.03, 0.42], [0.08, 0.60], [0.20, 0.70], [0.45, 0.76, 0.06], [0.66, 0.64, 0.05], [0.84, 0.42], [0.95, 0.27], [1.0, 0.06],
  ], 3, J[4], J[5]);

  // Pretarsus: iki kıvrık pençe + pulvillus yastığı
  const xE = hip[0] + side * (xA + seg.tarsus - 0.018), bone = boneOf(li, 3);
  const pale = color(0xb89468), dark = color(0x3a1a0c), hairUV = () => [0.995, 0.004];
  b.ellipsoid([xE + side * 0.005, hip[1] - 0.002, hip[2]], [0.0050, 0.0026, 0.0045], pale, bone, 6, 5, hairUV);
  for (const c of [-1, 1]) {
    b.tube([
      { c: [xE, hip[1], hip[2] + c * 0.0015], r: [0.0018, 0.0018], col: dark },
      { c: [xE + side * 0.010, hip[1] + 0.003, hip[2] + c * 0.005], r: [0.0013, 0.0013], col: dark },
      { c: [xE + side * 0.018, hip[1] - 0.002, hip[2] + c * 0.008], r: [0.0003, 0.0003], col: dark },
    ], dir, bone, 5, hairUV);
  }

  // Duyu kılları: segment uçlarında ve tarsusta sıklaşır
  const hair = color(0xc4a070);
  [[xF, seg.femur, 1, 1.05, 8], [xT, seg.tibia, 2, 0.90, 16], [xA, seg.tarsus, 3, 0.62, 12]].forEach(([x0, len, part, rad, count]) => {
    for (let i = 0; i < count; i++) {
      const s = 0.10 + ((i + hash2(li * 7 + i, part)) / count) * 0.80;
      const a = hash2(li * 13 + i, part + 20) * Math.PI * 2;
      const r = R * rad * 0.94, l = 0.006 + hash2(i, li + part) * 0.007;
      const cx = hip[0] + side * (x0 + s * len), cy = Math.cos(a), cz = Math.sin(a) * 0.92;
      b.seta([cx, hip[1] + cy * r, hip[2] + cz * r],
        [cx + side * l * 0.8, hip[1] + cy * (r + l), hip[2] + cz * (r + l)], 0.0006, hair, boneOf(li, part));
    }
  });
}

// ============================================================================
// PAYLAŞILAN TÜR VARLIKLARI + BİREY OLUŞTURMA
// ============================================================================

const assetCache = new Map();

function getSpeciesAssets(id, texSize) {
  const name = SPECIES[id] ? id : DEFAULT_SPECIES;
  const key = `${name}@${texSize}`;
  if (assetCache.has(key)) return assetCache.get(key);

  const sp = { ...SPECIES[name], id: name };
  for (const f of ['colScutum', 'colScutum2', 'colBody', 'colMargin', 'colEnamel']) sp[`_${f}`] = rgb(sp[f] || 0);
  if (sp.photo && photos.outlines) {
    sp.outline = photos.outlines[name];
    sp.halfMax = sp.outline.halfMax * sp.len;
    sp.z0 = -sp.len / 2 - sp.outline.mouth * sp.len;
  } else {
    if (sp.photo) {                       // fotoğraf yüklenemedi: sade çizim yedeği
      Object.assign(sp, { photo: false, halfW: 0.16, front: 0.75, square: 0.8, scutum: 'full', festoons: true, detail: 1,
        _colScutum: [60, 32, 22], _colScutum2: [96, 52, 34], _colBody: [110, 50, 28], _colMargin: [126, 62, 36] });
    }
    sp.halfMax = sp.halfW * 1.02;
    sp.z0 = -sp.len / 2 - sp.mouth.basis[1] - sp.mouth.palp[2] - 0.01;
  }
  sp.uv = (x, z) => [(0.5 + x / (2 * sp.halfMax)) * BODY_U, (z - sp.z0) / (sp.len / 2 - sp.z0)];

  const bodyY = sp.belly + 0.034;        // karın ile zemin arasındaki boşluk
  // Geometri doku boyundan bağımsızdır; varsa diğer boydan paylaşılır
  const twin = [...assetCache.entries()].find(([k]) => k.startsWith(`${name}@`))?.[1];
  let geometry = twin?.geometry, legs = twin?.legs;
  if (!geometry) {
    legs = legLayout(sp, bodyY);
    const b = new MeshBuilder();
    addBody(b, sp, bodyY);
    addMouthparts(b, sp, bodyY);
    legs.forEach((leg, li) => addLeg(b, sp, leg, li));
    geometry = b.build();
  }
  const material = makeMaterial(buildTextures(sp, texSize), { clearcoat: sp.coat, clearcoatRoughness: 0.32 });
  const assets = {
    geometry, material, legs,
    hit: { size: [sp.halfMax * 1.35, sp.top + sp.belly, sp.len * 0.62], at: [0, bodyY, 0] },
    footprint: [sp.halfMax * 2, sp.len],
  };
  assetCache.set(key, assets);
  return assets;
}

/** Fotoğraf dokularını yükler ve verilen türleri önceden üretir (sahada kare takılmasın). */
export async function preloadTickModels(ids = []) {
  await loadPhotos();
  for (const id of ids) {
    getSpeciesAssets(id, 512);
    await new Promise((r) => setTimeout(r));
  }
}

/**
 * Kullanıcının işaretlediği fotoğraftan kene türü tanımlar (sunucu: /api/photo-model).
 * model: { outline, top, detail, legColor, thickness 0..1 (aç → kan emmiş), colorsOnly }
 */
export async function registerPhotoTick(id, model) {
  const [, top, detail] = await Promise.all([loadPhotos(), loadImage(model.top), loadImage(model.detail)]);
  releasePhotoTick(id);
  photos.images[`${id}_top`] = top;
  photos.images[`${id}_detail`] = detail;
  photos.outlines ??= {};
  photos.outlines[id] = model.outline;
  const f = clamp01(model.thickness ?? 0.2), len = lerp(0.50, 0.62, f);
  const front = model.outline.halfWidth[2] * len, mouthLen = Math.max(0.05, model.outline.mouth * len);
  const basis = Math.min(0.055, Math.max(0.034, front * 0.62));
  SPECIES[id] = {
    photo: true, gain: [1.04, 1.0, 0.94], gamma: 1.06, sat: 0.95, relief: lerp(9, 5, f),
    len, top: lerp(0.070, 0.190, f), belly: lerp(0.050, 0.140, f),
    mouth: { basis: [basis, mouthLen * 0.30], palp: [basis * 0.60, basis * 0.34, mouthLen * 0.72] },
    leg: { len: lerp(0.80, 0.70, f), r: lerp(0.0285, 0.0260, f), strip: 'rhipicephalus_bursa', tint: [0.7, 0.7, 0.7], color: model.legColor },
    colMouth: 0x7c2c0e, rough: 0.38, coat: 0.30,
  };
}

export function releasePhotoTick(id) {
  for (const [key, a] of [...assetCache]) {
    if (!key.startsWith(`${id}@`)) continue;
    disposeAssets(a);
    assetCache.delete(key);
  }
  delete SPECIES[id];
  delete photos.images[`${id}_top`];
  delete photos.images[`${id}_detail`];
  if (photos.outlines) delete photos.outlines[id];
}

/** Tek bir kene bireyi. texSize: sahada 512, yakın incelemede 1024. */
export function createTickModel(speciesId, texSize = 512) {
  const assets = getSpeciesAssets(speciesId, texSize);
  return { ...instantiate(assets), footprint: assets.footprint };
}
