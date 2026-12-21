#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
KeneLazer 3D Simülatörü — Gerçek PyTorch ResNet18 Yapay Zekâ Çıkarım Servisi
keneler projesindeki eğitilmiş tick_detector_model.pt (4 sınıf) ve genus_model.pt
modellerini doğrudan yükleyerek simülasyon kamerasından alınan gerçek kırpıntılar
üzerinde canlı sınıflandırma ve morfolojik görüntü işleme yapar.
"""

import os
import time
import json
import base64
from io import BytesIO
from typing import Optional, Dict, Any

import numpy as np
import cv2
from PIL import Image
from skimage.feature import hog

import torch
import torch.nn as nn
import torchvision.transforms as transforms
import torchvision.models as models

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# Önce yerel models/, yoksa kardeş keneler/models/ klasörünü kullan
_LOCAL_MODELS = os.path.join(BASE_DIR, "models")
_SIBLING_KENELER = os.path.abspath(os.path.join(BASE_DIR, "..", "keneler"))
_SIBLING_MODELS = os.path.join(_SIBLING_KENELER, "models")

MODELS_DIR = _LOCAL_MODELS if os.path.exists(os.path.join(_LOCAL_MODELS, "tick_detector_model.pt")) else _SIBLING_MODELS
PYTORCH_MODEL_PATH = os.path.join(MODELS_DIR, "tick_detector_model.pt")
THRESHOLD_PATH = os.path.join(MODELS_DIR, "decision_threshold.json")
GENUS_MODEL_PATH = os.path.join(MODELS_DIR, "genus_model.pt")
GENUS_LABELS_PATH = os.path.join(MODELS_DIR, "genus_labels.json")
TRAINING_STATS_PATH = (
    os.path.join(MODELS_DIR, "training_stats.json")
    if os.path.exists(os.path.join(MODELS_DIR, "training_stats.json"))
    else os.path.join(_SIBLING_KENELER, "logs", "training_stats.json")
)

# train_model.py ile birebir aynı sınıf sırası
CLASS_OTHER_INSECT = 0
CLASS_MITE = 1
CLASS_TICK = 2
CLASS_UNRELATED = 3

MITE_HIGH = 0.60
MITE_LOW = 0.30
MIN_SUSPECT_TICK_PROB = 0.20

device = torch.device(
    "cuda" if torch.cuda.is_available()
    else "mps" if torch.backends.mps.is_available()
    else "cpu"
)

_val_transform = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])

_tick_model: Optional[nn.Module] = None
_genus_model: Optional[nn.Module] = None
_genus_labels: Optional[list] = None
_thresholds_cache: Optional[tuple] = None


def get_decision_thresholds():
    global _thresholds_cache
    if _thresholds_cache is None:
        t_high, t_low = 0.74, 0.0137
        if os.path.exists(THRESHOLD_PATH):
            try:
                with open(THRESHOLD_PATH, "r", encoding="utf-8") as f:
                    data = json.load(f)
                t_high = float(data.get("t_high", t_high))
                t_low = float(data.get("t_low", t_low))
            except Exception:
                pass
        _thresholds_cache = (t_high, t_low)
    return _thresholds_cache


def load_models():
    """Eğitilmiş ResNet18 modellerini belleğe alır ve warmup yapar."""
    global _tick_model, _genus_model, _genus_labels

    if _tick_model is None and os.path.exists(PYTORCH_MODEL_PATH):
        model = models.resnet18(weights=None)
        model.fc = nn.Linear(model.fc.in_features, 4)
        state = torch.load(PYTORCH_MODEL_PATH, map_location=device, weights_only=True)
        model.load_state_dict(state)
        model.to(device)
        model.eval()
        # MPS/CPU warmup
        with torch.no_grad():
            dummy = torch.zeros(1, 3, 224, 224, device=device)
            _ = model(dummy)
        _tick_model = model

    if _genus_model is None and os.path.exists(GENUS_MODEL_PATH) and os.path.exists(GENUS_LABELS_PATH):
        with open(GENUS_LABELS_PATH, "r", encoding="utf-8") as f:
            labels = json.load(f)
        gmodel = models.resnet18(weights=None)
        gmodel.fc = nn.Linear(gmodel.fc.in_features, len(labels))
        gstate = torch.load(GENUS_MODEL_PATH, map_location=device, weights_only=True)
        gmodel.load_state_dict(gstate)
        gmodel.to(device)
        gmodel.eval()
        with torch.no_grad():
            dummy = torch.zeros(1, 3, 224, 224, device=device)
            _ = gmodel(dummy)
        _genus_model = gmodel
        _genus_labels = labels

    return _tick_model, _genus_model, _genus_labels


def get_model_info() -> Dict[str, Any]:
    tick_m, genus_m, genus_lbls = load_models()
    t_high, t_low = get_decision_thresholds()
    stats = {}
    if os.path.exists(TRAINING_STATS_PATH):
        try:
            with open(TRAINING_STATS_PATH, "r", encoding="utf-8") as f:
                raw = json.load(f)
            stats = {
                "test_summary": raw.get("test_summary", {}),
                "manifest_stats": raw.get("manifest_stats", {}),
            }
        except Exception:
            pass
    return {
        "tick_model_loaded": tick_m is not None,
        "genus_model_loaded": genus_m is not None,
        "genus_labels": genus_lbls or [],
        "models_dir": MODELS_DIR,
        "device": str(device),
        "t_high": round(t_high, 4),
        "t_low": round(t_low, 4),
        "architecture": "ResNet18 (4-sınıf + Cins)",
        "training_stats": stats,
    }


def _img_to_b64(img_bgr: np.ndarray, quality: int = 86) -> str:
    _, buf = cv2.imencode(".jpg", img_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    return "data:image/jpeg;base64," + base64.b64encode(buf).decode("utf-8")


def _extract_visuals(img_bgr: np.ndarray) -> Dict[str, Any]:
    # 1. Gri tonlama
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    gray_bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)

    # 2. HOG Özellik Haritası
    gray_128 = cv2.resize(gray, (128, 128))
    _, hog_img = hog(
        gray_128,
        orientations=9,
        pixels_per_cell=(8, 8),
        cells_per_block=(2, 2),
        visualize=True,
    )
    hog_norm = (hog_img - hog_img.min()) / (hog_img.max() - hog_img.min() + 1e-8) * 255.0
    hog_colored = cv2.applyColorMap(hog_norm.astype(np.uint8), cv2.COLORMAP_INFERNO)
    hog_colored = cv2.resize(hog_colored, (img_bgr.shape[1], img_bgr.shape[0]), interpolation=cv2.INTER_LINEAR)

    # 3. Kenar & Morfolojik Kontur Analizi
    _, thresh_otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    thresh_adapt = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 11, 2
    )
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges_canny = cv2.Canny(blurred, 45, 135)
    combined = cv2.bitwise_or(
        edges_canny,
        cv2.bitwise_or(cv2.Canny(thresh_otsu, 50, 150), cv2.Canny(thresh_adapt, 50, 150)),
    )
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    combined = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, kernel)

    contours, _ = cv2.findContours(combined.copy(), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contour_img = img_bgr.copy()
    valid = [c for c in contours if cv2.contourArea(c) > 60]
    aspect_ratio = 1.0
    circularity = 0.0
    if valid:
        largest = max(valid, key=cv2.contourArea)
        cv2.drawContours(contour_img, [largest], -1, (200, 227, 25), 2)
        x, y, w, h = cv2.boundingRect(largest)
        cv2.rectangle(contour_img, (x, y), (x + w, y + h), (109, 79, 255), 2)
        area = cv2.contourArea(largest)
        peri = cv2.arcLength(largest, True)
        if peri > 0:
            circularity = round((4.0 * np.pi * area) / (peri ** 2), 3)
        if h > 0:
            aspect_ratio = round(float(w) / float(h), 2)

    edges_bgr = cv2.cvtColor(combined, cv2.COLOR_GRAY2BGR)
    # KeneLazer camgöbeği tonlu kenar haritası
    edges_tinted = np.zeros_like(edges_bgr)
    edges_tinted[:, :, 0] = (combined * 0.78).astype(np.uint8)
    edges_tinted[:, :, 1] = (combined * 0.90).astype(np.uint8)
    edges_tinted[:, :, 2] = (combined * 0.12).astype(np.uint8)

    return {
        "visualizations": {
            "original_b64": _img_to_b64(img_bgr),
            "grayscale_b64": _img_to_b64(gray_bgr),
            "hog_b64": _img_to_b64(hog_colored),
            "edges_b64": _img_to_b64(edges_tinted),
            "contour_b64": _img_to_b64(contour_img),
        },
        "morphology": {
            "contour_count": len(valid),
            "aspect_ratio": aspect_ratio,
            "circularity": circularity,
            "edge_density": round(float(np.mean(combined > 0)), 4),
        },
    }


def analyze_crop_bytes(
    image_bytes: bytes,
    t_high_override: Optional[float] = None,
    include_visuals: bool = True,
) -> Dict[str, Any]:
    """
    3B Koaksiyel Yakın Kameradan (HQ + 50 mm) gelen ham JPEG/PNG kırpıntısını
    gerçek ResNet18 4-sınıf + Cins modelleriyle sınıflandırır.
    """
    t0 = time.perf_counter()
    nparr = np.frombuffer(image_bytes, np.uint8)
    img_bgr = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img_bgr is None:
        return {"status": "error", "error": "Görüntü kırpıntısı çözümlenemedi."}

    tick_model, genus_model, genus_labels = load_models()
    if tick_model is None:
        return {
            "status": "error",
            "error": f"ResNet18 modeli bulunamadı ({PYTORCH_MODEL_PATH}).",
        }

    img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
    pil_img = Image.fromarray(img_rgb)
    tensor = _val_transform(pil_img).unsqueeze(0).to(device)

    t_inf0 = time.perf_counter()
    with torch.no_grad():
        logits = tick_model(tensor)
        probs = torch.softmax(logits, dim=1)[0]
        other_prob = float(probs[CLASS_OTHER_INSECT].item())
        mite_prob = float(probs[CLASS_MITE].item())
        tick_prob = float(probs[CLASS_TICK].item())
        unrelated_prob = float(probs[CLASS_UNRELATED].item())

    t_high_default, t_low = get_decision_thresholds()
    t_high = float(t_high_override) if t_high_override is not None else t_high_default
    t_low_eff = max(t_low, MIN_SUSPECT_TICK_PROB)
    mite_top = mite_prob >= max(other_prob, unrelated_prob, tick_prob)
    not_tick_type = "böcek" if other_prob >= unrelated_prob else "alakasız"

    should_fire = False
    if tick_prob >= t_high:
        label = "KENE"
        badge_color = "danger"
        confidence = round(tick_prob * 100.0, 1)
        should_fire = True
        msg = f"KENE DOĞRULANDI (%{confidence:.1f}) · 445 nm lazer atışı onaylandı."
    elif mite_top and mite_prob >= MITE_HIGH:
        label = "MİTE"
        badge_color = "warning"
        confidence = round(mite_prob * 100.0, 1)
        msg = f"AKAR (MİTE) tespit edildi (%{confidence:.1f}) · Ateş engellendi."
    elif tick_prob >= t_low_eff:
        label = "ŞÜPHELİ"
        badge_color = "warning"
        confidence = round(tick_prob * 100.0, 1)
        msg = f"ŞÜPHELİ hedef (%{confidence:.1f} kene) · Eşik altı, ateş yok."
    elif mite_prob >= MITE_LOW:
        label = "MİTE ŞÜPHELİ"
        badge_color = "warning"
        confidence = round(mite_prob * 100.0, 1)
        msg = f"Akar şüphesi (%{confidence:.1f}) · Hedef dışı, ateş yok."
    else:
        label = "KENE DEĞİL"
        badge_color = "success"
        confidence = round((1.0 - tick_prob) * 100.0, 1)
        if not_tick_type == "böcek":
            msg = f"HEDEF DIŞI BÖCEK/ÖRÜMCEK (%{other_prob * 100:.1f}) · Korundu."
        else:
            msg = f"ALAKASIZ / CANSIZ NESNE (%{unrelated_prob * 100:.1f}) · Ateş yok."

    genus_guess = None
    genus_conf = 0.0
    if label == "KENE" and genus_model is not None and genus_labels:
        with torch.no_grad():
            g_out = genus_model(tensor)
            g_probs = torch.softmax(g_out, dim=1)[0]
            g_idx = int(torch.argmax(g_probs).item())
            g_prob = float(g_probs[g_idx].item())
        g_lbl = genus_labels[g_idx] if g_idx < len(genus_labels) else "Belirsiz"
        genus_conf = round(g_prob * 100.0, 1)
        genus_guess = "Belirsiz" if (g_prob < 0.55 or g_lbl in ("Diğer", "Belirsiz")) else g_lbl

    inference_ms = round((time.perf_counter() - t_inf0) * 1000.0, 2)

    result: Dict[str, Any] = {
        "status": "success",
        "inference_ms": inference_ms,
        "total_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "device": str(device),
        "threshold_used": round(t_high, 4),
        "should_fire": should_fire,
        "diagnosis": {
            "label": label,
            "badge_color": badge_color,
            "confidence": confidence,
            "message": msg,
            "genus": genus_guess,
            "genus_confidence": genus_conf,
            "class_probabilities": {
                "kene": round(tick_prob * 100.0, 1),
                "mite": round(mite_prob * 100.0, 1),
                "diger_bocek": round(other_prob * 100.0, 1),
                "alakasiz": round(unrelated_prob * 100.0, 1),
            },
        },
    }

    if include_visuals:
        vis = _extract_visuals(img_bgr)
        result["visualizations"] = vis["visualizations"]
        result["morphology"] = vis["morphology"]

    return result
