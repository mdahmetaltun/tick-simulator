import base64
import hashlib
import os
import sys
from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import server  # noqa: E402

client = TestClient(server.app)


def b64(img):
    f = BytesIO()
    img.save(f, "JPEG", quality=92)
    return base64.b64encode(f.getvalue()).decode()


def test_model_and_thresholds():
    r = client.get("/api/drone/model").json()
    assert r["classes"][2] == "kene"
    assert 0.976 < r["t_high"] < 0.977


def test_batch_returns_one_distribution_per_image():
    imgs = [b64(Image.new("RGB", (224, 224), c)) for c in ("green", "white", "brown")]
    probs = client.post("/api/drone/classify", json={"images": imgs}).json()["probs"]
    assert len(probs) == 3
    assert all(abs(sum(p) - 1) < 1e-4 for p in probs)
    assert all(p[2] < 0.05 for p in probs)      # düz renk kene değildir


def test_bad_input_is_refused():
    assert client.post("/api/drone/classify", json={"images": ["bozuk!"]}).status_code == 400
    assert client.post("/api/drone/classify", json={"images": []}).status_code == 422
    assert client.post("/api/drone/classify", json={"images": ["a"] * 13}).status_code == 422


def test_pages():
    assert "KeneLazer Drone" in client.get("/drone").text
    assert 'href="/drone"' in client.get("/").text


def test_existing_models_are_unchanged():
    """Ahmet'in kararı: eldeki model sürümleri korunur, yeni eğitim ayrı dosya olur."""
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for name, want in {
        "models/drone/tick_detector_model.pt": "1b796a266387e1bd81a0450aa6ef24a21924153b031c5f26d9775e0767b6a401",
        "models/tick_detector_model.pt": "e52f5bffcc1b36bd20fa51541ca82b16c38ab6385a0f265400bb02d50da671fa",
    }.items():
        with open(os.path.join(root, name), "rb") as f:
            assert hashlib.sha256(f.read()).hexdigest() == want, name


def test_unknown_model_is_refused():
    r = client.post("/api/drone/classify", json={"images": [b64(Image.new("RGB", (224, 224)))], "model": "yok"})
    assert r.status_code == 400
