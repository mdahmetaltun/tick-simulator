#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Gerçek Kene Makro Fotoğraflarından Gövde (Idiosoma + Scutum) Albedo &
Normal Haritası Çıkarıcı (extract_body_textures.py)

Eklemli 3B kene gövdesine giydirilmek üzere, bacaklardan arındırılmış temiz
dorsal gövde dokularını ve mikroskobik kabuk kabartması (normal map) üretir.
Ayrıca katalogdaki tüm türler için temiz 256×256 önizleme ikonları hazırlar.
"""

import os
import json
import numpy as np
import cv2
from PIL import Image

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
KENELER_SAMPLES = os.path.abspath(os.path.join(BASE_DIR, "..", "keneler", "static", "samples"))
BODY_DIR = os.path.join(BASE_DIR, "static", "specimens", "bodies")
SPRITES_DIR = os.path.join(BASE_DIR, "static", "specimens")

os.makedirs(BODY_DIR, exist_ok=True)


def make_normal_map(img_bgr: np.ndarray, strength: float = 2.6) -> np.ndarray:
    """Fotoğrafın parlaklık gradyanından tanjant-uzayı Normal Map üretir."""
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    gray = cv2.GaussianBlur(gray, (5, 5), 1.0)
    dx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3) * strength
    dy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3) * strength
    dz = np.ones_like(gray)
    norm = np.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6
    nx = (-dx / norm) * 0.5 + 0.5
    ny = (dy / norm) * 0.5 + 0.5
    nz = (dz / norm) * 0.5 + 0.5
    out = np.dstack([nx, ny, nz])
    return np.clip(out * 255.0, 0, 255).astype(np.uint8)


def extract_oval_body_from_photo(src_path: str, out_id: str, crop_box_frac):
    """
    Gerçek mikroskop kene fotoğrafından tam idiosoma/scutum ovalini keser,
    mavi iğne çizgisi varsa temizler ve UV kaplamaya uygun 512×512 doku + normal haritası kaydeder.
    crop_box_frac = (x0, y0, x1, y1) normalize [0..1]
    """
    img = cv2.imread(src_path)
    if img is None:
        print(f"[WARN] Okunamadı: {src_path}")
        return False

    h, w = img.shape[:2]
    # Mavi mikroskop çizgisini temizle
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    b, g, r = cv2.split(img)
    blue_art = (hsv[:, :, 0] >= 96) & (hsv[:, :, 0] <= 140) & (hsv[:, :, 1] > 90) & (b.astype(int) > r.astype(int) + 30)
    if np.any(blue_art):
        ip = cv2.dilate(blue_art.astype(np.uint8) * 255, np.ones((9, 9), np.uint8), iterations=1)
        img = cv2.inpaint(img, ip, 7, cv2.INPAINT_TELEA)

    x0 = int(w * crop_box_frac[0])
    y0 = int(h * crop_box_frac[1])
    x1 = int(w * crop_box_frac[2])
    y1 = int(h * crop_box_frac[3])
    crop = img[y0:y1, x0:x1]
    crop = cv2.resize(crop, (512, 512), interpolation=cv2.INTER_LANCZOS4)

    # Kenar piksellerini gövde kenar rengine yumuşak uzat (3B elipsoid UV sarmada siyah çizgi çıkmasın)
    yy, xx = np.ogrid[:512, :512]
    dist = np.sqrt(((xx - 255.5) / 238.0) ** 2 + ((yy - 255.5) / 238.0) ** 2)
    edge_blur = cv2.GaussianBlur(crop, (41, 41), 16)
    blend = np.clip((dist - 0.84) / 0.22, 0.0, 1.0)[:, :, None]
    seamless = (crop.astype(np.float32) * (1.0 - blend) + edge_blur.astype(np.float32) * blend).astype(np.uint8)

    rgb = cv2.cvtColor(seamless, cv2.COLOR_BGR2RGB)
    Image.fromarray(rgb).save(os.path.join(BODY_DIR, f"{out_id}_albedo.jpg"), quality=92)

    nor = make_normal_map(seamless, strength=2.4)
    Image.fromarray(nor).save(os.path.join(BODY_DIR, f"{out_id}_normal.jpg"), quality=90)
    print(f"[OK] Gövde dokusu + normal map: {out_id}")
    return True


def make_dermacentor_ornate_texture(out_id: str):
    """Dermacentor'un karakteristik krem-beyaz desenli (ornate) scutum + koyu kahve idiosoma dokusu."""
    size = 512
    # Temel olarak gerçek Hyalomma fotoğrafının mikroskobik kabuk pürüzlülüğünü taban al
    src = os.path.join(KENELER_SAMPLES, "Hyalomma marginatum.JPG")
    base = cv2.imread(src)
    h, w = base.shape[:2]
    crop = cv2.resize(base[int(h * 0.24):int(h * 0.77), int(w * 0.37):int(w * 0.62)], (size, size))
    # Sıcak kızıl-kahve tonlama
    b, g, r = cv2.split(crop.astype(np.float32))
    r = np.clip(r * 1.25 + 22, 0, 255)
    g = np.clip(g * 0.85 + 8, 0, 255)
    b = np.clip(b * 0.65, 0, 255)
    body = cv2.merge([b, g, r]).astype(np.uint8)

    # Üst 1/3 bölgede Dermacentor'a özgü fildişi-krem süslü (ornate) scutum kalkanı
    mask = np.zeros((size, size), dtype=np.float32)
    cv2.ellipse(mask, (256, 130), (138, 108), 0, 0, 360, 1.0, -1)
    # Merkeze koyu desen çizgileri
    cv2.ellipse(mask, (256, 118), (38, 72), 0, 0, 360, 0.22, -1)
    cv2.ellipse(mask, (186, 138), (22, 46), 18, 0, 360, 0.25, -1)
    cv2.ellipse(mask, (326, 138), (22, 46), -18, 0, 360, 0.25, -1)
    mask = cv2.GaussianBlur(mask, (19, 19), 6.0)[:, :, None]

    cream = np.full_like(body, (196, 214, 224), dtype=np.float32)  # BGR krem
    # Scutum üzerinde ince koyu gözenek dokusu
    rng = np.random.default_rng(77)
    speck = rng.normal(0, 14, (size, size, 1))
    cream = np.clip(cream + speck, 110, 240)

    out = (body.astype(np.float32) * (1.0 - mask * 0.82) + cream * (mask * 0.82)).astype(np.uint8)
    Image.fromarray(cv2.cvtColor(out, cv2.COLOR_BGR2RGB)).save(os.path.join(BODY_DIR, f"{out_id}_albedo.jpg"), quality=92)
    Image.fromarray(make_normal_map(out, strength=2.6)).save(os.path.join(BODY_DIR, f"{out_id}_normal.jpg"), quality=90)
    print(f"[OK] Gövde dokusu + normal map: {out_id}")


def make_amblyomma_lonestar_texture(out_id: str):
    """Amblyomma americanum (Lone Star) — kızıl-kahve yuvarlak gövde + merkezde parlak beyaz yıldız beneği."""
    size = 512
    src = os.path.join(KENELER_SAMPLES, "Rhipicephalus bursa.JPG")
    base = cv2.imread(src)
    h, w = base.shape[:2]
    crop = cv2.resize(base[int(h * 0.34):int(h * 0.72), int(w * 0.31):int(w * 0.64)], (size, size))
    # Mavi parıltıyı temizle & sıcak kestane-bakır tonuna çek
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    b, g, r = cv2.split(crop)
    blue_art = (hsv[:, :, 0] >= 96) & (hsv[:, :, 0] <= 145) & (b.astype(int) > r.astype(int) + 15)
    if np.any(blue_art):
        crop = cv2.inpaint(crop, cv2.dilate(blue_art.astype(np.uint8) * 255, np.ones((9, 9), np.uint8)), 7, cv2.INPAINT_TELEA)

    body = (crop.astype(np.float32) * np.array([0.82, 0.88, 0.92])).clip(0, 255).astype(np.uint8)
    # Karakteristik beyaz/krem sırt beneği (Lone Star)
    spot = np.zeros((size, size), dtype=np.float32)
    cv2.ellipse(spot, (256, 224), (42, 34), 0, 0, 360, 1.0, -1)
    spot = cv2.GaussianBlur(spot, (21, 21), 7.0)[:, :, None]
    white = np.full_like(body, (218, 232, 240), dtype=np.float32)
    out = (body.astype(np.float32) * (1.0 - spot * 0.9) + white * (spot * 0.9)).astype(np.uint8)

    Image.fromarray(cv2.cvtColor(out, cv2.COLOR_BGR2RGB)).save(os.path.join(BODY_DIR, f"{out_id}_albedo.jpg"), quality=92)
    Image.fromarray(make_normal_map(out, strength=2.4)).save(os.path.join(BODY_DIR, f"{out_id}_normal.jpg"), quality=90)
    print(f"[OK] Gövde dokusu + normal map: {out_id}")


def make_spider_and_mite_textures():
    """Kurt örümceği (Lycosidae) tüylü sırt şeritleri & Kırmızı Akar kadife dokusu."""
    size = 512
    rng = np.random.default_rng(314)

    # 1) Kurt Örümceği (koyu gri-kahve + merkezde açık krem-altın boyuna şerit + kıllar)
    sp = np.zeros((size, size, 3), dtype=np.float32)
    sp[:, :, 0] = 68; sp[:, :, 1] = 58; sp[:, :, 2] = 44  # RGB toprak kahve
    noise = rng.normal(0, 12, (size, size, 3))
    sp = np.clip(sp + noise, 18, 220)
    # Orta açık şerit ve koyu yan bantlar
    for x in range(size):
        d = abs(x - 256) / 256.0
        if d < 0.14:
            sp[:, x, :] = np.clip(sp[:, x, :] + np.array([72, 66, 48]) * (1 - d / 0.14), 0, 235)
        elif d < 0.36:
            sp[:, x, :] = np.clip(sp[:, x, :] * 0.62, 0, 235)
        elif d < 0.52:
            sp[:, x, :] = np.clip(sp[:, x, :] + np.array([34, 30, 22]), 0, 235)
    # İnce örümcek tüyü çizgileri
    sp_u8 = sp.astype(np.uint8)
    for _ in range(900):
        px, py = int(rng.integers(0, size)), int(rng.integers(0, size))
        cv2.line(sp_u8, (px, py), (px + int(rng.integers(-5, 6)), py + int(rng.integers(4, 14))), (42, 36, 28), 1)
    Image.fromarray(sp_u8).save(os.path.join(BODY_DIR, "garden_spider_albedo.jpg"), quality=90)
    Image.fromarray(make_normal_map(cv2.cvtColor(sp_u8, cv2.COLOR_RGB2BGR), strength=2.0)).save(
        os.path.join(BODY_DIR, "garden_spider_normal.jpg"), quality=88
    )

    # 2) Kırmızı Kadife Akar (parlak kadifemsi kızıl + hafif kıvrımlar)
    mt = np.zeros((size, size, 3), dtype=np.float32)
    mt[:, :, 0] = 205; mt[:, :, 1] = 26; mt[:, :, 2] = 20  # RGB kadife kırmızı
    n2 = rng.normal(0, 14, (size, size, 3))
    mt = np.clip(mt + n2, 10, 248).astype(np.uint8)
    for cy in (160, 250, 340):
        cv2.ellipse(mt, (256, cy), (180, 26), 0, 10, 170, (148, 16, 12), 8)
    mt = cv2.GaussianBlur(mt, (9, 9), 3)
    Image.fromarray(mt).save(os.path.join(BODY_DIR, "velvet_mite_albedo.jpg"), quality=90)
    Image.fromarray(make_normal_map(cv2.cvtColor(mt, cv2.COLOR_RGB2BGR), strength=2.2)).save(
        os.path.join(BODY_DIR, "velvet_mite_normal.jpg"), quality=88
    )
    print("[OK] Örümcek & Akar doku + normal haritaları hazır.")


def main():
    # Hyalomma marginatum: merkezdeki koyu parlak oval idiosoma
    extract_oval_body_from_photo(
        os.path.join(KENELER_SAMPLES, "Hyalomma marginatum.JPG"),
        "hyalomma_marginatum",
        (0.38, 0.25, 0.62, 0.75),
    )
    # Ixodes ricinus dişi: krem-sarı şişkin gövde + üstte koyu kırmızı scutum
    extract_oval_body_from_photo(
        os.path.join(KENELER_SAMPLES, "Ixodes ricinus dişi.JPG"),
        "ixodes_ricinus_female",
        (0.18, 0.17, 0.72, 0.85),
    )
    # Rhipicephalus bursa: parlak kızıl-kahve gövde
    extract_oval_body_from_photo(
        os.path.join(KENELER_SAMPLES, "Rhipicephalus bursa.JPG"),
        "rhipicephalus_bursa",
        (0.31, 0.34, 0.63, 0.71),
    )
    # Ixodes nimf (küçük parlak kahverengi)
    extract_oval_body_from_photo(
        os.path.join(KENELER_SAMPLES, "Rhipicephalus bursa.JPG"),
        "ixodes_nymph",
        (0.32, 0.35, 0.62, 0.70),
    )
    make_dermacentor_ornate_texture("dermacentor_adult")
    make_amblyomma_lonestar_texture("amblyomma_adult")
    make_spider_and_mite_textures()
    print("\nTüm 3B anatomik gövde dokuları hazırlandı!")


if __name__ == "__main__":
    main()
