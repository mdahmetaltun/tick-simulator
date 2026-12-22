#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Yüklenen fotoğraftan 3B model verisi (photo_model.py)

Kullanıcının işaretlediği noktalardan (ağız ucu, arka uç, en geniş yer, bacak)
canlının eksenini kurar, gövde kenarını fotoğrafta arar ve üstten görünüm
dokusunu düzleştirir. Tarayıcı bu veriyi hazır 3B iskelete giydirir
(static/tick_model.js, static/insect_models.js).
"""

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator

from build_tick_textures import TOP_H, TOP_W, delight

# Kenar tutamaçlarının gövde boyundaki yerleri (0 = ön, 1 = arka)
HANDLE_T = [0.05, 0.19, 0.34, 0.50, 0.66, 0.81, 0.95]
# "Yalnızca renkler" için gövde bölgeleri (boya oran): arka gövde, baş, orta gövde
PALETTE_SPANS = {
    "tick": {"rear": (0.35, 0.95)},
    "mite": {"rear": (0.1, 0.9), "head": (0.0, 0.2), "mid": (0.0, 0.2)},
    "spider": {"rear": (0.45, 0.95), "head": (0.05, 0.4), "mid": (0.05, 0.4)},
    "ant": {"rear": (0.62, 0.97), "head": (0.02, 0.22), "mid": (0.28, 0.55)},
    "beetle": {"rear": (0.3, 0.95), "head": (0.0, 0.12), "mid": (0.1, 0.27)},
}
DEFAULT_NECK = 0.17          # kenede ağız parçalarının toplam boya oranı


class PhotoModelError(ValueError):
    """Kullanıcıya olduğu gibi gösterilebilecek hata."""


def _sample(img, x, y):
    return cv2.remap(img, x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def _curve(widths, t):
    """Tutamaç genişliklerinden, uçlarda daralan yumuşak kontur."""
    w = np.asarray(widths, np.float64)
    ts = np.r_[0, HANDLE_T, 1]
    vs = np.r_[w[0] * 0.62, w, w[-1] * 0.42]
    return PchipInterpolator(ts, vs)(t)


def _trace_edge(img, origin, u, n, length, half, t_wide, clicked):
    """Beklenen oval etrafında gövde kenarını arar (dinamik programlama), tutamaç genişliklerini döndürür."""
    rows, cols = 160, 110
    t = np.linspace(0.02, 0.98, rows)
    peak = np.clip(t_wide, 0.3, 0.75)
    s = np.where(t < peak, 0.5 * t / peak, 0.5 + 0.5 * (t - peak) / (1 - peak))
    prior = half * np.power(np.clip(4 * s * (1 - s), 0, 1), 0.45)
    prior = np.maximum(prior, half * 0.16)
    k = np.linspace(0.20, 1.34, cols)

    lab = cv2.cvtColor(cv2.GaussianBlur(img, (0, 0), max(1.0, length / 260)), cv2.COLOR_BGR2LAB).astype(np.float32)
    step = max(1.5, length / 170)
    out = []
    for side in (-1, 1):
        def at(off):
            r = side * (prior[:, None] * k[None, :] + off)
            return _sample(lab, origin[0] + u[0] * length * t[:, None] + n[0] * r, origin[1] + u[1] * length * t[:, None] + n[1] * r)
        g = np.linalg.norm(at(step) - at(-step), axis=2)
        g = np.clip(g / (np.percentile(g, 92) + 1e-3), 0, 1.4)
        # Tıklanan kenar beklenen ovale yakındır; öbür taraf (kıvrık gövde, eğik çekim) çok daha dar olabilir
        far = ((k[None, :] - 1) / 0.3) ** 2
        cost = -g + (0.55 * far if side == clicked else np.minimum(0.55 * far, 0.62))
        acc, back = cost.copy(), np.zeros((rows, cols), np.int32)
        for i in range(1, rows):
            opts = np.stack([np.r_[np.full(d, 1e6), acc[i - 1][:cols - d]] if d >= 0 else np.r_[acc[i - 1][-d:], np.full(-d, 1e6)] for d in (-2, -1, 0, 1, 2)])
            opts += np.array([0.5, 0.12, 0, 0.12, 0.5])[:, None]
            j = opts.argmin(0)
            back[i] = np.arange(cols) - (j - 2)
            acc[i] += opts.min(0)
        c = int(acc[-1].argmin())
        path = np.zeros(rows, np.int32)
        for i in range(rows - 1, -1, -1):
            path[i] = c
            c = int(np.clip(back[i, c], 0, cols - 1))
        w = prior * k[path]
        w = cv2.GaussianBlur(np.pad(w, 24, mode="edge")[None, :].astype(np.float32), (0, 0), 5)[0, 24:-24]
        out += [float(np.interp(h, t, w)) for h in HANDLE_T]
    return out                                        # önce sol (-n), sonra sağ (+n) kenar


def _clusters(px, k=3):
    px = px.astype(np.float32)
    if len(px) < k * 4:
        return []
    cv2.setRNGSeed(3)
    _, lab, cen = cv2.kmeans(px, k, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0), 2, cv2.KMEANS_PP_CENTERS)
    share = np.bincount(lab.ravel(), minlength=k) / len(px)
    return [c for c, s in zip(cen, share) if s > 0.22]


def _drop_background(top, bg):
    """Dokunun yan kenarlarına bağlı arka plan lekelerini komşu gövde dokusuyla doldurur."""
    lab = cv2.cvtColor(top, cv2.COLOR_BGR2LAB).astype(np.float32)
    like = np.zeros(top.shape[:2], np.uint8)
    for c in bg:
        like |= (np.linalg.norm(lab - c, axis=2) < 17).astype(np.uint8)
    _, lbl = cv2.connectedComponents(like)
    edge = np.union1d(lbl[:, 0], lbl[:, -1])
    mask = np.isin(lbl, edge[edge > 0]).astype(np.uint8)
    if not 0.002 < mask.mean() < 0.35:                # gövde arka planla aynı renkse dokunma
        return top
    mask = cv2.dilate(mask, np.ones((13, 13), np.uint8))
    small = cv2.resize(top, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
    fill = cv2.inpaint(small, cv2.resize(mask, small.shape[1::-1], interpolation=cv2.INTER_NEAREST), 5, cv2.INPAINT_TELEA)
    fill = cv2.resize(fill, top.shape[1::-1], interpolation=cv2.INTER_CUBIC)
    a = cv2.GaussianBlur(mask.astype(np.float32), (0, 0), 4)[..., None]
    return np.clip(top * (1 - a) + fill * a, 0, 255).astype(np.uint8)


def _region_color(img, lab, pos, half_l, half_r, spans, bg):
    """Gövde bölgesinin rengi: çevredeki arka plan renklerine benzeyen pikseller sayılmaz."""
    a, b = spans
    t = np.linspace(a + 0.02, b - 0.02, 40)[:, None]
    q = np.linspace(-0.8, 0.8, 33)[None, :]
    off = np.where(q < 0, q * half_l(t), q * half_r(t))
    x, y = pos(t, off)
    px, lx = _sample(img, x, y).reshape(-1, 3), _sample(lab, x, y).reshape(-1, 3)
    fg = np.ones(len(px), bool)
    for c in bg:
        fg &= np.linalg.norm(lx - c, axis=1) > 24
    return np.median(px[fg] if fg.mean() > 0.08 else px, axis=0)


def build(img, points, kind, neck=None, widths=None):
    """
    img: BGR · points: {mouth, tail, edge, leg?} piksel · kind: tick|mite|spider|ant|beetle
    neck: ağız payı (toplam boya oran) · widths: elle düzeltilmiş tutamaçlar (toplam boya oran)
    """
    mouth, tail, edge = (np.array(points[k], np.float64) for k in ("mouth", "tail", "edge"))
    axis = tail - mouth
    total = float(np.hypot(*axis))
    if total < 40:
        raise PhotoModelError("Ağız ile arka uç birbirine çok yakın. Fotoğrafı yakınlaştırıp yeniden işaretle.")
    u = axis / total
    n = np.array([u[1], -u[0]])                       # kafa yukarıdayken sağ yön
    neck = (DEFAULT_NECK if kind == "tick" else 0.0) if neck is None else float(np.clip(neck, 0.0, 0.4))
    if kind != "tick":
        neck = 0.0
    front = mouth + axis * neck
    length = total * (1 - neck)

    if widths is None:
        half = float(np.clip(abs(np.dot(edge - mouth, n)), total * 0.08, total * 0.62))
        t_wide = float(np.dot(edge - front, u) / length)
        widths = _trace_edge(img, front, u, n, length, half, t_wide, 1 if np.dot(edge - mouth, n) > 0 else -1)
    else:
        if len(widths) != 2 * len(HANDLE_T):
            raise PhotoModelError("Gövde kenarı eksik işaretlenmiş.")
        widths = [float(np.clip(w, 0.02, 0.7)) * total for w in widths]

    # --- Üstten görünüm dokusu: satır = ağız ucundan arkaya, sütun = eksene uzaklık ---
    t33 = np.linspace(0, 1, 33)
    k = len(HANDLE_T)
    left, right = widths[:k], widths[k:]              # 3B gövde simetriktir; doku iki kenara ayrı gerilir
    mean_w = (np.array(left) + np.array(right)) / 2
    h33 = _curve(mean_w, t33)
    half_max = float(h33.max())
    m = neck / (1 - neck)
    t = np.linspace(-m, 1, TOP_H)
    tc = np.clip(t, 0.012, 0.99)
    half_row = np.maximum(_curve(mean_w, tc), 1e-3)
    lim = np.maximum(half_row * 0.955, half_max * 0.04)[:, None]
    X = np.clip(np.repeat(np.linspace(-1, 1, TOP_W)[None, :] * half_max, TOP_H, 0), -lim, lim)
    X = np.where(X < 0, X * (_curve(left, tc) / half_row)[:, None], X * (_curve(right, tc) / half_row)[:, None])
    along = (tc * length)[:, None]
    # Küçültürken titreşmesin diye önce uygun ölçekte yumuşat
    scale = length / TOP_H
    src = cv2.GaussianBlur(img, (0, 0), 0.45 * scale) if scale > 1.3 else img
    top = _sample(src, front[0] + u[0] * along + n[0] * X, front[1] + u[1] * along + n[1] * X)
    # Çevredeki arka plan renkleri: paletten ve dokunun kenarlarından ayıklanır
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)

    def pos(tt, off):
        return front[0] + u[0] * tt * length + n[0] * off, front[1] + u[1] * tt * length + n[1] * off
    half_l, half_r = (lambda tt: _curve(left, tt)), (lambda tt: _curve(right, tt))
    ring_t = np.linspace(0.05, 0.95, 40)[:, None]
    ring = np.concatenate([_sample(lab, *pos(ring_t, s * (h(ring_t) + half_max * np.linspace(0.18, 0.55, 9)[None, :]))).reshape(-1, 3)
                           for s, h in ((-1, half_l), (1, half_r))])
    bg = _clusters(ring)
    top = _drop_background(top, bg)
    top = delight(top, 80, 0.45, 13)

    first = int(np.searchsorted(t, 0.0))
    f0, f1 = first + int(TOP_H * 0.03), first + int(TOP_H * 0.16)
    c = TOP_W // 2
    head_col = np.median(top[f0:f1, c - TOP_W // 10:c + TOP_W // 10].reshape(-1, 3), axis=0)
    if first > 0:                                     # ağız parçaları: arka plan yerine kafa rengi
        top[:first] = head_col
        top[first - 6:first + 10] = cv2.GaussianBlur(top, (0, 0), 5)[first - 6:first + 10]

    palette = {name: [int(v) for v in _region_color(img, lab, pos, half_l, half_r, span, bg)[::-1]]
               for name, span in PALETTE_SPANS.get(kind, {}).items()}

    leg = head_col
    if points.get("leg"):
        x, y = (int(round(v)) for v in points["leg"])
        r, far = max(3, int(total / 24)), max(8, int(total / 11))
        def crop(a, d): return a[max(0, y - d):y + d + 1, max(0, x - d):x + d + 1].reshape(-1, 3)
        if crop(img, r).size:                         # bacağı az ıskalayan tıklamada zemini değil bacağı seç
            away = np.linalg.norm(crop(lab, r) - np.median(crop(lab, far), axis=0), axis=1)
            leg = np.median(crop(img, r)[away >= np.percentile(away, 82)], axis=0)

    gray = cv2.cvtColor(top, cv2.COLOR_BGR2GRAY).astype(np.float32) + 6
    detail = np.clip(128 * gray / cv2.GaussianBlur(gray, (0, 0), 22), 0, 255).astype(np.uint8)

    # Katalog küçük resmi: canlının çevresi
    center, side = (mouth + tail) / 2, total * 0.95
    g = np.linspace(-side, side, 360)
    gx, gy = np.meshgrid(g, g)
    thumb = _sample(cv2.GaussianBlur(img, (0, 0), max(0.1, side / 420)), center[0] + n[0] * gx + u[0] * gy, center[1] + n[1] * gx + u[1] * gy)

    return {
        "top": top, "detail": detail, "thumb": thumb,
        "neck": round(neck, 4),
        "widths": [round(w / total, 4) for w in widths],
        "outline": {
            "halfWidth": [round(float(v / length), 4) for v in h33],
            "halfMax": round(half_max / length, 4),
            "mouth": round(m, 4),
        },
        "palette": palette,
        "legColor": [int(v) for v in leg[::-1]],      # RGB
    }


def to_jpeg(img, quality=90):
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise PhotoModelError("Görsel kaydedilemedi.")
    return buf.tobytes()
