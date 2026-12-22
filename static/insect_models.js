import * as THREE from './vendor/three.module.min.js';
import {
  clamp01, lerp, smooth, bump, mixRgb, color, hash2, noise, fbm, pits,
  MeshBuilder, bakeMaps, makeMaterial, solveStance, instantiate, boneOf, BODY_BONE, loadImage, imageSampler, disposeAssets,
} from './creature_kit.js';

// ============================================================================
// Hedef Dışı Canlılar (insect_models.js): örümcek, karınca, uğur böceği, akar
// Kenelerle aynı yapı: tür başına bir kez üretilen geometri + doku, birey başına
// tek SkinnedMesh. Gövdeler kapalı hacim, kıl/kürk gerçek geometridir.
//
// Atlas: [0, .5] arka gövde · [.5, .75] ön gövde/baş · [.75, .97] bacak · [.97, 1] parlak göz
// ============================================================================

const SEAMS = [0.5, 0.75, 0.97];
const A = (hw) => (x, t) => [0.25 + (x / hw) * 0.24, 0.01 + t * 0.98];
const B = (hw, v0 = 0, v1 = 1) => (x, t) => [0.625 + (x / hw) * 0.12, lerp(v0, v1, 0.02 + t * 0.96)];
const EYE = () => [0.985, 0.5];
const NEUTRAL = () => [0.995, 0.004];
// Küçük uzantılar bacak kitinini örnekler (düz renk yerine gerçek yüzey dokusu)
const CHITIN = (a, i) => [0.86 + 0.10 * Math.sin(a), 0.22 + (i % 12) * 0.018];
const WHITE = color(0xffffff);
const egg = (w, p = 1) => (t) => w * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.5 * p);

// Boyayı bölgelere dağıtır: arka(x, t), ön(x, t), bacak(s, v) · x, s ∈ [-1, 1]
function paintAtlas(size, layers, skin = null) {
  const { rear, front, leg, eye = [6, 6, 8] } = skin ? skin.wrap(layers) : layers;
  return bakeMaps(size, SEAMS, (u, v) => {
    if (u < 0.5) return rear((u - 0.25) / 0.24, clamp01((v - 0.01) / 0.98));
    if (u < 0.75) return front((u - 0.625) / 0.12, v);
    if (u < 0.97) return leg((u - 0.86) / 0.11, v);
    return { col: eye, height: 0, rough: 0.06, ao: 1 };
  });
}

// ---- Fotoğraftan giydirme ----
// Canlının fotoğraftaki boyuna payları: [ön, arka] · hangi gövde parçası nereye düşer
const PHOTO_SPANS = {
  spider: { front: () => [0.0, 0.42], rear: [0.42, 1.0] },
  ant: { front: (v) => (v < 0.5 ? [0.0, 0.25] : [0.25, 0.58]), rear: [0.58, 1.0] },
  beetle: { front: (v) => (v < 0.5 ? [0.0, 0.10] : [0.08, 0.27]), rear: [0.25, 1.0] },
  mite: { front: () => [0.0, 0.2], rear: [0.0, 1.0] },
};
const luma = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;

/** Fotoğraf verisini iskeletin boyama katmanlarına ve kıl rengine uygulayan "deri". */
function createSkin(kind, model, top, detail) {
  const W = 384, H = 512, topAt = imageSampler(top, W, H), detailAt = imageSampler(detail, W, H);
  const { halfWidth, halfMax } = model.outline, spans = PHOTO_SPANS[kind];
  const hw = (t) => { const f = clamp01(t) * 32, i = Math.min(31, Math.floor(f)); return lerp(halfWidth[i], halfWidth[i + 1], f - i); };
  const at = (fn, x, t) => fn(0.5 + (Math.max(-1, Math.min(1, x)) * 0.93 * hw(t)) / (2 * halfMax), clamp01(t));
  const grade = (c) => { const l = luma(c); return c.map((v) => l + (v - l) * 0.96); };
  const { rear: rearMean, head, mid } = model.palette;   // arka plandan ayıklanmış bölge renkleri

  // Şablon boyasının açık-koyu desenini koruyup rengini fotoğrafa çeker
  const recolor = (paint, target) => {
    let ref = 0;
    for (let i = 0; i < 80; i++) ref += luma(paint(((i % 8) - 3.5) * 0.24, (Math.floor(i / 8) + 0.5) / 10).col) / 80;
    return (x, t) => {
      const p = paint(x, t), k = Math.min(1.9, luma(p.col) / Math.max(8, ref));
      return { ...p, col: (typeof target === 'function' ? target(t) : target).map((c) => c * k) };
    };
  };
  const project = (paint, span) => (x, t) => {
    const p = paint(x, t), [a, b] = typeof span === 'function' ? span(t) : span;
    const local = typeof span === 'function' && kind !== 'spider' && kind !== 'mite' ? (t < 0.5 ? t * 2 : t * 2 - 1) : t;
    const pt = lerp(a, b, local), d = at(detailAt, x, pt)[0] / 128 - 1;
    return { ...p, col: grade(at(topAt, x, pt)), height: Math.max(-0.7, Math.min(0.9, d)) * 7, rough: clamp01(p.rough - d * 0.15), ao: clamp01(1 + Math.min(0, d) * 0.6) };
  };
  return {
    outline: hw,
    // Şablona göre genişlik: gövde boyuna oran üzerinden, aşırıya kaçmadan
    widthRatio: (templateRatio) => (model.colorsOnly ? 1 : Math.max(0.72, Math.min(1.35, halfMax / templateRatio))),
    shape: !model.colorsOnly,
    fur: (q, t) => {
      const c = model.colorsOnly ? rearMean : grade(at(topAt, q * 0.9, lerp(spans.rear[0], spans.rear[1], t)));
      return new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
    },
    wrap: (layers) => ({
      ...layers,
      rear: model.colorsOnly ? recolor(layers.rear, rearMean) : project(layers.rear, spans.rear),
      front: model.colorsOnly
        ? recolor(layers.front, (v) => (v < 0.5 ? head : mid))
        : project(layers.front, spans.front),
      leg: recolor(layers.leg, model.legColor),
    }),
  };
}

// Eklemli bacak: radii = [koksa, femur, tibia, tarsus ucu]; swell = segment şişkinliği
function addLeg(b, leg, li, { R, swell = 0.12, claws = true, hairs = 0, hairLen = 0.02, hairCol = 0x8a7a60, spines = 0 }) {
  const { side, hip, seg } = leg, dir = [side, 0, 0];
  const tube = (x0, len, prof, part, v0, v1) => b.tube(
    prof.map(([s, r, arc = 0]) => ({ c: [hip[0] + side * (x0 + s * len), hip[1] + arc, hip[2]], r: [r, r * 0.92], col: WHITE })),
    dir, boneOf(li, part), 10, (a, i) => [0.86 + 0.10 * Math.sin(a), lerp(v0, v1, clamp01(prof[i][0]))]);
  const seg3 = (x0, len, r0, r1, part, v0, v1) => {
    const rm = ((r0 + r1) / 2) * (1 + swell);
    tube(x0 - r0 * 0.6, len + r0 * 0.6, [
      [0, r0 * 0.05], [0.02, r0 * 0.55], [0.07, r0 * 0.88], [0.25, lerp(r0, rm, 0.7)], [0.5, rm], [0.8, lerp(rm, r1, 0.7)], [0.94, r1 * 1.02], [0.99, r1 * 0.7], [1.01, r1 * 0.05],
    ], part, v0, v1);
  };
  const [rc, rf, rt, re] = R;
  tube(-rc * 1.2, seg.coxa + rc * 1.2, [[0, rc * 0.1], [0.25, rc], [0.6, rc * 1.05], [0.9, rf], [1.02, rf * 0.1]], 0, 0, 0.12);
  const xF = seg.coxa, xT = xF + seg.femur, xA = xT + seg.tibia;
  seg3(xF, seg.femur, rf, rf * 0.9, 1, 0.12, 0.42);
  seg3(xT, seg.tibia, rf * 0.85, rt, 2, 0.42, 0.74);
  seg3(xA, seg.tarsus - re, rt * 0.86, re, 3, 0.74, 1);

  if (claws) {
    const xE = hip[0] + side * (xA + seg.tarsus - re * 1.5), dark = color(0x1c120c);
    for (const c of [-1, 1]) {
      b.tube([
        { c: [xE, hip[1], hip[2] + c * re * 0.3], r: [re * 0.45, re * 0.45], col: dark },
        { c: [xE + side * re * 1.4, hip[1] + re * 0.3, hip[2] + c * re * 0.9], r: [re * 0.3, re * 0.3], col: dark },
        { c: [xE + side * re * 2.4, hip[1] - re * 0.5, hip[2] + c * re * 1.3], r: [re * 0.06, re * 0.06], col: dark },
      ], dir, boneOf(li, 3), 5, NEUTRAL);
    }
  }
  const hc = color(hairCol);
  const parts = [[xF, seg.femur, 1, rf], [xT, seg.tibia, 2, (rf + rt) / 2], [xA, seg.tarsus, 3, (rt + re) / 2]];
  parts.forEach(([x0, len, part, r], pi) => {
    for (let i = 0; i < hairs + spines; i++) {
      const spine = i >= hairs;
      const s = 0.05 + hash2(li * 131 + i, part) * 0.9, a = hash2(li * 57 + i, part + 9) * Math.PI * 2;
      const l = hairLen * (0.6 + hash2(i, li + part) * 0.8) * (spine ? 1.7 : 1), rr = r * 0.95;
      const cx = hip[0] + side * (x0 + s * len), cy = Math.cos(a), cz = Math.sin(a) * 0.92;
      b.seta([cx, hip[1] + cy * rr, hip[2] + cz * rr], [cx + side * l * 0.75, hip[1] + cy * (rr + l), hip[2] + cz * (rr + l)],
        spine ? 0.0016 : 0.0009, hc.clone().multiplyScalar(0.7 + hash2(i, 77 + pi) * 0.6), boneOf(li, part));
    }
  });
}

function layoutLegs(pairs, hipY, { femurZ, tarsusZ = -0.25, yawAmp = 0.28, liftAmp = 0.24, sensor = false }) {
  const legs = [];
  pairs.forEach((p, pairIdx) => {
    const y = hipY + (p.dy || 0), seg = { coxa: p.coxa ?? 0.03, femur: p.femur, tibia: p.tibia, tarsus: p.tarsus };
    const st = solveStance(y, seg.femur, seg.tibia, seg.tarsus, p.bend || 0, femurZ, tarsusZ);
    for (const side of [-1, 1]) {
      const groupA = (pairIdx % 2 === 0) === (side === -1);
      legs.push({ side, pairIdx, groupPhase: groupA ? 0 : Math.PI, hip: [side * p.x, y, p.z], yaw: p.yaw, bend: p.bend || 0, seg, st, yawAmp, liftAmp, isFrontSensor: sensor && pairIdx === 0 });
    }
  });
  return legs;
}

// Loft yüzeyine kürk: her kıl yüzey normaline yakın, kuyruğa doğru yatık çıkar
function addFur(b, { z0, len, y, half, top, belly }, count, { length, width, lean = 0.8, col, seed = 0, colFn, belowToo = false }) {
  for (let i = 0; i < count; i++) {
    const t = 0.02 + hash2(i, seed) * 0.96;
    const a = (belowToo ? hash2(i, seed + 1) * 2 - 0.5 : hash2(i, seed + 1)) * Math.PI;
    const q = Math.cos(a), up = Math.sin(a), w = half(t);
    const lens = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(q), 2.3)), 0.72);
    const yc = typeof y === 'function' ? y(t) : y;
    const p = [q * w, yc + (up >= 0 ? top(t) * lens : -belly(t) * Math.pow(lens, 0.8)), z0 + t * len];
    const l = length * (0.6 + hash2(i, seed + 2) * 0.8);
    const jitter = (hash2(i, seed + 3) - 0.5) * 0.7;
    const n = new THREE.Vector3(q / Math.max(w, 1e-3) + jitter * 3, up / Math.max(up >= 0 ? top(t) : belly(t), 1e-3), (t - 0.5) * 2.4 / len).normalize();
    n.z += lean; n.normalize();
    const c = (colFn ? colFn(q, t, i) : color(col)).clone().multiplyScalar(0.75 + hash2(i, seed + 4) * 0.5);
    b.seta(p, [p[0] + n.x * l, p[1] + n.y * l, p[2] + n.z * l], width, c, BODY_BONE);
  }
}

const widen = (loft, k) => { const h = loft.half; loft.half = (t) => h(t) * k; };
const mirror = (fn) => { fn(-1); fn(1); };

// ============================================================================
// KURT ÖRÜMCEĞİ (Lycosidae)
// ============================================================================

function buildSpider(size, skin = null) {
  const b = new MeshBuilder(), Y = 0.135;
  const abd = {
    z0: 0.045, len: 0.40, y: (t) => Y + 0.018 + 0.012 * Math.sin(t * Math.PI), rows: 40, cols: 40,
    half: (t) => 0.142 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.42) * lerp(0.82, 1.05, smooth(0.1, 0.6, t)),
    top: (t) => 0.120 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.45), belly: (t) => 0.095 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.45),
  };
  // Baş-göğüs: önde dar ve yüksek (göz bölgesi), arkada geniş
  const pro = {
    z0: -0.285, len: 0.335, y: Y, rows: 36, cols: 36,
    half: (t) => lerp(0.070, 0.128, smooth(0.05, 0.62, t)) * Math.pow(Math.min(1, t / 0.05), 0.5) * Math.pow(clamp01((1 - t) / 0.30), 0.55),
    top: (t) => lerp(0.092, 0.078, smooth(0, 0.6, t)) * Math.pow(Math.min(1, t / 0.05), 0.5) * Math.pow(clamp01((1 - t) / 0.32), 0.6),
    belly: (t) => 0.050 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.4),
  };
  if (skin) widen(abd, skin.widthRatio(0.20));
  const under = color(0x8f8068);
  b.loft({ ...abd, uvOf: A(0.150 * (skin ? skin.widthRatio(0.20) : 1)), col: WHITE, under });
  b.loft({ ...pro, uvOf: B(0.135), col: WHITE, under, disp: (x, t) => -0.006 * bump(x, 0.006) * smooth(0.5, 0.6, t) * (1 - smooth(0.72, 0.8, t)) });
  b.tube([{ c: [0, Y, 0.02], r: [0.022, 0.022], col: under }, { c: [0, Y + 0.004, 0.075], r: [0.024, 0.024], col: under }], [0, 0, 1], BODY_BONE, 8, NEUTRAL);

  // 8 göz: altta dört küçük, ortada öne bakan iki iri, üstte geride iki
  const eye = (x, y, z, r) => b.ellipsoid([x, y, z], [r, r, r], WHITE, BODY_BONE, 12, 8, EYE);
  mirror((s) => {
    eye(s * 0.022, Y + 0.056, -0.281, 0.0185); eye(s * 0.047, Y + 0.082, -0.243, 0.0145);
    eye(s * 0.010, Y + 0.028, -0.287, 0.0075); eye(s * 0.029, Y + 0.027, -0.284, 0.0065);
    // Keliser + zehir dişi
    b.tube([
      { c: [s * 0.026, Y + 0.012, -0.268], r: [0.024, 0.024], col: color(0x6b4a30) }, { c: [s * 0.028, Y - 0.018, -0.298], r: [0.029, 0.027], col: color(0x5a3a24) },
      { c: [s * 0.027, Y - 0.058, -0.302], r: [0.022, 0.021], col: color(0x45291a) }, { c: [s * 0.025, Y - 0.078, -0.296], r: [0.008, 0.008], col: color(0x2a1810) },
    ], [0, -1, -0.25], BODY_BONE, 10, NEUTRAL);
    b.tube([
      { c: [s * 0.030, Y - 0.070, -0.300], r: [0.007, 0.007], col: color(0x241008) }, { c: [s * 0.018, Y - 0.088, -0.300], r: [0.004, 0.004], col: color(0x180a06) }, { c: [s * 0.006, Y - 0.090, -0.297], r: [0.0006, 0.0006], col: color(0x180a06) },
    ], [-s, -0.4, 0], BODY_BONE, 6, NEUTRAL);
    // İp memecikleri
    b.tube([{ c: [s * 0.014, Y + 0.008, 0.425], r: [0.012, 0.012], col: under }, { c: [s * 0.018, Y + 0.004, 0.462], r: [0.007, 0.007], col: under }, { c: [s * 0.019, Y + 0.003, 0.470], r: [0.001, 0.001], col: under }], [0, 0, 1], BODY_BONE, 7, NEUTRAL);
  });

  const legs = layoutLegs([
    { x: 0.098, z: -0.185, yaw: 0.86, bend: 0.10, femur: 0.245, tibia: 0.275, tarsus: 0.175 },
    { x: 0.116, z: -0.125, yaw: 0.34, bend: 0.06, femur: 0.230, tibia: 0.255, tarsus: 0.165 },
    { x: 0.118, z: -0.065, yaw: -0.22, bend: -0.06, femur: 0.220, tibia: 0.245, tarsus: 0.165 },
    { x: 0.100, z: -0.005, yaw: -0.80, bend: -0.10, femur: 0.265, tibia: 0.310, tarsus: 0.205 },
  ], Y - 0.022, { femurZ: 0.66, tarsusZ: -0.34, yawAmp: 0.30, liftAmp: 0.28 });
  legs.forEach((l, i) => addLeg(b, l, i, { R: [0.024, 0.0215, 0.0145, 0.0065], swell: 0.10, hairs: 85, hairLen: 0.017, hairCol: 0x9a8a70, spines: 5 }));

  // Pedipalpler: öne uzanan iki kısa hareketli uzantı
  const feelers = [-1, 1].map((side) => ({ side, at: [side * 0.055, Y - 0.018, -0.262] }));
  feelers.forEach((f, i) => {
    const bone = 1 + legs.length * 4 + i, s = f.side, [x, y, z] = f.at, c = color(0xd8ccb8);
    b.tube([[0, 0, 0, 0.013], [0.018, 0.022, -0.045, 0.014], [0.026, 0.016, -0.085, 0.0125], [0.026, -0.018, -0.125, 0.012], [0.022, -0.052, -0.148, 0.013], [0.020, -0.072, -0.158, 0.002]]
      .map(([dx, dy, dz, r]) => ({ c: [x + s * dx, y + dy, z + dz], r: [r, r], col: c })), [0, -0.2, -1], bone, 9, CHITIN);
    for (let k = 0; k < 40; k++) {
      const q = hash2(k, i + 40), a = hash2(k, i + 41) * 6.28, px = x + s * 0.022, py = y + lerp(0.016, -0.05, smooth(0.3, 1, q)), pz = z - 0.02 - q * 0.125;
      b.seta([px + Math.cos(a) * 0.011, py + Math.sin(a) * 0.011, pz], [px + Math.cos(a) * 0.024, py + Math.sin(a) * 0.024, pz - 0.010], 0.0009, color(0xb09c7c), bone);
    }
  });

  const furCol = skin ? skin.fur : (q, t) => {
    const mid = bump(q, 0.30 - t * 0.1), side = smooth(0.55, 0.9, Math.abs(q));
    return color(0x4a3a28).lerp(color(0xb8a27c), clamp01(mid * 0.6 + side * 0.7));
  };
  addFur(b, abd, 2600, { length: 0.022, width: 0.0011, lean: 1.1, colFn: furCol, seed: 11, belowToo: true });
  addFur(b, pro, 1100, { length: 0.013, width: 0.0009, lean: 0.9, seed: 31, colFn: skin ? (q, t) => skin.fur(q, t * 0.2) : (q) => color(0x3a2c1e).lerp(color(0xb8a27c), clamp01(bump(q, 0.22) + smooth(0.75, 0.95, Math.abs(q)))) });

  const tex = paintAtlas(size, {
    rear: (x, t) => {
      const n = fbm(x * 9, t * 12), ax = Math.abs(x), f = noise(x * 60, t * 26);
      const heart = bump(ax, 0.16 * (1 - smooth(0.32, 0.52, t)) + 0.02) * (1 - smooth(0.45, 0.55, t));      // kalp lekesi
      const chev = smooth(0.35, 0.6, Math.sin((t * 7.2 - ax * 1.5) * Math.PI * 2) * 0.5 + 0.5) * smooth(0.42, 0.5, t) * (1 - smooth(0.4, 0.62, ax)); // ok başı deseni
      let c = mixRgb([64, 50, 35], [124, 104, 76], clamp01(n * 1.3 - 0.2));
      c = mixRgb(c, [176, 152, 112], heart * 0.8); c = mixRgb(c, [158, 136, 100], chev * 0.65);
      c = mixRgb(c, [46, 35, 25], bump(ax - 0.5, 0.16) * 0.55);
      return { col: c.map((v) => v * (0.75 + f * 0.45)), height: n * 3 + f * 2.2, rough: 0.82, ao: 0.75 + f * 0.25 };
    },
    front: (x, t) => {
      const ax = Math.abs(x), n = fbm(x * 8, t * 14), f = noise(x * 40, t * 40);
      const mid = bump(ax, lerp(0.20, 0.13, t)) * lerp(0.45, 1, smooth(0.05, 0.25, t)), rim = smooth(0.70, 0.86, ax) * smooth(0.12, 0.3, t);
      const ray = Math.pow(Math.abs(Math.sin(Math.atan2(x, (t - 0.62) * 2) * 5)), 6) * 0.25;
      let c = mixRgb([58, 40, 27], [92, 68, 46], n);
      c = mixRgb(c, [172, 142, 100], clamp01(mid + rim * 0.75)); c = mixRgb(c, [30, 20, 14], ray * (1 - mid));
      return { col: c.map((v) => v * (0.8 + f * 0.35)), height: n * 4 + f * 1.6, rough: 0.62, ao: 1 };
    },
    leg: (s, v) => {
      const n = fbm(s * 5, v * 40), f = noise(s * 16, v * 120);
      const band = smooth(0.3, 0.7, Math.sin(v * Math.PI * 2 * 8.5) * 0.5 + 0.5) * (1 - smooth(0.70, 0.8, v));
      const c = mixRgb([146, 118, 82], [66, 48, 33], clamp01(band * 0.75 + (n - 0.5) * 0.8));
      return { col: c.map((q) => q * (0.78 + f * 0.4)), height: n * 3 + f * 1.6, rough: 0.7, ao: 1 };
    },
  }, skin);
  return { b, legs, feelers, tex, coat: 0.12, hit: { size: [0.22, 0.14, 0.40], at: [0, Y, 0.06] }, footprint: [0.42, 0.75] };
}

// ============================================================================
// ORMAN KARINCASI (Formica)
// ============================================================================

function buildAnt(size, skin = null) {
  const b = new MeshBuilder(), Y = 0.128;
  const gas = {
    z0: 0.135, len: 0.315, y: (t) => Y + 0.028 - 0.030 * t, rows: 44, cols: 32,
    half: (t) => 0.112 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.46) * lerp(1.08, 0.86, t),
    top: (t) => 0.105 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.46) * lerp(1.06, 0.88, t), belly: (t) => 0.085 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.46),
  };
  if (skin) widen(gas, skin.widthRatio(0.145));
  const RINGS = [0.27, 0.50, 0.70, 0.86];                                    // karın halkaları
  const ringStep = (t) => RINGS.reduce((s, r) => s - 0.006 * bump(Math.max(0, t - r), 0.035) * (t >= r ? 1 : 0), 0);
  b.loft({ ...gas, uvOf: A(0.122 * (skin ? skin.widthRatio(0.145) : 1)), col: WHITE, disp: (x, t) => ringStep(t) });

  // Göğüs: pronotum + mezonotum kamburu, metanotal oluk, propodeum
  const tho = {
    z0: -0.168, len: 0.245, rows: 40, cols: 26,
    y: (t) => Y + 0.016 * bump(t - 0.28, 0.2) - 0.010 * bump(t - 0.60, 0.05),
    half: (t) => (0.056 * bump(t - 0.26, 0.26) + 0.042 * bump(t - 0.80, 0.22)) * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.35),
    top: (t) => (0.056 * bump(t - 0.28, 0.26) + 0.050 * bump(t - 0.80, 0.18)) * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.35),
    belly: (t) => 0.044 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.35),
  };
  b.loft({ ...tho, uvOf: B(0.064, 0.5, 1), col: WHITE });
  // Petiyol pulu (tek düğüm)
  b.tube([{ c: [0, Y - 0.006, 0.065], r: [0.016, 0.016], col: color(0xffffff) }, { c: [0, Y - 0.008, 0.10], r: [0.015, 0.017], col: color(0xf0f0f0) }, { c: [0, Y - 0.004, 0.150], r: [0.018, 0.018], col: color(0x9a9090) }], [0, 0, 1], BODY_BONE, 10, CHITIN);
  b.ellipsoid([0, Y + 0.022, 0.106], [0.030, 0.042, 0.011], color(0xf0f0f0), BODY_BONE, 12, 7, CHITIN);
  // Boyun + baş (arkası geniş, önü dar)
  b.tube([{ c: [0, Y, -0.195], r: [0.017, 0.017], col: color(0x8a4a30) }, { c: [0, Y, -0.150], r: [0.024, 0.024], col: color(0x8a4a30) }], [0, 0, 1], BODY_BONE, 8, NEUTRAL);
  const head = {
    z0: -0.372, len: 0.192, y: Y - 0.002, rows: 32, cols: 30,
    half: (t) => lerp(0.050, 0.086, smooth(0.0, 0.70, t)) * Math.pow(Math.min(1, t / 0.07), 0.5) * Math.pow(clamp01((1 - t) / 0.22), 0.5) * (1 - 0.06 * bump(t - 1, 0.1)),
    top: (t) => 0.058 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.42), belly: (t) => 0.048 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.42),
  };
  b.loft({ ...head, uvOf: B(0.092, 0, 0.5), col: WHITE });
  mirror((s) => {
    b.ellipsoid([s * 0.069, Y + 0.024, -0.262], [0.0125, 0.0165, 0.022], WHITE, BODY_BONE, 12, 9, EYE);
    // Üçgen, dişli mandibula
    b.tube([
      { c: [s * 0.036, Y - 0.016, -0.352], r: [0.011, 0.015], col: color(0xd8d0c8) }, { c: [s * 0.038, Y - 0.020, -0.385], r: [0.009, 0.017], col: color(0xc0b4ac) },
      { c: [s * 0.022, Y - 0.023, -0.412], r: [0.006, 0.016], col: color(0x807068) }, { c: [s * 0.004, Y - 0.024, -0.424], r: [0.001, 0.003], col: color(0x2a120a) },
    ], [0, 0, -1], BODY_BONE, 9, CHITIN);
    for (let k = 0; k < 4; k++) b.seta([s * (0.010 + k * 0.004), Y - 0.023, -0.416 + k * 0.010], [s * (0.001 + k * 0.003), Y - 0.024, -0.418 + k * 0.011], 0.003, color(0x2a120a), BODY_BONE);
  });
  mirror((s) => { b.ellipsoid([s * 0.016, Y + 0.054, -0.212], [0.005, 0.004, 0.005], WHITE, BODY_BONE, 8, 6, EYE); });

  const legs = layoutLegs([
    { x: 0.036, z: -0.118, yaw: 0.70, bend: 0.12, femur: 0.165, tibia: 0.150, tarsus: 0.135 },
    { x: 0.038, z: -0.045, yaw: -0.04, bend: -0.10, femur: 0.180, tibia: 0.165, tarsus: 0.150 },
    { x: 0.034, z: 0.020, yaw: -0.72, bend: -0.12, femur: 0.215, tibia: 0.205, tarsus: 0.180 },
  ], Y - 0.024, { femurZ: 0.62, tarsusZ: -0.30, yawAmp: 0.34, liftAmp: 0.26 });
  legs.forEach((l, i) => addLeg(b, l, i, { R: [0.019, 0.0145, 0.0095, 0.0045], swell: 0.22, hairs: 16, hairLen: 0.010, hairCol: 0xc09878, spines: 2 }));

  // Dirsekli anten: uzun skapus + 11 halkalı kamçı
  const feelers = [-1, 1].map((side) => ({ side, at: [side * 0.030, Y + 0.020, -0.345] }));
  feelers.forEach((f, i) => {
    const bone = 1 + legs.length * 4 + i, s = f.side, [x, y, z] = f.at, c = color(0xe0d8d0), d = color(0xa09088);
    b.tube([[0, 0, 0, 0.0085], [0.045, 0.030, -0.020, 0.0072], [0.100, 0.055, -0.045, 0.0084]].map(([dx, dy, dz, r]) => ({ c: [x + s * dx, y + dy, z + dz], r: [r, r], col: c })), [s, 0.5, -0.4], bone, 8, CHITIN);
    const rings = [];
    for (let k = 0; k <= 22; k++) {
      const q = k / 22, r = (k % 2 ? 0.0082 : 0.0066) * lerp(0.92, 1.12, q) * (k === 22 ? 0.1 : 1);
      rings.push({ c: [x + s * (0.100 + 0.020 * Math.sin(q * 2)), y + 0.055 - q * 0.075, z - 0.045 - q * 0.150], r: [r, r], col: d });
    }
    b.tube(rings, [0, -0.45, -1], bone, 8, CHITIN);
  });

  const pale = () => color(0xd8b890);
  addFur(b, gas, 420, { length: 0.016, width: 0.0007, lean: 0.7, colFn: pale, seed: 5 });
  addFur(b, tho, 90, { length: 0.014, width: 0.0007, lean: 0.2, colFn: pale, seed: 7 });
  addFur(b, head, 110, { length: 0.012, width: 0.0007, lean: -0.3, colFn: pale, seed: 9 });

  const tex = paintAtlas(size, {
    rear: (x, t) => {
      const n = fbm(x * 8, t * 10), f = noise(x * 46, t * 90);
      const edge = RINGS.reduce((m, r) => Math.max(m, bump(t - r, 0.012)), 0);
      const c = mixRgb([26, 19, 16], [54, 38, 29], n);
      return { col: mixRgb(c, [112, 78, 52], edge * 0.55).map((v) => v * (0.85 + f * 0.3)), height: n * 2 + f * 1.4 - edge * 3, rough: 0.34 + f * 0.14, ao: 1 - edge * 0.3 };
    },
    front: (x, v) => {
      const n = fbm(x * 7, v * 26), f = noise(x * 40, v * 110), isHead = v < 0.5, t = isHead ? v * 2 : v * 2 - 1;
      let c = isHead
        ? mixRgb([118, 50, 28], [48, 24, 17], smooth(0.35, 0.85, t + (n - 0.5) * 0.5) * (1 - 0.35 * smooth(0.6, 1, Math.abs(x))))
        : mixRgb([132, 58, 32], [84, 36, 22], n);
      if (!isHead) c = mixRgb(c, [48, 22, 15], bump(x, 0.35) * bump(t - 0.28, 0.16) * 0.6);
      return { col: c.map((q) => q * (0.85 + f * 0.3)), height: n * 3.5 + f * 1.6, rough: 0.46 + f * 0.12, ao: 1 };
    },
    leg: (s, v) => {
      const n = fbm(s * 5, v * 30), f = noise(s * 14, v * 120);
      return { col: mixRgb([116, 56, 34], [66, 32, 22], clamp01(n + v * 0.25)).map((q) => q * (0.85 + f * 0.3)), height: n * 2.4 + f, rough: 0.44, ao: 1 };
    },
    eye: [12, 9, 8],
  }, skin);
  return { b, legs, feelers, tex, coat: 0.30, hit: { size: [0.15, 0.13, 0.42], at: [0, Y, 0.02] }, footprint: [0.24, 0.78] };
}

// ============================================================================
// YEDİ NOKTALI UĞUR BÖCEĞİ (Coccinella septempunctata)
// ============================================================================

function buildLadybug(size, skin = null) {
  const b = new MeshBuilder(), Y = 0.060;
  const dome = {
    z0: -0.225, len: 0.625, y: Y, rows: 48, cols: 56, power: 2.5, soft: 0.56,
    half: (t) => 0.305 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.40) * lerp(0.97, 1.0, t),
    top: (t) => 0.262 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.52), belly: (t) => 0.034 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.4),
  };
  if (skin) widen(dome, skin.widthRatio(0.39));
  const black = color(0x1a1716);
  b.loft({ ...dome, uvOf: A(0.315 * (skin ? skin.widthRatio(0.39) : 1)), col: WHITE, under: black, disp: (x) => -0.007 * bump(x, 0.0075) });
  // Pronotum ve baş
  const pron = {
    z0: -0.318, len: 0.185, y: Y + 0.014, rows: 26, cols: 36, power: 2.6, soft: 0.6,
    half: (t) => lerp(0.130, 0.205, smooth(0, 0.7, t)) * Math.pow(Math.min(1, t / 0.10), 0.5) * Math.pow(clamp01((1 - t) / 0.12), 0.4),
    top: (t) => lerp(0.050, 0.122, smooth(0, 0.9, t)) * Math.pow(Math.min(1, t / 0.10), 0.5) * Math.pow(clamp01((1 - t) / 0.1), 0.4), belly: (t) => 0.03 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.4),
  };
  b.loft({ ...pron, uvOf: B(0.212, 0.5, 1), col: WHITE, under: black });
  const head = {
    z0: -0.378, len: 0.110, y: Y + 0.008, rows: 20, cols: 24, half: egg(0.088, 0.7), top: egg(0.052, 0.8), belly: egg(0.036, 0.8),
  };
  b.loft({ ...head, uvOf: B(0.092, 0, 0.5), col: WHITE, under: black });
  mirror((s) => {
    b.ellipsoid([s * 0.074, Y + 0.022, -0.322], [0.0125, 0.015, 0.018], WHITE, BODY_BONE, 10, 8, EYE);
    b.tube([{ c: [s * 0.020, Y - 0.008, -0.365], r: [0.007, 0.009], col: black }, { c: [s * 0.022, Y - 0.014, -0.392], r: [0.006, 0.010], col: color(0x3a2a20) }, { c: [s * 0.012, Y - 0.016, -0.402], r: [0.001, 0.001], col: black }], [0, 0, -1], BODY_BONE, 7, NEUTRAL);
  });

  const legs = layoutLegs([
    { x: 0.150, z: -0.165, yaw: 0.62, bend: 0.40, femur: 0.130, tibia: 0.105, tarsus: 0.070, coxa: 0.04 },
    { x: 0.200, z: 0.010, yaw: 0.02, bend: -0.25, femur: 0.130, tibia: 0.110, tarsus: 0.070, coxa: 0.04 },
    { x: 0.180, z: 0.170, yaw: -0.58, bend: -0.40, femur: 0.140, tibia: 0.120, tarsus: 0.075, coxa: 0.04 },
  ], Y - 0.012, { femurZ: 0.20, tarsusZ: -0.10, yawAmp: 0.24, liftAmp: 0.18 });
  legs.forEach((l, i) => addLeg(b, l, i, { R: [0.022, 0.0185, 0.0125, 0.0070], swell: 0.16, hairs: 24, hairLen: 0.008, hairCol: 0x8a7c6a }));

  // Topuzlu kısa anten
  const feelers = [-1, 1].map((side) => ({ side, at: [side * 0.050, Y + 0.012, -0.352] }));
  feelers.forEach((f, i) => {
    const bone = 1 + legs.length * 4 + i, s = f.side, [x, y, z] = f.at, rings = [];
    for (let k = 0; k <= 16; k++) {
      const q = k / 16, club = smooth(0.62, 0.78, q) * (1 - smooth(0.93, 1, q) * 0.9);
      const r = (k % 2 ? 0.0056 : 0.0046) * (1 + club * 1.0) * (k === 16 ? 0.2 : 1);
      rings.push({ c: [x + s * (0.062 * q), y + 0.012 * Math.sin(q * 3), z - 0.074 * q], r: [r * 0.8, r], col: color(0x6a4428).lerp(black, club) });
    }
    b.tube(rings, [s * 0.6, 0, -0.8], bone, 7, NEUTRAL);
  });
  addFur(b, head, 60, { length: 0.008, width: 0.0006, lean: -0.4, col: 0xcabda8, seed: 3 });

  // Benekler: kalkancıkta ortak bir, her kanatta üç (x, t, yarıçaplar)
  const SPOTS = [[0.44, 0.30, 0.175, 0.062], [0.66, 0.56, 0.155, 0.058], [0.33, 0.70, 0.165, 0.058]];
  const tex = paintAtlas(size, {
    rear: (x, t) => {
      const n = fbm(x * 5, t * 8), f = noise(x * 90, t * 90), ax = Math.abs(x), wob = (fbm(x * 9 + 5, t * 14) - 0.5) * 0.35;
      const p = pits(x * 34, t * 34);
      let c = mixRgb([172, 30, 14], [206, 58, 22], clamp01(n * 1.4 - 0.2 + (1 - ax) * 0.15));
      c = mixRgb(c, [120, 18, 10], smooth(0.78, 1.0, ax) * 0.6);
      let spot = 1 - smooth(0.88, 1.06, Math.hypot(x / 0.20, (t - 0.045) / 0.085) + wob * 0.4);
      const cream = bump(ax - 0.20, 0.10) * bump(t - 0.045, 0.028);         // kalkancık yanındaki krem lekeler
      for (const [sx, st, rx, rt] of SPOTS) spot = Math.max(spot, 1 - smooth(0.90, 1.05, Math.hypot((ax - sx) / rx, (t - st) / rt) + wob * 0.4));
      c = mixRgb(c, [226, 204, 168], cream * 0.85); c = mixRgb(c, [17, 14, 14], spot);
      const seam = bump(x, 0.011);
      c = mixRgb(c, [34, 10, 8], seam * 0.9);
      return { col: c.map((v) => v * (0.94 + f * 0.1 - p * 0.10)), height: n * 1.2 - p * 0.8 - seam * 5, rough: 0.20 + p * 0.12 + n * 0.08, ao: 1 - seam * 0.5 };
    },
    front: (x, v) => {
      const isHead = v < 0.5, t = isHead ? v * 2 : v * 2 - 1, ax = Math.abs(x), n = noise(x * 30, v * 80), p = pits(x * 16, v * 40);
      const pale = isHead ? bump(ax - 0.50, 0.14) * bump(t - 0.50, 0.13) : smooth(0.56, 0.64, ax + (t < 0.5 ? 0.12 : -0.35) * (t - 0.1)) * (1 - smooth(0.50, 0.68, t));
      return { col: mixRgb([20, 17, 17], [232, 220, 194], clamp01(pale)).map((q) => q * (0.9 + n * 0.15)), height: n - p * 1.4, rough: 0.26 + p * 0.15, ao: 1 };
    },
    leg: (s, v) => { const n = noise(s * 12, v * 80); return { col: [26 + n * 16, 21 + n * 12, 19 + n * 9], height: n * 2, rough: 0.42, ao: 1 }; },
  }, skin);
  return { b, legs, feelers, tex, coat: 0.9, coatRough: 0.10, hit: { size: [0.32, 0.26, 0.38], at: [0, Y + 0.06, 0.02] }, footprint: [0.60, 0.78] };
}

// ============================================================================
// KIRMIZI KADİFE AKAR (Trombidiidae)
// ============================================================================

function buildMite(size, skin = null) {
  const b = new MeshBuilder(), Y = 0.105;
  const body = {
    z0: -0.265, len: 0.625, y: Y, rows: 48, cols: 48, soft: 0.62,
    half: (t) => (0.205 * bump(t - 0.32, 0.30) + 0.225 * bump(t - 0.76, 0.24)) * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.36),
    top: (t) => (0.150 * bump(t - 0.34, 0.30) + 0.150 * bump(t - 0.76, 0.26)) * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.42), belly: (t) => 0.082 * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.4),
  };
  if (skin?.shape) { const h = skin.outline; body.half = (t) => h(t) * body.len * Math.sqrt(Math.min(1, t / 0.03)) * Math.sqrt(Math.min(1, (1 - t) / 0.03)); }
  const fold = (x, t) => {
    const lump = (fbm(x * 16 + 4, t * 9) - 0.5) * 0.030;
    return lump - 0.016 * bump(t - 0.52 - 0.6 * x * x, 0.030) - 0.010 * bump(t - 0.70 - 0.8 * x * x, 0.022) - 0.010 * bump(Math.abs(x) - 0.075 - t * 0.05, 0.016) * smooth(0.3, 0.45, t);
  };
  const wide = Math.max(...Array.from({ length: 33 }, (_, i) => body.half(i / 32))) * 1.02;
  b.loft({ ...body, uvOf: A(wide), col: WHITE, under: color(0xb89890), disp: fold });
  const red = color(0xe8e0e0), deep = color(0xa89898);
  // Gnathosoma + saplı gözler + palpler
  b.tube([{ c: [0, Y - 0.018, -0.235], r: [0.034, 0.042], col: deep }, { c: [0, Y - 0.026, -0.290], r: [0.024, 0.028], col: deep }, { c: [0, Y - 0.034, -0.330], r: [0.010, 0.010], col: deep }, { c: [0, Y - 0.036, -0.338], r: [0.001, 0.001], col: deep }], [0, -0.15, -1], BODY_BONE, 10, CHITIN);
  mirror((s) => {
    b.ellipsoid([s * 0.066, Y + 0.036, -0.236], [0.0105, 0.0105, 0.0105], WHITE, BODY_BONE, 10, 7, EYE);
    b.tube([[0.030, -0.018, -0.250, 0.013], [0.046, -0.020, -0.292, 0.013], [0.036, -0.040, -0.322, 0.010], [0.026, -0.058, -0.330, 0.002]].map(([x, y, z, r]) => ({ c: [s * x, Y + y, z], r: [r, r], col: red })), [0, -0.2, -1], BODY_BONE, 8, CHITIN);
  });
  const legs = layoutLegs([
    { x: 0.110, z: -0.205, yaw: 0.92, bend: 0.20, femur: 0.140, tibia: 0.150, tarsus: 0.095 },
    { x: 0.145, z: -0.135, yaw: 0.42, bend: 0.10, femur: 0.120, tibia: 0.125, tarsus: 0.080 },
    { x: 0.155, z: 0.020, yaw: -0.32, bend: -0.16, femur: 0.120, tibia: 0.130, tarsus: 0.080 },
    { x: 0.140, z: 0.095, yaw: -0.74, bend: -0.22, femur: 0.140, tibia: 0.150, tarsus: 0.090 },
  ], Y - 0.036, { femurZ: 0.36, tarsusZ: -0.16, yawAmp: 0.26, liftAmp: 0.20, sensor: true });
  legs.forEach((l, i) => addLeg(b, l, i, { R: [0.026, 0.0215, 0.0195, 0.0130], swell: 0.10, claws: false, hairs: 130, hairLen: 0.012, hairCol: 0xc03a24 }));
  // Kadife: çok sayıda kısa, sık kıl
  addFur(b, { ...body, top: (t) => body.top(t) * 0.985 }, 5200, { length: 0.0165, width: 0.0014, lean: 0.35, seed: 21, belowToo: true, colFn: skin ? (q, t, i) => skin.fur(q, t).multiplyScalar(0.8 + hash2(i, 99) * 0.7) : (q, t, i) => color(0x7a100a).lerp(color(0xd84a2c), hash2(i, 99) * 0.75) });

  const tex = paintAtlas(size, {
    rear: (x, t) => {
      const n = fbm(x * 8, t * 11), f = noise(x * 80, t * 80), g = clamp01(-fold(x * wide, t) * 45);
      return { col: mixRgb([158, 26, 17], [108, 14, 11], clamp01(n * 0.8 + g)).map((v) => v * (0.7 + f * 0.5)), height: n * 4 + f * 3, rough: 0.95, ao: 1 - g * 0.5 };
    },
    front: () => ({ col: [150, 26, 16], height: 0, rough: 0.9, ao: 1 }),
    leg: (s, v) => { const n = fbm(s * 6, v * 40), f = noise(s * 16, v * 150); return { col: mixRgb([166, 32, 20], [116, 18, 13], n).map((q) => q * (0.72 + f * 0.5)), height: n * 3 + f * 2.5, rough: 0.92, ao: 1 }; },
    eye: [30, 4, 4],
  }, skin);
  return { b, legs, feelers: [], tex, coat: 0, hit: { size: [0.27, 0.2, 0.36], at: [0, Y, 0.04] }, footprint: [0.46, 0.66] };
}

// ============================================================================
// KURU YAPRAK: dişli kenarlı, kıvrılmış, damarlı
// ============================================================================

let leafAssets = null;
export function createLeafModel() {
  if (!leafAssets) {
    const b = new MeshBuilder(), ROWS = 72, COLS = 25, LEN = 0.86;
    const half = (t) => 0.27 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.82)), 0.85) * (1 + 0.07 * Math.abs(((t * 17) % 1) - 0.5) - 0.02);
    const tint = color(0xffffff);
    for (let r = 0; r < ROWS; r++) {
      const t = r / (ROWS - 1);
      for (let c = 0; c < COLS; c++) {
        const q = (c / (COLS - 1)) * 2 - 1, x = q * Math.max(half(t), 0.002) * (1 - 0.10 * q * q);
        const vein = Math.abs(((t * 9 - Math.abs(q) * 1.5) % 1 + 1) % 1 - 0.5);
        const y = 0.020 + 0.13 * q * q * (0.6 + 0.6 * fbm(t * 4, q + 5)) + 0.05 * Math.sin(t * 4.2) + (fbm(q * 3 + 9, t * 7) - 0.5) * 0.07 + vein * 0.014;
        b.vertex(x + Math.sin(t * 3) * 0.02, y, (t - 0.5) * LEN, 0.5 + q * 0.47, 0.01 + t * 0.98, tint, 0);
      }
    }
    b.grid(0, ROWS, COLS, false, true);
    b.tube([[0.40, 0.030, 0.007], [0.47, 0.022, 0.006], [0.54, 0.040, 0.0075]].map(([z, y, r]) => ({ c: [(z - 0.4) * 0.12, y - 0.01, z], r: [r, r], col: color(0x9a7850) })), [0, 0, 1], 0, 6, () => [0.995, 0.004]);
    const geometry = b.build();
    geometry.deleteAttribute('skinIndex');
    geometry.deleteAttribute('skinWeight');
    const tex = bakeMaps(512, [], (u, v) => {
      const q = (u - 0.5) / 0.47, ax = Math.abs(q), t = v, wob = (fbm(u * 9, v * 9) - 0.5) * 0.08;
      const mid = bump(q + wob * 0.2, 0.022 * (1.3 - t));
      const lat = Math.abs(((t * 9 - ax * 1.5 + wob) % 1 + 1) % 1 - 0.5) * 2;     // 1 = yan damar
      const side = smooth(0.90, 0.99, lat) * (1 - ax * 0.4), net = smooth(0.62, 0.72, noise(u * 70, v * 70));
      const n = fbm(u * 7 + 2, v * 7), rot = smooth(0.60, 0.72, fbm(u * 11 + 20, v * 11 + 4));
      let c = mixRgb([122, 78, 40], [168, 122, 68], clamp01(n * 1.6 - 0.35));
      c = mixRgb(c, [92, 52, 28], smooth(0.7, 1, ax) * 0.55); c = mixRgb(c, [54, 34, 22], rot * 0.75);
      c = mixRgb(c, [186, 146, 92], clamp01(mid + side * 0.55));
      return { col: c.map((k) => k * (0.88 + net * 0.10 + noise(u * 160, v * 160) * 0.12)), height: n * 4 + mid * 6 + side * 3.5 - net * 0.9, rough: 0.86, ao: 1 - rot * 0.2 };
    });
    leafAssets = { geometry, material: makeMaterial(tex, { side: THREE.DoubleSide, clearcoat: 0 }) };
  }
  const material = leafAssets.material.clone();
  const mesh = new THREE.Mesh(leafAssets.geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return { mesh, material };
}

// ============================================================================

const BUILDERS = {
  garden_spider: { build: buildSpider, gait: 'spider' },
  field_ant: { build: buildAnt, gait: 'ant' },
  ladybug_insect: { build: buildLadybug, gait: 'ladybug' },
  velvet_mite: { build: buildMite, gait: 'mite' },
};
const TEMPLATE_OF = { spider: 'garden_spider', ant: 'field_ant', beetle: 'ladybug_insect', mite: 'velvet_mite' };
const skins = new Map();      // özel kimlik → { id: şablon, skin }
const cache = new Map();

function getAssets(id, size) {
  const key = `${id}@${size}`;
  if (cache.has(key)) return cache.get(key);
  const custom = skins.get(id);
  const r = BUILDERS[custom ? custom.id : id].build(size, custom?.skin);
  const assets = {
    geometry: r.b.build(), legs: r.legs, feelers: r.feelers, hit: r.hit, footprint: r.footprint,
    material: makeMaterial(r.tex, { clearcoat: r.coat, clearcoatRoughness: r.coatRough ?? 0.35 }),
  };
  cache.set(key, assets);
  return assets;
}

export const hasInsectModel = (id) => id in BUILDERS || skins.has(id);

/** Kullanıcının işaretlediği fotoğrafı örümcek/karınca/böcek/akar iskeletine giydirir. */
export async function registerPhotoInsect(id, model) {
  const [top, detail] = await Promise.all([loadImage(model.top), loadImage(model.detail)]);
  releasePhotoInsect(id);
  skins.set(id, { id: TEMPLATE_OF[model.kind], skin: createSkin(model.kind, model, top, detail) });
}

export function releasePhotoInsect(id) {
  for (const [key, a] of [...cache]) {
    if (!key.startsWith(`${id}@`)) continue;
    disposeAssets(a);
    cache.delete(key);
  }
  skins.delete(id);
}

export async function preloadInsectModels() {
  for (const id of Object.keys(BUILDERS)) {
    getAssets(id, 512);
    await new Promise((r) => setTimeout(r));
  }
}

export function createInsectModel(id, texSize = 512) {
  const assets = getAssets(id, texSize);
  return { ...instantiate(assets), footprint: assets.footprint, gait: BUILDERS[skins.get(id)?.id ?? id].gait };
}
