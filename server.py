#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
KeneLazer 3D Optik Kamera & Gerçek AI Simülatör Sunucusu (server.py)

- /                          : 3D WebGL Optik Kafa + Saha Simülatörü
- /api/model-info            : Yüklü ResNet18 4-sınıf + Cins model bilgileri
- /api/specimens             : Gerçek kene/akar/böcek sprite kataloğu
- /api/analyze-crop          : 3D HQ Koaksiyel Yakın Kameradan gelen gerçek kırpıntıyı
                               PyTorch ResNet18 modeliyle analiz eder
- /api/upload-specimen       : Kullanıcının yüklediği gerçek fotoğrafı temiz sprite yapıp
                               simülasyona canlı ekler
"""

import os
import json
import uuid
import base64
from typing import Optional

import numpy as np
import cv2
from PIL import Image

from fastapi import FastAPI, UploadFile, File, Form
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from model_service import load_models, get_model_info, analyze_crop_bytes
from prepare_specimens import cutout_natural_photo, cutout_dark_field

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
SPECIMENS_DIR = os.path.join(STATIC_DIR, "specimens")
CUSTOM_DIR = os.path.join(SPECIMENS_DIR, "custom")
CATALOG_PATH = os.path.join(SPECIMENS_DIR, "catalog.json")

os.makedirs(CUSTOM_DIR, exist_ok=True)

app = FastAPI(title="KeneLazer 3D Optik Simülatör", version="1.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.on_event("startup")
async def _startup():
    load_models()


@app.get("/", response_class=FileResponse)
async def index():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.get("/api/model-info")
async def model_info():
    return JSONResponse(get_model_info())


@app.get("/api/specimens")
async def list_specimens():
    if not os.path.exists(CATALOG_PATH):
        return JSONResponse({"specimens": []})
    with open(CATALOG_PATH, "r", encoding="utf-8") as f:
        items = json.load(f)
    return JSONResponse({"specimens": items})


class CropRequest(BaseModel):
    image_b64: str
    t_high: Optional[float] = None
    include_visuals: bool = True


@app.post("/api/analyze-crop")
async def analyze_crop(req: CropRequest):
    raw_b64 = req.image_b64
    if "," in raw_b64:
        raw_b64 = raw_b64.split(",", 1)[1]
    try:
        image_bytes = base64.b64decode(raw_b64)
    except Exception:
        return JSONResponse({"status": "error", "error": "Base64 görsel çözümlenemedi."}, status_code=400)

    res = analyze_crop_bytes(
        image_bytes,
        t_high_override=req.t_high,
        include_visuals=req.include_visuals,
    )
    return JSONResponse(res)


@app.post("/api/upload-specimen")
async def upload_specimen(
    file: UploadFile = File(...),
    name: str = Form("Özel Örnek"),
    category: str = Form("tick"),
    size_mm: float = Form(4.5),
):
    contents = await file.read()
    nparr = np.frombuffer(contents, np.uint8)
    img_bgr = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img_bgr is None:
        return JSONResponse({"status": "error", "error": "Görsel okunamadı."}, status_code=400)

    # Koyu arka plan mı doğal arka plan mı otomatik tespit et (köşe parlaklığı)
    h, w = img_bgr.shape[:2]
    corners = np.concatenate([
        img_bgr[: max(4, h // 10), : max(4, w // 10)].reshape(-1, 3),
        img_bgr[: max(4, h // 10), -max(4, w // 10):].reshape(-1, 3),
        img_bgr[-max(4, h // 10):, : max(4, w // 10)].reshape(-1, 3),
        img_bgr[-max(4, h // 10):, -max(4, w // 10):].reshape(-1, 3),
    ], axis=0)
    mean_corner = float(np.mean(corners))
    if mean_corner < 42.0:
        rgba = cutout_dark_field(img_bgr, size=512)
    else:
        rgba = cutout_natural_photo(img_bgr, size=512)

    uid = uuid.uuid4().hex[:10]
    fname = f"custom_{uid}.png"
    out_path = os.path.join(CUSTOM_DIR, fname)
    Image.fromarray(rgba, mode="RGBA").save(out_path)

    is_tick = category == "tick"
    pulses = int(max(1, round((size_mm / 3.5) ** 2.2 * 4))) if is_tick else 0
    spec = {
        "id": f"custom_{uid}",
        "name": name.strip() or "Özel Örnek",
        "subtitle": f"Kullanıcı Görseli · ~{size_mm:.1f} mm",
        "category": category,
        "expected_label": "KENE" if is_tick else ("MİTE" if category == "mite" else "KENE DEĞİL"),
        "genus": "Özel",
        "size_mm": float(size_mm),
        "speed_mm_s": 6.5 if is_tick else 9.0,
        "pulses_required": min(26, pulses),
        "sprite_url": f"/static/specimens/custom/{fname}",
        "source_note": f"Kullanıcı yüklemesi ({file.filename})",
        "default_enabled": True,
    }
    return JSONResponse({"status": "success", "specimen": spec})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8050)
