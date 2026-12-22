#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Kırıntılı toprak dokusu üretir (build_soil_texture.py)

Binlerce toprak kırıntısı, taş ve lif bir yükseklik haritasına tek tek "dökülür";
renk, normal, AO ve pürüzlülük bu yükseklikten hesaplandığı için birbirini tutar.
Doku kenarları kusursuz döşenir. Çıktı: static/pbr/soil_crumb_{diff,nor,arm}.jpg
(arm: R = AO, G = pürüzlülük, B = yükseklik). Bir döşeme ≈ 0,45 m.
"""
import os

import cv2
import numpy as np

N = 2048
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "pbr")
rng = np.random.default_rng(20261223)


def tile_noise(beta, lo=1):
    """Döşenebilir 1/f^beta gürültüsü, 0 ortalama ve birim sapma."""
    f = np.fft.fftfreq(N) * N
    r = np.hypot(*np.meshgrid(f, f))
    amp = np.where(r >= lo, np.maximum(r, 1) ** (-beta), 0)
    x = np.fft.ifft2(np.fft.fft2(rng.standard_normal((N, N))) * amp).real
    return ((x - x.mean()) / x.std()).astype(np.float32)


def blur(a, s):
    p = int(s * 4) + 1
    return cv2.GaussianBlur(np.pad(a, p, mode="wrap"), (0, 0), s)[p:-p, p:-p]


def main():
    height = tile_noise(1.7) * 7.0 + tile_noise(1.0, 20) * 1.6
    base = np.array([112, 84, 59], np.float32)                      # nemli kahverengi toprak
    m = tile_noise(1.5)[..., None]
    color = base + m * np.array([10, 9, 8], np.float32) + tile_noise(0.6, 60)[..., None] * 7
    rough = np.full((N, N), 0.93, np.float32)
    wob = tile_noise(1.2, 12)

    # (adet, en küçük, en büyük yarıçap px): iriden inceye
    for count, r0, r1 in [(70, 26, 52), (900, 11, 26), (9000, 5, 11), (52000, 2.0, 5)]:
        rs = r0 * (r1 / r0) ** (rng.random(count) ** 1.7)
        cx, cy = rng.random(count) * N, rng.random(count) * N
        ang, asp = rng.random(count) * np.pi, 0.62 + rng.random(count) * 0.36
        kind, tone = rng.random(count), rng.normal(0, 1, count)
        for i in range(count):
            r = rs[i]
            R = int(r * 1.35) + 2
            ix, iy = int(cx[i]), int(cy[i])
            g = np.arange(-R, R + 1)
            xs, ys = (ix + g) % N, (iy + g) % N
            dx, dy = np.meshgrid(g - (cx[i] - ix), g - (cy[i] - iy))
            c, s = np.cos(ang[i]), np.sin(ang[i])
            u, v = (dx * c + dy * s) / r, (-dx * s + dy * c) / (r * asp[i])
            sel = np.ix_(ys, xs)
            stone = kind[i] < 0.055
            d2 = u * u + v * v + wob[sel] * (0.05 if stone else 0.16)      # kırıntı kenarı düzensiz
            inside = d2 < 1
            if not inside.any():
                continue
            dome = np.sqrt(np.clip(1 - d2, 0, 1))
            z = height[iy % N, ix % N] - r * 0.30 + dome * r * (0.72 if stone else 0.80) + wob[sel] * r * (0.02 if stone else 0.09)
            top = inside & (z > height[sel])
            if not top.any():
                continue
            hs = height[sel]; hs[top] = z[top]; height[sel] = hs
            if stone:
                col = np.array([148, 138, 122]) + tone[i] * np.array([20, 18, 17])
            elif kind[i] > 0.965:
                col = np.array([62, 45, 32]) + tone[i] * 8              # çürümüş organik parça
            else:
                col = base * 1.04 + tone[i] * np.array([15, 13, 11])
            cs = color[sel]; cs[top] = col + (wob[sel][top] * 5)[:, None]; color[sel] = cs
            rs_ = rough[sel]; rs_[top] = 0.72 if stone else 0.95; rough[sel] = rs_

    # Kök ve saman lifleri
    for _ in range(420):
        L, a = rng.uniform(40, 190), rng.random() * 2 * np.pi
        n = 26
        t = np.linspace(0, 1, n)
        bend = rng.normal(0, 0.9)
        x = rng.random() * N + np.cumsum(np.cos(a + bend * t)) * L / n
        y = rng.random() * N + np.cumsum(np.sin(a + bend * t)) * L / n
        layer = np.zeros((N, N), np.uint8)
        x0, y0 = int(x.min()) - 6, int(y.min()) - 6
        w, h = int(x.max()) - x0 + 8, int(y.max()) - y0 + 8
        patch = np.zeros((h, w), np.uint8)
        cv2.polylines(patch, [np.stack([x - x0, y - y0], 1).astype(np.int32)], False, 255, int(rng.integers(1, 4)), cv2.LINE_AA)
        sel = np.ix_((np.arange(h) + y0) % N, (np.arange(w) + x0) % N)
        k = (patch.astype(np.float32) / 255)[..., None]
        col = np.array([168, 140, 96]) * rng.uniform(0.6, 1.08)
        color[sel] = color[sel] * (1 - k) + col * k
        height[sel] += k[..., 0] * 3.2
        del layer

    ao = np.clip(1 - np.maximum(0, blur(height, 5) - height) / 9 - np.maximum(0, blur(height, 22) - height) / 38, 0.22, 1)
    shade = 0.62 + 0.38 * ao
    diff = np.clip(color * shade[..., None], 0, 255)
    gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5
    gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 0.5
    nx, ny = -gx * 0.62, gy * 0.62                                   # OpenGL (Y yukarı)
    inv = 1 / np.sqrt(nx * nx + ny * ny + 1)
    nor = np.stack([nx * inv, ny * inv, inv], -1) * 127.5 + 127.5
    hn = np.clip((height - np.percentile(height, 1)) / np.ptp(np.percentile(height, [1, 99])), 0, 1)
    arm = np.stack([ao, rough, hn], -1) * 255

    for name, img, q in [("diff", diff, 88), ("nor", nor, 90), ("arm", arm, 86)]:
        cv2.imwrite(os.path.join(OUT, f"soil_crumb_{name}.jpg"), cv2.cvtColor(img.astype(np.uint8), cv2.COLOR_RGB2BGR),
                    [cv2.IMWRITE_JPEG_QUALITY, q])
    print("✓ soil_crumb", height.min().round(1), height.max().round(1))


if __name__ == "__main__":
    main()
