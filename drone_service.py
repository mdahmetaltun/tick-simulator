#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Drone simülasyonunun yapay zekâ servisi (drone_service.py)

models/drone/ içindeki 10 Aralık 2026 modelini (ResNet18, 4 sınıf) yükler ve
drone kameralarından gelen kırpıntıları toplu sınıflandırır. Sabit cihazın
kullandığı models/tick_detector_model.pt dosyasına dokunmaz.
"""

import base64
import json
import os
import threading
import time
from io import BytesIO
from typing import List

import torch
import torch.nn as nn
import torchvision.models as models
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from PIL import Image
from pydantic import BaseModel, Field

from model_service import BASE_DIR, _val_transform, device

DRONE_MODELS = os.path.join(BASE_DIR, "models", "drone")
CLASSES = ["diger_bocek", "mite", "kene", "alakasiz"]      # eğitimdeki sıra
MAX_CROPS = 12

router = APIRouter(prefix="/api/drone")
_lock = threading.Lock()
_model = None


class CropError(ValueError):
    pass


def _load():
    global _model
    with _lock:
        if _model is None:
            m = models.resnet18(weights=None)
            m.fc = nn.Linear(m.fc.in_features, len(CLASSES))
            m.load_state_dict(torch.load(os.path.join(DRONE_MODELS, "tick_detector_model.pt"), map_location=device, weights_only=True))
            _model = m.to(device).eval()
    return _model


def thresholds() -> dict:
    with open(os.path.join(DRONE_MODELS, "decision_threshold.json"), encoding="utf-8") as f:
        d = json.load(f)
    return {"t_high": float(d["t_high"]), "t_low": float(d["t_low"])}


def _decode(b64: str) -> Image.Image:
    try:
        return Image.open(BytesIO(base64.b64decode(b64.split(",", 1)[-1], validate=True))).convert("RGB")
    except Exception as e:
        raise CropError("Kırpıntı okunamadı.") from e


def classify(images: List[Image.Image]) -> List[List[float]]:
    """Her görüntü için CLASSES sırasında olasılıklar."""
    batch = torch.stack([_val_transform(i) for i in images]).to(device)
    model = _load()
    with torch.no_grad():
        return torch.softmax(model(batch), dim=1).cpu().tolist()


class ClassifyRequest(BaseModel):
    images: List[str] = Field(min_length=1, max_length=MAX_CROPS)


@router.get("/model")
def model_info():
    _load()
    return {"classes": CLASSES, "version": "2026-12-10", "device": str(device), **thresholds()}


@router.post("/classify")
def classify_endpoint(req: ClassifyRequest):
    t0 = time.perf_counter()
    try:
        images = [_decode(b) for b in req.images]
    except CropError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    return {"probs": classify(images), "ms": round((time.perf_counter() - t0) * 1000, 1)}
