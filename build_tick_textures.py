#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Gerçek makro kene fotoğraflarından 3B model dokularını üretir (build_tick_textures.py)

Her tür için dokuları yazar (static/ticks/):
  <id>_top.jpg : gövde + ağız parçalarının üstten, düzleştirilmiş ve ışığı
                 dengelenmiş görünümü (tick_model.js gövdeye aynı ölçekle oturtur)
  <id>_detail.jpg : aynı görünümün yerel kabartı/leke haritası
  <id>_leg.jpg : bir bacağın koksadan pençeye doğrultulmuş şeridi
ve static/ticks/outlines.json içine gövde konturunu kaydeder; 3B gövde bu
konturdan kurulduğu için doku ile geometri birebir çakışır.

Kullanım: .venv/bin/python build_tick_textures.py [fotoğraf_klasörü] [--debug klasör]
"""

import json
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageOps

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, "static", "ticks")
VIEW = 1500.0  # aşağıdaki koordinatlar, uzun kenarı 1500 px olan görünüme göredir

TOP_W, TOP_H = 768, 1024   # gövde dokusu (genişlik, boy)
LEG_W, LEG_L = 128, 1024   # bacak şeridi (en, boy)

# outline: (y, sol x, sağ x) · mouth: ağız parçalarının ön ucu (y) · leg: bacak ekseni
SPECIMENS = {
    "hyalomma_marginatum": {
        "file": "Hyalomma marginatum.JPG",
        "mouth": 152, "mouth_half": 44,
        "outline": [(285, 702, 836), (300, 688, 848), (320, 672, 858), (360, 652, 873), (400, 633, 888),
                    (450, 615, 900), (500, 602, 910), (560, 590, 916), (620, 584, 918), (680, 583, 916),
                    (740, 592, 906), (790, 610, 888), (820, 632, 868), (845, 668, 835), (858, 715, 790)],
        "leg": [(908, 512), (945, 545), (990, 590), (1035, 632), (1085, 672), (1135, 708), (1195, 745), (1255, 778), (1310, 802), (1358, 824)],
        "leg_width": 44,
    },
    "ixodes_ricinus_female": {
        "file": "Ixodes ricinus dişi.JPG",
        "mouth": 142, "mouth_half": 54, "light": (0.10, 14),
        "outline": [(270, 415, 562), (300, 360, 615), (340, 325, 645), (380, 290, 680), (430, 240, 735),
                    (480, 215, 765), (540, 200, 783), (600, 197, 789), (660, 205, 780), (720, 225, 765),
                    (780, 236, 755), (830, 234, 765), (880, 226, 780), (940, 220, 790), (1000, 221, 792),
                    (1060, 235, 783), (1110, 262, 760), (1160, 305, 722), (1200, 345, 680), (1240, 405, 615),
                    (1268, 460, 555)],
    },
    "rhipicephalus_bursa": {
        "file": "Rhipicephalus bursa.JPG",
        "mouth": 425, "mouth_half": 50, "light": (0.6, 7), "even_chroma": 45,
        "outline": [(538, 442, 596), (560, 425, 612), (580, 415, 625), (620, 403, 645), (680, 385, 668),
                    (740, 368, 690), (800, 356, 705), (860, 352, 713), (920, 357, 712), (970, 372, 700),
                    (1010, 395, 675), (1040, 425, 645), (1060, 465, 605), (1070, 505, 565)],
        "leg": [(655, 610), (700, 606), (755, 611), (810, 611), (870, 599), (930, 588), (985, 574), (1012, 562)],
        "leg_width": 42,
        "patch": (672, 985, 62, 42),   # mavi cam yansıması: sol yarının aynasıyla kapatılır (x, y, rx, ry)
    },
}


def smooth_curve(ys, vs, q):
    """Monoton, taşma yapmayan kübik ara değer (PCHIP)."""
    from scipy.interpolate import PchipInterpolator
    return PchipInterpolator(ys, vs)(q)


def delight(bgr, sigma, strength=0.75, knee=24):
    """Mikroskop ışığını dengeler: geniş parlaklık farkını azaltır, parlama noktalarını bastırır."""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    lab[..., 2] = np.maximum(lab[..., 2], 126)      # mikroskop LED'inin mavi yansımasını nötrle
    L = lab[..., 0]
    low = cv2.GaussianBlur(L, (0, 0), sigma)
    L2 = L * (np.median(low) / np.maximum(low, 8)) ** strength
    # Parlama: yerel ortalamanın üstü logaritmik sıkıştırılır (ince doku korunur)
    mid = cv2.GaussianBlur(L2, (0, 0), sigma / 7)
    base = np.median(L2)
    mid_c = np.where(mid > base, base + (mid - base) * 0.45, mid)
    diff = L2 - mid
    over = np.maximum(0, diff)
    L2 = mid_c + np.where(diff > 0, knee * np.log1p(np.maximum(diff, 0) / knee), diff)
    # Parlayan piksel rengini kaybeder: kromayı komşulardan geri al
    w = np.clip(1 - over / (knee * 2.2), 0.02, 1)
    for c in (1, 2):
        ch = lab[..., c]
        fill = cv2.GaussianBlur(ch * w, (0, 0), sigma / 6) / np.maximum(cv2.GaussianBlur(w, (0, 0), sigma / 6), 1e-3)
        lab[..., c] = ch * w + fill * (1 - w)
    lab[..., 0] = np.clip(L2, 0, 255)
    return cv2.cvtColor(np.clip(lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2BGR)


def sample(img, mx, my):
    return cv2.remap(img, mx.astype(np.float32), my.astype(np.float32), cv2.INTER_LINEAR,
                     borderMode=cv2.BORDER_REPLICATE)


def extract_leg(img, cfg, k):
    """Bacağı ekseni boyunca doğrultur; kenarları bulup şeridi tam genişliğe yayar."""
    p = np.array(cfg["leg"], np.float64)
    seg = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    s = np.linspace(0, seg[-1], LEG_L)
    from scipy.interpolate import CubicSpline
    cx, cy = CubicSpline(seg, p[:, 0]), CubicSpline(seg, p[:, 1])
    tx, ty = cx(s, 1), cy(s, 1)
    n = np.hypot(tx, ty)
    off = np.linspace(-0.5, 0.5, LEG_W) * cfg["leg_width"]
    mx = cx(s)[:, None] - (ty / n)[:, None] * off[None, :]
    my = cy(s)[:, None] + (tx / n)[:, None] * off[None, :]
    leg_raw = sample(img, mx * k, my * k)
    # Bacağın gerçek kenarlarını bul (koyu zemin) ve şeridi tam genişliğe yay
    lum = cv2.GaussianBlur(leg_raw.max(axis=2).astype(np.float32), (0, 0), 3)
    c0s, hws = [], []
    for r in range(LEG_L):
        th = 0.42 * lum[r, 30:98].max()
        c = 30 + int(np.argmax(lum[r, 30:98]))
        a = c
        while a > 1 and lum[r, a - 1] > th: a -= 1
        b = c
        while b < LEG_W - 2 and lum[r, b + 1] > th: b += 1
        c0s.append((a + b) / 2); hws.append((b - a) / 2)
    c0s = np.convolve(np.pad(c0s, 30, "edge"), np.ones(61) / 61, "valid")
    hws = np.convolve(np.pad(hws, 30, "edge"), np.ones(61) / 61, "valid")
    q = np.linspace(-1, 1, LEG_W)
    lx = c0s[:, None] + q[None, :] * (hws * 0.80)[:, None]
    leg = sample(leg_raw, lx, np.repeat(np.arange(LEG_L)[:, None], LEG_W, 1))
    return delight(leg, 60, 0.45, 9)


def build(sid, cfg, src, debug):
    pil = ImageOps.exif_transpose(Image.open(os.path.join(src, cfg["file"]))).convert("RGB")
    img = cv2.cvtColor(np.asarray(pil), cv2.COLOR_RGB2BGR)
    k = max(img.shape[:2]) / VIEW
    img = cv2.GaussianBlur(img, (0, 0), 0.8)

    o = np.array(cfg["outline"], np.float64)
    y0, y1 = o[0, 0], o[-1, 0]
    length = y1 - y0
    half_max = ((o[:, 2] - o[:, 1]) / 2).max()

    # --- Üstten doku: satır = ağız ucundan kuyruğa, sütun = eksenden mutlak uzaklık ---
    ys = np.linspace(cfg["mouth"], y1 - 1, TOP_H)
    inside = np.clip(ys, y0, y1)
    left, right = smooth_curve(o[:, 0], o[:, 1], inside), smooth_curve(o[:, 0], o[:, 2], inside)
    axis, half = (left + right) / 2, (right - left) / 2
    # Ağız bölgesinde eksen, gövdenin ön ucundan düz devam eder
    slope = np.polyfit(o[:, 0], (o[:, 1] + o[:, 2]) / 2, 1)[0]
    front = ys < y0
    axis[front] = (o[0, 1] + o[0, 2]) / 2 + (ys[front] - y0) * slope
    u = np.linspace(-1, 1, TOP_W) * half_max
    X = np.repeat(u[None, :], TOP_H, 0)
    lim = np.where(front, cfg["mouth_half"], half * 0.965)[:, None]
    X = np.clip(X, -lim, lim)                       # kontur dışı: en yakın gövde pikseli
    top = sample(img, (axis[:, None] + X) * k, np.repeat(ys[:, None], TOP_W, 1) * k)
    if "patch" in cfg:
        px, py, rx, ry = cfg["patch"]
        row = (py - ys[0]) / (ys[-1] - ys[0]) * TOP_H
        col = ((px - np.interp(py, ys, axis)) / half_max + 1) / 2 * TOP_W
        gy, gx = np.mgrid[0:TOP_H, 0:TOP_W]
        r = np.hypot((gx - col) / (rx / half_max / 2 * TOP_W), (gy - row) / (ry / (ys[-1] - ys[0]) * TOP_H))
        a = np.clip((1.15 - r) / 0.3, 0, 1)[..., None]
        top = (top * (1 - a) + top[:, ::-1] * a).astype(np.uint8)
    top = delight(top, 70, *cfg.get("light", (0.75, 24)))
    if "even_chroma" in cfg:      # tek renkli kalkan: parlamanın soldurduğu lekelere çevre rengini ver
        lab = cv2.cvtColor(top, cv2.COLOR_BGR2LAB)
        body = int(TOP_H * (y0 - ys[0]) / (ys[-1] - ys[0]))
        soft = cv2.GaussianBlur(lab, (0, 0), cfg["even_chroma"])
        lab[body:, :, 1:] = (lab[body:, :, 1:] * 0.15 + soft[body:, :, 1:] * 0.85).astype(np.uint8)
        top = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)

    leg = extract_leg(img, cfg, k) if "leg" in cfg else None

    os.makedirs(OUT, exist_ok=True)
    cv2.imwrite(os.path.join(OUT, f"{sid}_top.jpg"), top, [cv2.IMWRITE_JPEG_QUALITY, 90])
    if leg is not None:
        cv2.imwrite(os.path.join(OUT, f"{sid}_leg.jpg"), leg, [cv2.IMWRITE_JPEG_QUALITY, 90])
    # Yüzey ayrıntısı: yerel parlaklığa oran (128 = nötr); normal haritası ve
    # fotoğrafı olmayan türlere doku aktarımı için
    g = cv2.cvtColor(top, cv2.COLOR_BGR2GRAY).astype(np.float32) + 6
    detail = 128 * g / cv2.GaussianBlur(g, (0, 0), 22)
    cv2.imwrite(os.path.join(OUT, f"{sid}_detail.jpg"), np.clip(detail, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 88])

    if debug:
        d = cv2.resize(img, None, fx=1 / k, fy=1 / k, interpolation=cv2.INTER_AREA)
        yy = np.linspace(y0, y1, 200)
        for col in (1, 2):
            pts = np.stack([smooth_curve(o[:, 0], o[:, col], yy), yy], 1).astype(np.int32)
            cv2.polylines(d, [pts], False, (0, 255, 0), 2)
        cv2.imwrite(os.path.join(debug, f"dbg_{sid}.png"), d)
        cv2.imwrite(os.path.join(debug, f"dbgtex_{sid}.png"), np.hstack([top] + ([leg] if leg is not None else [])))

    # Kontur: t = 0..1 (gövde önü → kuyruk), yarı genişlik gövde boyuna oranla
    t = np.linspace(0, 1, 33)
    yy = y0 + t * length
    h = (smooth_curve(o[:, 0], o[:, 2], yy) - smooth_curve(o[:, 0], o[:, 1], yy)) / 2
    return {
        "halfWidth": [round(float(v / length), 4) for v in h],
        "halfMax": round(float(half_max / length), 4),
        "mouth": round(float((y0 - cfg["mouth"]) / length), 4),
    }


def main():
    args = [a for a in sys.argv[1:]]
    debug = None
    if "--debug" in args:
        i = args.index("--debug")
        debug = args[i + 1]
        del args[i:i + 2]
    src = args[0] if args else os.path.join(BASE, "..", "keneler", "static", "samples")
    # macOS dosya adları NFD olabilir
    import unicodedata
    names = {unicodedata.normalize("NFC", f): f for f in os.listdir(src)}
    result = {}
    for sid, cfg in SPECIMENS.items():
        cfg = dict(cfg, file=names[unicodedata.normalize("NFC", cfg["file"])])
        result[sid] = build(sid, cfg, src, debug)
        print("✓", sid, result[sid]["halfMax"], result[sid]["mouth"])
    with open(os.path.join(OUT, "outlines.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=1)


if __name__ == "__main__":
    main()
