#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
KeneLazer 3D Optik Kamera & Gerçek AI Simülatör Sunucusu (server.py)

- /                          : 3D WebGL Optik Kafa + Saha Simülatörü
- /drone                     : Kene avlayan drone simülasyonu (drone_service.py)
- /api/model-info            : Yüklü ResNet18 4-sınıf + Cins model bilgileri
- /api/specimens             : Gerçek kene/akar/böcek sprite kataloğu
- /api/analyze-crop          : 3D HQ Koaksiyel Yakın Kameradan gelen gerçek kırpıntıyı
                               PyTorch ResNet18 modeliyle analiz eder
- /api/upload-specimen       : Kullanıcının yüklediği gerçek fotoğrafı temiz sprite yapıp
                               simülasyona canlı ekler
"""

import os
import json
import re
import threading
import uuid
import base64
from typing import Dict, List, Optional

import numpy as np
import cv2
from PIL import Image

from fastapi import FastAPI, UploadFile, File, Form
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from model_service import load_models, get_model_info, analyze_crop_bytes
from prepare_specimens import cutout_natural_photo, cutout_dark_field
import photo_model
import drone_service

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
SPECIMENS_DIR = os.path.join(STATIC_DIR, "specimens")
CUSTOM_DIR = os.path.join(SPECIMENS_DIR, "custom")
CATALOG_PATH = os.path.join(SPECIMENS_DIR, "catalog.json")
CUSTOM_CATALOG_PATH = os.path.join(CUSTOM_DIR, "custom.json")   # fotoğraftan yapılan 3B canlılar
_custom_lock = threading.Lock()

os.makedirs(CUSTOM_DIR, exist_ok=True)

app = FastAPI(title="KeneLazer 3D Optik Simülatör", version="1.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.include_router(drone_service.router)


@app.on_event("startup")
async def _startup():
    load_models()


@app.get("/", response_class=FileResponse)
async def index():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.get("/drone", response_class=FileResponse)
async def drone_page():
    return FileResponse(os.path.join(STATIC_DIR, "drone.html"))


@app.get("/api/model-info")
async def model_info():
    return JSONResponse(get_model_info())


@app.get("/api/specimens")
async def list_specimens():
    items = []
    if os.path.exists(CATALOG_PATH):
        with open(CATALOG_PATH, "r", encoding="utf-8") as f:
            items = json.load(f)
    return JSONResponse({"specimens": items + _read_custom()})


def _read_custom() -> list:
    if not os.path.exists(CUSTOM_CATALOG_PATH):
        return []
    with open(CUSTOM_CATALOG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def _write_custom(items: list) -> None:
    tmp = CUSTOM_CATALOG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
    os.replace(tmp, CUSTOM_CATALOG_PATH)


def _tick_pulses(size_mm: float) -> int:
    return min(26, int(max(1, round((size_mm / 3.5) ** 2.2 * 4))))


class PhotoModelRequest(BaseModel):
    image_b64: str
    points: Dict[str, List[float]]            # mouth, tail, edge, (leg) · görsel pikseli
    kind: str = "tick"                        # tick | mite | spider | ant | beetle
    neck: Optional[float] = None
    widths: Optional[List[float]] = None
    colors_only: bool = False
    thickness: float = 0.2
    name: str = ""
    size_mm: float = 4.8
    save: bool = False


KINDS = {"tick": "tick", "mite": "mite", "spider": "insect", "ant": "insect", "beetle": "insect"}


@app.post("/api/photo-model")
def photo_model_endpoint(req: PhotoModelRequest):
    """İşaretlenmiş fotoğraftan 3B model verisi üretir; save=true ise kataloğa ekler."""
    if req.kind not in KINDS:
        return JSONResponse({"status": "error", "error": "Bu tür için iskelet yok."}, status_code=400)
    try:
        raw = base64.b64decode(req.image_b64.split(",", 1)[-1])
        img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            raise photo_model.PhotoModelError("Görsel okunamadı. JPG veya PNG dosyası seç.")
        if not {"mouth", "tail", "edge"} <= set(req.points):
            raise photo_model.PhotoModelError("Ağız ucu, arka uç ve gövde kenarı işaretlenmeli.")
        m = photo_model.build(img, req.points, req.kind, req.neck, req.widths)
    except photo_model.PhotoModelError as e:
        return JSONResponse({"status": "error", "error": str(e)}, status_code=400)
    except (ValueError, IndexError, cv2.error):
        return JSONResponse({"status": "error", "error": "Fotoğraf işlenemedi. Noktaları yeniden işaretle."}, status_code=400)

    model = {
        "kind": req.kind, "outline": m["outline"], "legColor": m["legColor"], "palette": m["palette"],
        "colorsOnly": req.colors_only, "thickness": float(np.clip(req.thickness, 0, 1)),
    }
    out = {"status": "success", "neck": m["neck"], "widths": m["widths"], "handles": photo_model.HANDLE_T}
    jpgs = {k: photo_model.to_jpeg(m[k]) for k in ("top", "detail")}
    if not req.save:
        for k, b in jpgs.items():
            model[k] = "data:image/jpeg;base64," + base64.b64encode(b).decode("ascii")
        return JSONResponse({**out, "model": model})

    cid = f"custom_{uuid.uuid4().hex[:10]}"
    jpgs["thumb"] = photo_model.to_jpeg(m["thumb"])
    for k, b in jpgs.items():
        with open(os.path.join(CUSTOM_DIR, f"{cid}_{k}.jpg"), "wb") as f:
            f.write(b)
    for k in ("top", "detail"):
        model[k] = f"/static/specimens/custom/{cid}_{k}.jpg"
    size = float(np.clip(req.size_mm, 0.5, 30))
    is_tick = req.kind == "tick"
    spec = {
        "id": cid,
        "name": req.name.strip()[:60] or "Kendi örneğim",
        "subtitle": "Kendi fotoğrafından 3B",
        "category": KINDS[req.kind],
        "expected_label": "KENE" if is_tick else ("MİTE" if req.kind == "mite" else "KENE DEĞİL"),
        "genus": "Özel",
        "size_mm": round(size, 1),
        "speed_mm_s": 6.5 if is_tick else 9.0,
        "pulses_required": _tick_pulses(size) if is_tick else 0,
        "sprite_url": f"/static/specimens/custom/{cid}_thumb.jpg",
        "source_note": "Kullanıcı fotoğrafı",
        "default_enabled": True,
        "model": model,
    }
    with _custom_lock:
        _write_custom(_read_custom() + [spec])
    return JSONResponse({**out, "specimen": spec})


@app.delete("/api/custom-specimen/{cid}")
def delete_custom_specimen(cid: str):
    """Fotoğraftan yapılmış bir canlıyı ve dosyalarını siler."""
    if not re.fullmatch(r"custom_[0-9a-f]{10}", cid):
        return JSONResponse({"status": "error", "error": "Geçersiz kimlik."}, status_code=400)
    with _custom_lock:
        items = _read_custom()
        kept = [i for i in items if i["id"] != cid]
        if len(kept) == len(items):
            return JSONResponse({"status": "error", "error": "Bu örnek bulunamadı."}, status_code=404)
        _write_custom(kept)
    for k in ("top", "detail", "thumb"):
        path = os.path.join(CUSTOM_DIR, f"{cid}_{k}.jpg")
        if os.path.exists(path):
            os.remove(path)
    return JSONResponse({"status": "success"})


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
    pulses = _tick_pulses(size_mm) if is_tick else 0
    spec = {
        "id": f"custom_{uid}",
        "name": name.strip() or "Özel Örnek",
        "subtitle": f"Kullanıcı Görseli · ~{size_mm:.1f} mm",
        "category": category,
        "expected_label": "KENE" if is_tick else ("MİTE" if category == "mite" else "KENE DEĞİL"),
        "genus": "Özel",
        "size_mm": float(size_mm),
        "speed_mm_s": 6.5 if is_tick else 9.0,
        "pulses_required": pulses,
        "sprite_url": f"/static/specimens/custom/{fname}",
        "source_note": f"Kullanıcı yüklemesi ({file.filename})",
        "default_enabled": True,
    }
    return JSONResponse({"status": "success", "specimen": spec})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8050)
