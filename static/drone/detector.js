// ============================================================================
// Görüntüden aday bulucu (detector.js), saf hesap. Kenelerin gerçek yerini
// BİLMEZ: yalnız kamera karesine bakar. Çim yeşildir (r < g); kene, böcek,
// kuru yaprak ve toprak değildir. Yerel zeminden kırmızıya/griye kayan küçük,
// tıkız lekeler aday olur; hangisinin kene olduğuna yapay zekâ karar verir.
// ============================================================================

/** Kareyi k×k kutularla küçültüp iki öznitelik düzlemi çıkarır. */
function planes(rgba, W, H, k) {
  const w = Math.floor(W / k), h = Math.floor(H / k), n = w * h;
  const A = new Float32Array(n), L = new Float32Array(n), q = 1 / (k * k);
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0; x < w; x++, o++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < k; j++) {
        let i = ((y * k + j) * W + x * k) * 4;
        for (let e = 0; e < k; e++, i += 4) { r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; }
      }
      r *= q; g *= q; b *= q;
      const l = (r + g + b) / 3;
      L[o] = l; A[o] = (r - g) / (l + 22);
    }
  }
  return { A, L, w, h };
}

/** Kutu ortalaması (toplamsal tabloyla, yarıçaptan bağımsız sürede). */
function boxMean(src, w, h, R) {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += src[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
      out[y * w + x] = (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

// Sıralama ağırlıkları: benzetim karelerinde lojistik uydurma (kızıllık, koyuluk,
// ln alan, ln uzama, ln boy, doluluk ve ikinci dereceden terimler). Yalnız
// sıralar; hiçbir adaya "kene" demez.
const RANK_W = [122.81, 0.68, -1.05, -1.88, -2.22, -12.7, -0.13, -6.54, 10.31], RANK_B = -32.14;
const rank = (f) => {
  const v = [...f, f[2] * f[2], f[1] * f[1], f[0] * f[1]];
  return v.reduce((s, x, i) => s + x * RANK_W[i], RANK_B);
};

/**
 * @param rgba     W×H×4 bayt
 * @param pxPerMm  zeminde 1 mm'nin piksel karşılığı (irtifa ve mercekten bilinir)
 * @param scale    sunum modunda kene büyütmesi (test modunda 1)
 * @returns adaylar: { x, y (tam kare pikseli), sizeMm, aspect, score }, puana göre sıralı
 */
export function findCandidates(rgba, W, H, { pxPerMm, scale = 1, max = 24, thr = 0.30 } = {}) {
  const unit = pxPerMm * scale;                              // "1 mm'lik kene" kaç piksel
  const k = Math.max(1, Math.round(unit / 3.4));             // çalışma çözünürlüğü ≈ 3,4 px/mm
  const { A, L, w, h } = planes(rgba, W, H, k), u = unit / k;
  const mA = boxMean(A, w, h, Math.round(u * 7)), mL = boxMean(L, w, h, Math.round(u * 7));
  const on = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) {
    const a = A[i] - mA[i];
    if (a > thr && A[i] > -0.06 && L[i] < mL[i] * 1.9) on[i] = 1;
  }
  const out = [], stack = new Int32Array(w * h);
  for (let s = 0; s < on.length; s++) {
    if (on[s] !== 1) continue;
    let top = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sc = 0, dark = 0;
    stack[top++] = s; on[s] = 2;
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      sc += Math.min(0.5, A[i] - mA[i]); dark += Math.max(-1, 1 - L[i] / (mL[i] + 1));
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h) { const j = Y * w + X; if (on[j] === 1) { on[j] = 2; stack[top++] = j; } }
      }
    }
    if (n < Math.max(3, 0.40 * u * u)) continue;
    const cx = sx / n, cy = sy / n, a = sxx / n - cx * cx + 1 / 12, b = syy / n - cy * cy + 1 / 12, c = sxy / n - cx * cy;
    const t = Math.sqrt((a - b) * (a - b) / 4 + c * c), l1 = (a + b) / 2 + t, l2 = Math.max(1 / 12, (a + b) / 2 - t);
    const major = 4 * Math.sqrt(l1), minor = 4 * Math.sqrt(l2), aspect = major / minor, sizeMm = major / u;
    if (sizeMm < 0.9 || sizeMm > 13 || aspect > 4.2 || n < 0.33 * Math.PI / 4 * major * minor) continue;
    const f = [sc / n, dark / n, Math.log(n / (u * u)), Math.log(aspect), Math.log(sizeMm), n / (Math.PI / 4 * major * minor)];
    out.push({ x: (cx + 0.5) * k, y: (cy + 0.5) * k, sizeMm, aspect, f, score: rank(f) });
  }
  out.sort((p, q) => q.score - p.score);
  // Aynı canlının parçaları tek aday olsun
  const kept = [];
  for (const c of out) if (!kept.some((o) => Math.hypot(o.x - c.x, o.y - c.y) < 3.2 * unit)) { kept.push(c); if (kept.length >= max) break; }
  return kept;
}

const median = (a) => { const b = Float32Array.from(a).sort(); return b[b.length >> 1]; };

/** 4-komşulukla bağlı parçalar: { n, x, y, px } */
function components(on, w, h, minN) {
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), parts = [];
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || seen[s]) continue;
    let top = 0, sx = 0, sy = 0; const px = []; stack[top++] = s; seen[s] = 1;
    const visit = (i) => { if (on[i] && !seen[i]) { seen[i] = 1; stack[top++] = i; } };
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w; sx += x; sy += y; px.push(i);
      if (x) visit(i - 1); if (x < w - 1) visit(i + 1); if (y) visit(i - w); if (y < h - 1) visit(i + w);
    }
    if (px.length >= minN) parts.push({ n: px.length, x: sx / px.length, y: sy / px.length, px });
  }
  return parts;
}

// Aç kene bacaklarıyla bile bundan büyük olamaz; daha büyüğü toprak ya da kuru yapraktır
const MAX_PART_MM2 = 22, MAX_SIZE_MM = 9.3;

/**
 * Yakın kameradaki canlıyı çerçeveler. Kare küçük olduğundan zemin ölçüsü karenin
 * ortancasıdır; koyu, yeşil olmayan gövde de (Hyalomma) kızıl bacaklar gibi sayılır.
 * Yaprağın böldüğü parçalar birleştirilir. Canlı olamayacak kadar büyük parça
 * (çıplak toprak) yeni zemin sayılıp içi ayrıca aranır.
 * @returns { x, y, sizeMm (gövde boyu kestirimi), dark (gövde parlaklığı, 0-255) } ya da null
 */
export function findCreature(rgba, W, { pxPerMm, scale = 1 }) {
  const unit = pxPerMm * scale, k = Math.max(1, Math.round(unit / 9)), u = unit / k, minN = 0.12 * u * u;
  const { A, L, w, h } = planes(rgba, W, W, k), mA = median(A), mL = median(L), on = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) { const a = A[i] - mA; if ((a > 0.20 && L[i] < mL * 1.55) || (a > 0.05 && L[i] < mL * 0.60)) on[i] = 1; }
  const all = components(on, w, h, minN), parts = all.filter((p) => p.n <= MAX_PART_MM2 * u * u);
  for (const big of all) {
    if (big.n <= MAX_PART_MM2 * u * u) continue;
    const a0 = median(big.px.map((i) => A[i])), l0 = median(big.px.map((i) => L[i])), sub = new Uint8Array(w * h);
    for (const i of big.px) if (A[i] - a0 > 0.24 || L[i] < l0 * 0.42) sub[i] = 1;
    parts.push(...components(sub, w, h, minN * 4).filter((p) => p.n <= MAX_PART_MM2 * u * u));
  }
  if (!parts.length) return null;
  const c0 = w / 2, val = (p) => Math.min(p.n / (u * u), 12) * Math.exp(-((Math.hypot(p.x - c0, p.y - c0) / (0.24 * w)) ** 2));
  parts.sort((a, b) => val(b) - val(a));
  const body = [parts[0]];
  for (const p of parts.slice(1)) if (Math.hypot(p.x - parts[0].x, p.y - parts[0].y) < 1.6 * Math.sqrt(parts[0].n) + 0.8 * u && p.n < 4 * parts[0].n) body.push(p);
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const p of body) for (const i of p.px) { const x = i % w, y = (i - x) / w; n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
  if (n < 0.7 * u * u) return null;
  const cx = sx / n, cy = sy / n, a = sxx / n - cx * cx, b = syy / n - cy * cy, c = sxy / n - cx * cy, t = Math.sqrt((a - b) ** 2 / 4 + c * c);
  const major = 4 * Math.sqrt((a + b) / 2 + t), minor = 4 * Math.sqrt(Math.max(1 / 12, (a + b) / 2 - t)), sizeMm = major / u;
  if (sizeMm > MAX_SIZE_MM) return null;
  // Koyuluk yalnız canlının kendi piksellerinden okunur: üstünden geçen yaprak ve parlama ölçüyü kaydırmasın
  const own = [], r2 = (0.35 * major) ** 2;
  for (const p of body) for (const i of p.px) { const x = i % w; if ((x - cx) ** 2 + ((i - x) / w - cy) ** 2 <= r2) own.push(L[i]); }
  const dark = median(own.length ? own : body[0].px.map((i) => L[i]));
  return { x: (cx + 0.5) * k, y: (cy + 0.5) * k, sizeMm, dark, areaMm2: n / (u * u), fill: n / (Math.PI / 4 * major * minor) };
}
