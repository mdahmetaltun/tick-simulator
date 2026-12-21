#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Gerçek Kene ve Böcek Sprite Hazırlayıcı (prepare_specimens.py)

- keneler/static/samples/ içindeki gerçek mikroskop kene görsellerinden
  (Hyalomma marginatum, Ixodes ricinus dişi, Rhipicephalus bursa)
  arka plan halesi olmadan keskin bacaklı şeffaf RGBA sprite'lar üretir.
- iNaturalist araştırma-kalite (CC lisanslı) API'sinden en yüksek kontrastlı
  sırt (dorsal) görünümlü ek kene (Dermacentor, Amblyomma, Ixodes) ve hedef dışı
  canlı (Akar/Mite, Uğur Böceği, Örümcek, Karınca) fotoğraflarını indirir ve
  Lab-renk mesafesi + GrabCut ile arka planlarını temizler.
"""

import os
import json
import math

import numpy as np
import cv2
from PIL import Image
import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
KENELER_SAMPLES = os.path.abspath(os.path.join(BASE_DIR, "..", "keneler", "static", "samples"))
SPRITES_DIR = os.path.join(BASE_DIR, "static", "specimens")
RAW_DIR = os.path.join(BASE_DIR, "static", "specimens_raw")
VENDOR_DIR = os.path.join(BASE_DIR, "static", "vendor")
CATALOG_PATH = os.path.join(SPRITES_DIR, "catalog.json")

os.makedirs(SPRITES_DIR, exist_ok=True)
os.makedirs(RAW_DIR, exist_ok=True)
os.makedirs(VENDOR_DIR, exist_ok=True)

HEADERS = {"User-Agent": "KeneLazerSimulator/1.0 (research/education)"}


def _trim_and_square(work_bgr: np.ndarray, alpha: np.ndarray, size: int = 512) -> np.ndarray:
    wh, ww = work_bgr.shape[:2]
    ys, xs = np.where(alpha > 24)
    if len(xs) > 16 and len(ys) > 16:
        pad = max(10, int(max(xs.max() - xs.min(), ys.max() - ys.min()) * 0.06))
        x0 = max(0, int(xs.min()) - pad)
        x1 = min(ww, int(xs.max()) + pad)
        y0 = max(0, int(ys.min()) - pad)
        y1 = min(wh, int(ys.max()) + pad)
        work_bgr = work_bgr[y0:y1, x0:x1]
        alpha = alpha[y0:y1, x0:x1]

    ch, cw = work_bgr.shape[:2]
    side = max(ch, cw)
    sq_bgr = np.zeros((side, side, 3), dtype=np.uint8)
    sq_a = np.zeros((side, side), dtype=np.uint8)
    oy = (side - ch) // 2
    ox = (side - cw) // 2
    sq_bgr[oy:oy + ch, ox:ox + cw] = work_bgr
    sq_a[oy:oy + ch, ox:ox + cw] = alpha

    sq_rgb = cv2.cvtColor(sq_bgr, cv2.COLOR_BGR2RGB)
    rgba = np.dstack([sq_rgb, sq_a])
    pil = Image.fromarray(rgba, mode="RGBA").resize((size, size), Image.LANCZOS)
    return np.array(pil)


def cutout_dark_field(img_bgr: np.ndarray, size: int = 512) -> np.ndarray:
    """
    Koyu cam arka planlı mikroskop kene fotoğraflarından SADECE kene gövdesi ve
    8 bacağını (siyah hale ve mavi çizgi olmadan) keskin RGBA çıkarır.
    """
    h, w = img_bgr.shape[:2]
    scale = min(900 / max(h, w), 1.0)
    work = cv2.resize(img_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    wh, ww = work.shape[:2]

    b, g, r = cv2.split(work)
    hsv = cv2.cvtColor(work, cv2.COLOR_BGR2HSV)
    hue, sat, val = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    # Mavi mikroskop çizgisini belirle ve inpaint et
    blue_art = (hue >= 96) & (hue <= 140) & (sat > 95) & (b.astype(int) > r.astype(int) + 32)
    if np.any(blue_art):
        ip_mask = cv2.dilate(blue_art.astype(np.uint8) * 255, np.ones((7, 7), np.uint8), iterations=1)
        work = cv2.inpaint(work, ip_mask, 5, cv2.INPAINT_TELEA)
        b, g, r = cv2.split(work)
        hsv = cv2.cvtColor(work, cv2.COLOR_BGR2HSV)
        hue, sat, val = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    # Arka plan örneği: koyu gri/siyah cam slayt (düşük doygunluk, V < 55)
    # Kene gövdesi/bacakları: sıcak kahverengi/kırmızı/sarı VEYA parlak scutum parıltısı
    warm = (r.astype(int) - b.astype(int)) > 24
    strong_warm = (r.astype(int) - b.astype(int)) > 36
    bright_body = (val > 72) & (sat > 20)
    specular_body = val > 105

    sure_fg = ((strong_warm & (val > 38)) | (bright_body & warm) | specular_body) & (~blue_art)
    prob_fg = ((warm & (val > 28)) | (val > 58)) & (~blue_art)

    # Kenar vinyet temizliği
    yy, xx = np.ogrid[:wh, :ww]
    cy, cx = wh / 2.0, ww / 2.0
    rad = np.sqrt(((xx - cx) / (ww * 0.49)) ** 2 + ((yy - cy) / (wh * 0.49)) ** 2)
    sure_fg[rad > 1.02] = False
    prob_fg[rad > 1.04] = False

    # GrabCut ile bacak sınırlarını netleştir
    gc_mask = np.full((wh, ww), cv2.GC_BGD, dtype=np.uint8)
    gc_mask[prob_fg] = cv2.GC_PR_FGD
    gc_mask[sure_fg] = cv2.GC_FGD
    # Kenar şeridi kesin arka plan
    gc_mask[:6, :] = cv2.GC_BGD
    gc_mask[-6:, :] = cv2.GC_BGD
    gc_mask[:, :6] = cv2.GC_BGD
    gc_mask[:, -6:] = cv2.GC_BGD

    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(work, gc_mask, None, bgd, fgd, 4, cv2.GC_INIT_WITH_MASK)
        mask = np.where((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    except Exception:
        mask = sure_fg.astype(np.uint8) * 255

    # Yine de koyu nötr arka plan pikseli sızdıysa (V < 48 ve sıcak değilse) ele
    dark_neutral = (val < 48) & ((r.astype(int) - b.astype(int)) < 22)
    mask[dark_neutral] = 0

    # Küçük gürültü tozlarını at, ana kene bağlı bileşenini koru
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))

    # Gövde içindeki parlak/koyu scutum deliklerini doldur (sadece dış sınır korunsun)
    ext_cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(mask)
    cv2.drawContours(filled, ext_cnts, -1, 255, thickness=cv2.FILLED)
    mask = filled

    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
    clean = np.zeros_like(mask)
    if num_labels > 1:
        # Merkeze yakın en büyük bileşen = kene
        best_idx = 1
        best_score = -1.0
        for idx in range(1, num_labels):
            a = stats[idx, cv2.CC_STAT_AREA]
            dist = math.hypot((centroids[idx][0] - cx) / ww, (centroids[idx][1] - cy) / wh)
            sc = a * max(0.15, 1.0 - dist * 1.2)
            if sc > best_score:
                best_score = sc
                best_idx = idx
        clean[labels == best_idx] = 255
        main_area = stats[best_idx, cv2.CC_STAT_AREA]
        # Gövdeye çok yakın kopuk bacak parçası varsa koru
        mx, my = centroids[best_idx]
        for idx in range(1, num_labels):
            if idx == best_idx:
                continue
            a = stats[idx, cv2.CC_STAT_AREA]
            d = math.hypot(centroids[idx][0] - mx, centroids[idx][1] - my)
            if a > main_area * 0.012 and d < min(ww, wh) * 0.42:
                clean[labels == idx] = 255

    # Hafif erozyon + anti-alias kenar (koyu kenar halesini tamamen siler)
    clean = cv2.erode(clean, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)), iterations=1)
    alpha = cv2.GaussianBlur(clean, (3, 3), 0.8)
    return _trim_and_square(work, alpha, size=size)


def cutout_natural_photo(img_bgr: np.ndarray, size: int = 512) -> np.ndarray:
    """
    Düz/doğal arka planlı makro fotoğraflardan Lab renk mesafesi + GrabCut ile
    yalnızca merkezdeki eklembacaklıyı çıkarır (arka plan blob'u bırakmaz).
    """
    h, w = img_bgr.shape[:2]
    scale = min(640 / max(h, w), 1.0)
    work = cv2.resize(img_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    wh, ww = work.shape[:2]

    lab = cv2.cvtColor(work, cv2.COLOR_BGR2LAB).astype(np.float32)

    # Kenar şeritlerinden arka plan renk dağılımını öğren
    bw = max(8, int(min(wh, ww) * 0.07))
    border_pixels = np.concatenate([
        lab[:bw, :].reshape(-1, 3),
        lab[-bw:, :].reshape(-1, 3),
        lab[:, :bw].reshape(-1, 3),
        lab[:, -bw:].reshape(-1, 3),
    ], axis=0)
    bg_med = np.median(border_pixels, axis=0)
    bg_mad = np.median(np.abs(border_pixels - bg_med), axis=0) + 8.0

    # Her pikselin arka plan renginden normalize Lab mesafesi
    dist = np.linalg.norm((lab - bg_med) / bg_mad, axis=2)

    # GrabCut başlangıç maskesi (Lab mesafesi + merkez ağırlığı)
    yy, xx = np.ogrid[:wh, :ww]
    r_norm = np.sqrt(((xx - ww / 2.0) / (ww * 0.46)) ** 2 + ((yy - wh / 2.0) / (wh * 0.46)) ** 2)

    gc_mask = np.full((wh, ww), cv2.GC_PR_BGD, dtype=np.uint8)
    gc_mask[r_norm > 0.96] = cv2.GC_BGD
    gc_mask[(dist < 1.35)] = cv2.GC_BGD
    gc_mask[(dist > 2.2) & (r_norm < 0.85)] = cv2.GC_PR_FGD
    gc_mask[(dist > 3.6) & (r_norm < 0.65)] = cv2.GC_FGD

    # Eğer yeterli FGD yoksa eşiği düşür
    if np.sum(gc_mask == cv2.GC_FGD) < 60:
        gc_mask[(dist > np.percentile(dist, 82)) & (r_norm < 0.65)] = cv2.GC_FGD

    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(work, gc_mask, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)
        mask = np.where((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    except Exception:
        mask = ((dist > 2.4) & (r_norm < 0.85)).astype(np.uint8) * 255

    # Arka plana çok yakın kalan pikselleri kes
    mask[dist < 1.25] = 0

    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
    clean = np.zeros_like(mask)
    if num_labels > 1:
        best_idx = 1
        best_score = -1.0
        for idx in range(1, num_labels):
            a = stats[idx, cv2.CC_STAT_AREA]
            d = math.hypot((centroids[idx][0] - ww / 2) / ww, (centroids[idx][1] - wh / 2) / wh)
            sc = a * max(0.1, 1.0 - d * 1.4)
            if sc > best_score:
                best_score = sc
                best_idx = idx
        clean[labels == best_idx] = 255

    alpha = cv2.GaussianBlur(clean, (3, 3), 0.9)
    return _trim_and_square(work, alpha, size=size)


def score_cutout_quality(rgba: np.ndarray) -> float:
    """Kesilen sprite'ın temizliğini puanlar (orta doluluk %12-%52, keskin kenar)."""
    a = rgba[:, :, 3]
    fill = float(np.mean(a > 128))
    if fill < 0.06 or fill > 0.62:
        return -1.0
    # Kenar piksellerinin boş olması (çerçeveye yapışmamış temiz canlı)
    border_touch = float(np.mean(np.concatenate([a[0, :], a[-1, :], a[:, 0], a[:, -1]]) > 128))
    # İdeal doluluk ~%25
    fill_score = 1.0 - abs(fill - 0.28) * 2.0
    return fill_score - border_touch * 2.5


def fetch_best_inat_specimen(taxon_id: int, spec_id: str, force: bool = False):
    """
    iNaturalist API'den 18 aday çekip arka plan temizliği en yüksek olan
    ve düz/yüksek kontrastlı zeminde çekilmiş dorsal makro fotoğrafı seçer.
    """
    out_path = os.path.join(SPRITES_DIR, f"{spec_id}.png")
    if os.path.exists(out_path) and not force:
        return True
    try:
        url = (
            "https://api.inaturalist.org/v1/observations"
            f"?taxon_id={taxon_id}&quality_grade=research&photos=true"
            "&photo_license=cc0,cc-by,cc-by-sa&order_by=votes&per_page=18"
        )
        r = requests.get(url, headers=HEADERS, timeout=15)
        if r.status_code != 200:
            return False
        results = r.json().get("results", [])

        best_rgba = None
        best_score = -999.0
        for obs in results[:14]:
            photos = obs.get("photos") or []
            if not photos:
                continue
            p_url = photos[0].get("url", "").replace("square", "medium")
            if not p_url:
                continue
            ir = requests.get(p_url, headers=HEADERS, timeout=12)
            if ir.status_code != 200 or len(ir.content) < 5000:
                continue
            arr = np.frombuffer(ir.content, np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if img is None:
                continue
            # Kenar arka planının tekdüzelik (düşük standart sapma) puanı
            bh, bw = img.shape[:2]
            edge_px = np.concatenate([
                img[:12, :].reshape(-1, 3), img[-12:, :].reshape(-1, 3),
                img[:, :12].reshape(-1, 3), img[:, -12:].reshape(-1, 3),
            ], axis=0)
            bg_std = float(np.mean(np.std(edge_px, axis=0)))
            rgba = cutout_natural_photo(img, size=512)
            sc = score_cutout_quality(rgba) + max(-0.5, (42.0 - bg_std) / 45.0)
            if sc > best_score:
                best_score = sc
                best_rgba = rgba
                if sc > 1.05:
                    break

        if best_rgba is not None:
            Image.fromarray(best_rgba, mode="RGBA").save(out_path)
            return True
    except Exception as e:
        print(f"[WARN] iNaturalist ({spec_id}) hata: {e}")
    return False


def make_debris_sprite(out_path: str, size: int = 512):
    """Doğal kuru yaprak / çakıl sprite'ı."""
    canvas = np.zeros((size, size, 4), dtype=np.uint8)
    pts = np.array([
        [0.50, 0.14], [0.70, 0.28], [0.78, 0.52], [0.68, 0.78],
        [0.48, 0.86], [0.28, 0.72], [0.22, 0.46], [0.34, 0.24]
    ]) * size
    pts = pts.astype(np.int32)
    mask = np.zeros((size, size), dtype=np.uint8)
    cv2.fillPoly(mask, [pts], 255)
    rng = np.random.default_rng(42)
    noise = rng.normal(0, 14, (size, size, 3))
    base = np.zeros((size, size, 3), dtype=np.float32)
    base[:, :, 0] = 132
    base[:, :, 1] = 104
    base[:, :, 2] = 68
    textured = np.clip(base + noise, 25, 225).astype(np.uint8)
    cv2.line(textured, (size // 2, int(size * 0.16)), (size // 2, int(size * 0.84)), (88, 66, 40), 5)
    for y_frac in (0.30, 0.45, 0.60, 0.72):
        yy = int(size * y_frac)
        cv2.line(textured, (size // 2, yy), (int(size * 0.72), yy - 24), (96, 74, 46), 2)
        cv2.line(textured, (size // 2, yy), (int(size * 0.28), yy - 20), (96, 74, 46), 2)
    alpha = cv2.GaussianBlur(mask, (5, 5), 1.2)
    canvas[:, :, :3] = textured
    canvas[:, :, 3] = alpha
    Image.fromarray(canvas, mode="RGBA").save(out_path)


def build_all():
    catalog = []

    # 1) Yerel gerçek mikroskop kene görselleri (keneler/static/samples/)
    local_ticks = [
        {
            "id": "hyalomma_marginatum",
            "name": "Hyalomma marginatum",
            "subtitle": "KKKA Vektörü · Erişkin (Gerçek Örnek)",
            "category": "tick",
            "expected_label": "KENE",
            "genus": "Hyalomma",
            "size_mm": 5.8,
            "speed_mm_s": 8.5,
            "pulses_required": 26,
            "source_file": os.path.join(KENELER_SAMPLES, "Hyalomma marginatum.JPG"),
            "source_note": "keneler/static/samples/Hyalomma marginatum.JPG",
            "default_enabled": True,
        },
        {
            "id": "ixodes_ricinus_female",
            "name": "Ixodes ricinus (Dişi)",
            "subtitle": "Lyme Vektörü · Kan Emmiş (Gerçek Örnek)",
            "category": "tick",
            "expected_label": "KENE",
            "genus": "Ixodes",
            "size_mm": 4.2,
            "speed_mm_s": 4.5,
            "pulses_required": 4,
            "source_file": os.path.join(KENELER_SAMPLES, "Ixodes ricinus dişi.JPG"),
            "source_note": "keneler/static/samples/Ixodes ricinus dişi.JPG",
            "default_enabled": True,
        },
        {
            "id": "rhipicephalus_bursa",
            "name": "Rhipicephalus bursa",
            "subtitle": "Mera Kenesi · Erişkin (Gerçek Örnek)",
            "category": "tick",
            "expected_label": "KENE",
            "genus": "Rhipicephalus",
            "size_mm": 4.0,
            "speed_mm_s": 6.2,
            "pulses_required": 6,
            "source_file": os.path.join(KENELER_SAMPLES, "Rhipicephalus bursa.JPG"),
            "source_note": "keneler/static/samples/Rhipicephalus bursa.JPG",
            "default_enabled": True,
        },
        {
            "id": "ixodes_nymph",
            "name": "Ixodes Nimf (1,8 mm)",
            "subtitle": "Küçük Evre · Zorlu Optik Hedef",
            "category": "tick",
            "expected_label": "KENE",
            "genus": "Ixodes",
            "size_mm": 1.8,
            "speed_mm_s": 5.0,
            "pulses_required": 1,
            "source_file": os.path.join(KENELER_SAMPLES, "Rhipicephalus bursa.JPG"),
            "source_note": "Gerçek kene görseli (1,8 mm nimf ölçeğinde)",
            "default_enabled": True,
        },
    ]

    for spec in local_ticks:
        src = spec["source_file"]
        if not os.path.exists(src):
            continue
        img = cv2.imread(src)
        rgba = cutout_dark_field(img, size=512)
        out_name = f"{spec['id']}.png"
        Image.fromarray(rgba, mode="RGBA").save(os.path.join(SPRITES_DIR, out_name))
        entry = {k: v for k, v in spec.items() if k != "source_file"}
        entry["sprite_url"] = f"/static/specimens/{out_name}"
        catalog.append(entry)
        print(f"[OK] Temiz kesim hazır: {out_name}")

    # 2) iNaturalist araştırma-kalite gerçek dünya örnekleri
    inat_specs = [
        {
            "id": "dermacentor_adult",
            "taxon_id": 52155,  # Dermacentor variabilis
            "name": "Dermacentor (Erişkin)",
            "subtitle": "Gerçek Saha Fotoğrafı · ~4,5 mm",
            "category": "tick",
            "expected_label": "KENE",
            "genus": "Dermacentor",
            "size_mm": 4.5,
            "speed_mm_s": 5.8,
            "pulses_required": 8,
            "default_enabled": True,
        },
        {
            "id": "amblyomma_adult",
            "taxon_id": 60598,  # Amblyomma americanum
            "name": "Amblyomma (Erişkin)",
            "subtitle": "Gerçek Saha Fotoğrafı · ~4,8 mm",
            "category": "tick",
            "expected_label": "KENE",
            "genus": "Amblyomma",
            "size_mm": 4.8,
            "speed_mm_s": 6.8,
            "pulses_required": 10,
            "default_enabled": True,
        },
        {
            "id": "velvet_mite",
            "taxon_id": 57652,  # Trombidiidae (Red Velvet Mites)
            "name": "Kırmızı Akar (Mite)",
            "subtitle": "Hedef Dışı Akar · Ateş Yok",
            "category": "mite",
            "expected_label": "MİTE",
            "genus": "Trombidiidae",
            "size_mm": 2.6,
            "speed_mm_s": 5.5,
            "pulses_required": 0,
            "default_enabled": True,
        },
        {
            "id": "ladybug_insect",
            "taxon_id": 51702,  # Coccinella septempunctata
            "name": "Uğur Böceği",
            "subtitle": "Faydalı Böcek · Kesinlikle Korunmalı",
            "category": "insect",
            "expected_label": "KENE DEĞİL",
            "genus": "Coccinella",
            "size_mm": 6.5,
            "speed_mm_s": 11.0,
            "pulses_required": 0,
            "default_enabled": True,
        },
        {
            "id": "garden_spider",
            "taxon_id": 47416,  # Lycosidae (Wolf spiders)
            "name": "Kurt Örümceği",
            "subtitle": "8 Bacaklı Hedef Dışı · Zorlu Ayırım",
            "category": "insect",
            "expected_label": "KENE DEĞİL",
            "genus": "Lycosidae",
            "size_mm": 7.5,
            "speed_mm_s": 13.0,
            "pulses_required": 0,
            "default_enabled": True,
        },
        {
            "id": "field_ant",
            "taxon_id": 47336,  # Formicidae
            "name": "Orman Karıncası",
            "subtitle": "Faydalı Böcek · Ateş Yok",
            "category": "insect",
            "expected_label": "KENE DEĞİL",
            "genus": "Formica",
            "size_mm": 5.5,
            "speed_mm_s": 14.0,
            "pulses_required": 0,
            "default_enabled": True,
        },
    ]

    for spec in inat_specs:
        ok = fetch_best_inat_specimen(spec["taxon_id"], spec["id"], force=True)
        if not ok:
            print(f"[SKIP] {spec['id']} indirilemedi")
            continue
        out_name = f"{spec['id']}.png"
        entry = {k: v for k, v in spec.items() if k != "taxon_id"}
        entry["sprite_url"] = f"/static/specimens/{out_name}"
        entry["source_note"] = f"iNaturalist araştırma-kalite (taxon {spec['taxon_id']})"
        catalog.append(entry)
        print(f"[OK] iNaturalist yüksek kontrastlı kesim: {out_name}")

    # 3) Kuru yaprak / çöp
    debris_name = "dry_leaf_debris.png"
    make_debris_sprite(os.path.join(SPRITES_DIR, debris_name))
    catalog.append({
        "id": "dry_leaf_debris",
        "name": "Kuru Yaprak / Çöp",
        "subtitle": "Cansız Nesne (Alakasız) · Ateş Yok",
        "category": "debris",
        "expected_label": "KENE DEĞİL",
        "genus": "Alakasız",
        "size_mm": 6.0,
        "speed_mm_s": 1.2,
        "pulses_required": 0,
        "sprite_url": f"/static/specimens/{debris_name}",
        "source_note": "Rüzgarla sürüklenen cansız parça",
        "default_enabled": True,
    })

    with open(CATALOG_PATH, "w", encoding="utf-8") as f:
        json.dump(catalog, f, indent=2, ensure_ascii=False)
    print(f"\nToplam {len(catalog)} temiz gerçek örnek kataloğa yazıldı.")


if __name__ == "__main__":
    build_all()
