#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Poly Haven CC0 2K Photoscanned PBR Dokular + HDRI Ortam Haritaları + Three.js
Post-Processing / RGBELoader İndirici (download_pbr_assets.py)
"""

import os
import json
import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PBR_DIR = os.path.join(BASE_DIR, "static", "pbr")
HDRI_DIR = os.path.join(BASE_DIR, "static", "hdri")
VENDOR_DIR = os.path.join(BASE_DIR, "static", "vendor")

os.makedirs(PBR_DIR, exist_ok=True)
os.makedirs(HDRI_DIR, exist_ok=True)
os.makedirs(VENDOR_DIR, exist_ok=True)

HEADERS = {"User-Agent": "KeneLazerSimulator/2.0 (research/education)"}


def download_file(url: str, dst: str) -> bool:
    if os.path.exists(dst) and os.path.getsize(dst) > 1000:
        print(f"[CACHE] {os.path.relpath(dst, BASE_DIR)}")
        return True
    try:
        r = requests.get(url, headers=HEADERS, timeout=45, stream=True)
        if r.status_code != 200:
            print(f"[FAIL {r.status_code}] {url}")
            return False
        with open(dst, "wb") as f:
            for chunk in r.iter_content(chunk_size=65536):
                if chunk:
                    f.write(chunk)
        print(f"[OK] {os.path.relpath(dst, BASE_DIR)} ({os.path.getsize(dst) // 1024} KB)")
        return True
    except Exception as e:
        print(f"[ERR] {url}: {e}")
        return False


def fetch_polyhaven_texture(asset_id: str, local_prefix: str, res: str = "2k"):
    """Poly Haven API'den Diffuse + NormalGL + Roughness (+ AO varsa) indirir."""
    api_url = f"https://api.polyhaven.com/files/{asset_id}"
    r = requests.get(api_url, headers=HEADERS, timeout=20)
    if r.status_code != 200:
        print(f"[WARN] Poly Haven texture bulunamadı: {asset_id}")
        return False
    data = r.json()

    # Map isimleri: Diffuse, nor_gl, Rough (veya arm)
    targets = {
        "diff": ("Diffuse", ["jpg", "png"]),
        "nor": ("nor_gl", ["jpg", "png"]),
        "rough": ("Rough", ["jpg", "png"]),
        "ao": ("AO", ["jpg", "png"]),
    }
    ok_any = False
    for short, (ph_key, exts) in targets.items():
        node = data.get(ph_key, {}).get(res, {})
        if not node and res == "2k":
            node = data.get(ph_key, {}).get("1k", {})
        url = None
        ext_used = "jpg"
        for ext in exts:
            if ext in node and "url" in node[ext]:
                url = node[ext]["url"]
                ext_used = ext
                break
        if url:
            dst = os.path.join(PBR_DIR, f"{local_prefix}_{short}.{ext_used}")
            if download_file(url, dst):
                ok_any = True
    return ok_any


def fetch_polyhaven_hdri(asset_id: str, local_name: str, res: str = "2k"):
    """Poly Haven API'den gerçek 2K .hdr ortam haritası indirir."""
    api_url = f"https://api.polyhaven.com/files/{asset_id}"
    r = requests.get(api_url, headers=HEADERS, timeout=20)
    if r.status_code != 200:
        print(f"[WARN] Poly Haven HDRI bulunamadı: {asset_id}")
        return False
    data = r.json()
    hdr_node = data.get("hdri", {}).get(res, {}).get("hdr") or data.get("hdri", {}).get("1k", {}).get("hdr")
    if not hdr_node or "url" not in hdr_node:
        print(f"[WARN] HDRI URL eksik: {asset_id}")
        return False
    dst = os.path.join(HDRI_DIR, f"{local_name}.hdr")
    return download_file(hdr_node["url"], dst)


def download_three_addons():
    """Three.js 0.168.0 RGBELoader + Post-Processing modüllerini yerel static/vendor/ içine indirir."""
    base = "https://cdn.jsdelivr.net/npm/three@0.168.0/examples/jsm"
    files = {
        "RGBELoader.js": f"{base}/loaders/RGBELoader.js",
        "EffectComposer.js": f"{base}/postprocessing/EffectComposer.js",
        "Pass.js": f"{base}/postprocessing/Pass.js",
        "RenderPass.js": f"{base}/postprocessing/RenderPass.js",
        "ShaderPass.js": f"{base}/postprocessing/ShaderPass.js",
        "UnrealBloomPass.js": f"{base}/postprocessing/UnrealBloomPass.js",
        "OutputPass.js": f"{base}/postprocessing/OutputPass.js",
        "MaskPass.js": f"{base}/postprocessing/MaskPass.js",
        "CopyShader.js": f"{base}/shaders/CopyShader.js",
        "LuminosityHighPassShader.js": f"{base}/shaders/LuminosityHighPassShader.js",
        "OutputShader.js": f"{base}/shaders/OutputShader.js",
    }

    for fname, url in files.items():
        dst = os.path.join(VENDOR_DIR, fname)
        r = requests.get(url, headers=HEADERS, timeout=25)
        if r.status_code != 200:
            print(f"[FAIL {r.status_code}] {fname}")
            continue
        text = r.text
        # Tüm göreli/paket importlarını yerel ./ dosya adlarına çevir
        text = text.replace("from 'three'", "from './three.module.min.js'")
        text = text.replace('from "three"', 'from "./three.module.min.js"')
        text = text.replace("from '../shaders/", "from './")
        text = text.replace('from "../shaders/', 'from "./')
        text = text.replace("from './Pass.js'", "from './Pass.js'")
        text = text.replace("from '../postprocessing/", "from './")
        with open(dst, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"[OK] static/vendor/{fname}")


def main():
    print("=== 1) Three.js HDRI + Post-Processing modülleri ===")
    download_three_addons()

    print("\n=== 2) Poly Haven 2K CC0 PBR Dokular ===")
    # Çayır / otlu toprak zemin
    if not fetch_polyhaven_texture("forrest_ground_01", "meadow_soil", "2k"):
        fetch_polyhaven_texture("brown_mud_leaves_01", "meadow_soil", "2k")
    # Kuru yapraklı çalılık tabanı
    fetch_polyhaven_texture("leaves_forest_ground", "forest_leaves", "2k")
    # Gerçek dokuma keten / kanvas hedef mat örtüsü
    if not fetch_polyhaven_texture("rough_linen", "canvas_mat", "2k"):
        fetch_polyhaven_texture("fabric_pattern_07", "canvas_mat", "2k")
    # Fırçalanmış metal (kazık / optik gövde)
    fetch_polyhaven_texture("metal_plate", "brushed_metal", "1k")

    print("\n=== 3) Poly Haven 2K CC0 Outdoor Meadow HDRI Gökyüzleri ===")
    # Gündüz güneşli çayır
    fetch_polyhaven_hdri("meadow_2", "meadow_day", "2k")
    # Bulutlu yumuşak ışık
    fetch_polyhaven_hdri("kloofendal_48d_partly_cloudy_puresky", "meadow_cloudy", "2k")
    # Alacakaranlık / gün batımı (hd-model-genel.jpg atmosferi!)
    fetch_polyhaven_hdri("kloppenheim_02_puresky", "meadow_dusk", "2k")

    print("\n=== TAMAMLANDI ===")


if __name__ == "__main__":
    main()
