#!/usr/bin/env python3
"""Drone modelinin benzetim sürümünü eğitir (train_sim_model.py).

Aralık 2026 modelinden (tick_detector_model.pt) başlar; özgün fotoğraflarla
benzetim kırpıntılarını birlikte görür. Eski model dosyasına yazmaz.

  python tools/train_sim_model.py cache --manifest M.json --photos KLASÖR [KLASÖR ...] --work W
  python tools/train_sim_model.py train --work W --base models/drone/tick_detector_model.pt --name sim
  python tools/train_sim_model.py report --work W --base ... --name sim --out models/drone

W/sim içinde benzetimden toplanan kırpıntılar durur: <ad>.rgb (224x224x3 ham),
<ad>.jpgs (işleyicinin modele yolladığı JPEG'ler), <ad>.jsonl (her çekim bir satır).
tr* eğitim, va* doğrulama, te* sınama. Etiket, kırpıntıda gerçekten görünen canlı
pikselinden çıkar; nişan alınan yerden değil.
"""
import argparse, collections, glob, hashlib, io, json, os, time
from multiprocessing import Pool
import cv2, numpy as np, torch, torch.nn as nn, torchvision as tv
from PIL import Image

CLASSES = ["diger_bocek", "mite", "kene", "alakasiz"]
SP = {"velvet_mite": 1}
DEV = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
MU, SD = (torch.tensor(v).view(1, 3, 1, 1) for v in ([.485, .456, .406], [.229, .224, .225]))
cv2.setNumThreads(0)
MIN_RELIEF, SUSPECT = 0.8, 0.05            # mission.js ile aynı
# Bir öbekte görülecek pay: alan x sınıf dengeli, "benzetim gibi görünüyor" hiçbir sınıfı ele vermez
SHARE = {("inaturalist_real_world", 2): .14, ("microscope_rig", 2): .08, ("dark_field_species_reference", 2): .002, ("sim", 2): .19,
         ("other_insect", 0): .15, ("sim", 0): .09, ("mite", 1): .10, ("sim", 1): .04, ("generic_negative", 3): .05, ("microscope_rig_background", 3): .03, ("sim", 3): .13}


# ---- veri -------------------------------------------------------------------
def photo_label(r):
    if r["label"] == 1: return 2
    return {"mite": 1, "generic_negative": 3, "microscope_rig_background": 3}.get(r["source_domain"], 0)


def _photo(a):
    i, p, roots = a
    f = next(q for q in (os.path.join(r, p) for r in roots) if os.path.exists(q))
    with Image.open(f) as im: return i, np.asarray(im.convert("RGB").resize((224, 224), Image.BILINEAR))


def cache(a):
    Image.MAX_IMAGE_PIXELS = None
    rows = json.load(open(a.manifest))["rows"]
    X = np.lib.format.open_memmap(f"{a.work}/photos.npy", "w+", np.uint8, (len(rows), 224, 224, 3))
    with Pool() as P:
        for i, x in P.imap_unordered(_photo, [(i, r["path"], a.photos) for i, r in enumerate(rows)], chunksize=16): X[i] = x
    json.dump([dict(path=r["path"], dom=r["source_domain"], split=r["split"], lab=photo_label(r), meta=1) for r in rows], open(f"{a.work}/photos.json", "w"))


def sim_label(m, c):
    """Kırpıntıda görünen canlıya göre sınıf; ne canlı ne boş olan kırpıntı None."""
    if m["two"]: return None
    if not m["sp"] or not m["sil"]: return 3 if m["sp"] is None else None
    seen, area = c["v"] / m["sil"], c["v"] / c["area"]
    if seen >= .25 and area >= .012 and c["off"] < .33: return 2 if m["cat"] == "tick" else SP.get(m["sp"], 0)
    return 3 if area < .002 else None


def sim_rows(work, prefix):
    out = []
    for f in sorted(glob.glob(f"{work}/sim/{prefix}*.jsonl")):
        for l in open(f):
            m = json.loads(l); m["file"] = f[:-6]; out.append(m)
    return out


class Mix(torch.utils.data.Dataset):
    def __init__(self, work, n, skip=()):
        self.work, self.n, self.mm = work, n, {}
        g = collections.defaultdict(list)
        for i, r in enumerate(json.load(open(f"{work}/photos.json"))):
            if r["split"] == "train" and r["meta"]: g[(r["dom"], r["lab"])].append((f"{work}/photos.npy", i))
        for m in sim_rows(work, "tr"):
            if m["sp"] in skip: continue
            for c in m["crops"]:
                y = sim_label(m, c)
                if y is not None: g[("sim", y)].append((m["file"] + ".rgb", c["row"]))
        self.keys = [k for k in SHARE if g.get(k)]; self.g = g
        s = np.array([SHARE[k] for k in self.keys]); self.p = s / s.sum()
        self.count = {f"{k[0]}/{CLASSES[k[1]]}": len(g[k]) for k in self.keys}

    def __len__(self): return self.n

    def pixels(self, f, i):
        if f not in self.mm: self.mm[f] = np.load(f, mmap_mode="r") if f.endswith(".npy") else np.memmap(f, np.uint8, "r").reshape(-1, 224, 224, 3)
        return np.array(self.mm[f][i])

    def __getitem__(self, _):
        r = np.random.default_rng(int(torch.randint(0, 2**31 - 1, (1,))))
        while True:
            k = self.keys[r.choice(len(self.keys), p=self.p)]; f, i = self.g[k][r.integers(len(self.g[k]))]
            x = self.pixels(f, i)
            if k[0] != "sim" or x.std() > 5: break          # yaprağın içinde kalmış kapkara çekim
        return torch.from_numpy(augment(x, r)), k[1]


def augment(x, r):
    """Her sınıfa ve her kaynağa aynı bozmalar: sıkıştırma izi ya da netlik sınıfı ele veremez."""
    if r.random() < .5: x = x[:, ::-1]
    x = np.ascontiguousarray(np.rot90(x, r.integers(4)))
    if r.random() < .5:
        z = r.uniform(.72, 1); s = int(224 * z); a, b = r.integers(0, 225 - s, 2); x = cv2.resize(x[a:a + s, b:b + s], (224, 224), interpolation=cv2.INTER_LINEAR)
    if r.random() < .3: x = cv2.warpAffine(x, cv2.getRotationMatrix2D((112, 112), r.uniform(-30, 30), 1), (224, 224), borderMode=cv2.BORDER_REFLECT)
    y = x.astype(np.float32) * r.uniform(.65, 1.35)
    m = y.mean(); y = (y - m) * r.uniform(.7, 1.3) + m
    g = y.mean(2, keepdims=True); y = (y - g) * r.uniform(.7, 1.3) + g
    if r.random() < .3: y *= r.uniform(.9, 1.1, 3).astype(np.float32)
    x = np.clip(y, 0, 255).astype(np.uint8)
    if r.random() < .4:
        s = int(r.uniform(70, 224)); x = cv2.resize(cv2.resize(x, (s, s), interpolation=cv2.INTER_AREA), (224, 224), interpolation=[cv2.INTER_LINEAR, cv2.INTER_CUBIC, cv2.INTER_NEAREST][r.integers(3)])
    if r.random() < .3: x = cv2.GaussianBlur(x, (0, 0), r.uniform(.3, 1.6))
    if r.random() < .7: x = cv2.cvtColor(cv2.imdecode(cv2.imencode(".jpg", cv2.cvtColor(x, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, int(r.integers(45, 99))])[1], 1), cv2.COLOR_BGR2RGB)
    return x


# ---- model ------------------------------------------------------------------
def build(path):
    m = tv.models.resnet18(weights=None); m.fc = nn.Linear(m.fc.in_features, 4)
    m.load_state_dict(torch.load(path, map_location="cpu", weights_only=True)); return m.to(DEV)


def norm(b): return (b.to(DEV).permute(0, 3, 1, 2).float().div(255) - MU.to(DEV)) / SD.to(DEV)


@torch.no_grad()
def predict(m, get, n, bs=256):
    m.eval(); o = []
    for i in range(0, n, bs): o.append(torch.softmax(m(norm(torch.from_numpy(np.stack([get(j) for j in range(i, min(n, i + bs))])))), 1).cpu())
    return torch.cat(o).numpy()


def auc(p, y):
    _, inv, c = np.unique(p, return_inverse=True, return_counts=True); cs = np.cumsum(c); r = ((cs - c + 1 + cs) / 2)[inv]
    a, b = y.sum(), (~y).sum(); return float((r[y].sum() - a * (a + 1) / 2) / (a * b)) if a and b else None


# ---- sınama -----------------------------------------------------------------
def photos(work, split):
    X = np.load(f"{work}/photos.npy", mmap_mode="r"); R = json.load(open(f"{work}/photos.json"))
    I = [i for i, r in enumerate(R) if r["split"] == split and r["meta"]]
    return X, I, np.array([R[i]["lab"] for i in I]), [R[i]["dom"] for i in I]


def sim_probs(m, work, rows, lossless=False):
    """Modelin canlıda aldığı JPEG'lerle (ya da aynı kırpıntının kayıpsız haliyle) olasılıklar, çekim başına liste."""
    at = [(r, c) for r in rows for c in r["crops"]]; fh = {}
    def get(j):
        r, c = at[j]
        if lossless:
            f = r["file"] + ".rgb"; fh.setdefault(f, np.memmap(f, np.uint8, "r").reshape(-1, 224, 224, 3)); return np.array(fh[f][c["row"]])
        f = r["file"] + ".jpgs"
        if f not in fh: fh[f] = np.memmap(f, np.uint8, "r")
        return np.asarray(Image.open(io.BytesIO(bytes(fh[f][c["jo"]:c["jo"] + c["jp"]]))).convert("RGB"))
    P = predict(m, get, len(at)); out, k = [], 0
    for r in rows: out.append(P[k:k + len(r["crops"])]); k += len(r["crops"])
    return out


def shot_p(r, q):
    """Bir çekimde görevin gördüğü kene olasılığı: iki kadraj kuralı ve yükseklik kapısı (sensors.js, mission.js)."""
    if not r["found"]: return 0.
    lo, hi = q[:, 2].min(), q[:, 2].max(); flat = r["relief"] is not None and r["relief"] < MIN_RELIEF
    if flat: return 0.
    return float(hi if lo >= .35 or (r["k"] == "ins" and r["relief"] is not None) else lo)


def targets(rows, probs):
    """Hedef başına: tarama + hızlı bakış geçti mi, inceleme boyunca karelerin olasılıkları."""
    g = collections.OrderedDict()
    for r, q in zip(rows, probs): g.setdefault(r["id"], []).append((r, q))
    out = []
    for v in g.values():
        r0 = v[0][0]; flat = 0; seq = []; best = 0
        for n, (r, q) in enumerate(v[1:], 1):
            p = shot_p(r, q) if r.get("home", True) else 0.; seq.append(p); best = max(best, p)
            flat += bool(r["found"] and r["relief"] is not None and r["relief"] < MIN_RELIEF)
            if (n >= 4 and best < .5) or (flat >= 2 and best < .10): break
        kind = "tick" if r0["cat"] == "tick" and r0["own"] else "other" if r0["own"] else "ground"
        seen = max((c["v"] / max(1, r["sil"]) for r, _ in v for c in r["crops"]), default=0)
        out.append(dict(kind=kind, sp=r0["sp"] if r0["own"] else "ground", scale=r0["scale"], light=r0["light"], dead=r0["dead"], climb=r0["climb"], seed=r0["seed"], scan=r0["scan"], look=shot_p(v[0][0], v[0][1]) >= SUSPECT, seq=seq, seen=seen))
    return out


def fires(t, th, pairs=True): return t["scan"] and t["look"] and (max(t["seq"], default=0) >= th)
def rate(L, th): return [int(sum(fires(t, th) for t in L)), len(L)]


def choose(T, photo_p, photo_y):
    """Yalnız doğrulama verisiyle: önce yanlış alarmı %1'in altında tutan en düşük eşik, sonra
    benzetimdeki keneleri azaltmadığı sürece 0,95'e kadar yükseltilir (yanlış atış kaçırmadan kötüdür)."""
    neg = [[t for t in T if t["kind"] == k and not t["dead"]] for k in ("other", "ground")]; ticks = [t for t in T if t["kind"] == "tick" and not t["dead"]]
    ok = lambda th: all(sum(fires(t, th) for t in L) <= .01 * len(L) for L in neg) and all((photo_p[photo_y == c, 2] >= th).mean() <= .01 for c in (0, 1, 3))
    grid = np.round(np.arange(.50, .9501, .005), 3); low = next((float(th) for th in grid if ok(th)), .95)
    return low, float(max(th for th in grid if th >= low and rate(ticks, th)[0] == rate(ticks, low)[0]))


def recall_at_fp(T, fp=.01):
    n = np.array([max(t["seq"], default=0) * t["scan"] * t["look"] for t in T if t["kind"] != "tick"]); p = np.array([max(t["seq"], default=0) * t["scan"] * t["look"] for t in T if t["kind"] == "tick"])
    return float((p > np.quantile(n, 1 - fp)).mean())


# ---- eğitim -----------------------------------------------------------------
def train(a):
    torch.manual_seed(7); ds = Mix(a.work, a.samples, set(a.skip)); print(ds.count, flush=True)
    dl = torch.utils.data.DataLoader(ds, batch_size=128, num_workers=a.workers, persistent_workers=True, drop_last=True)
    m = build(a.base); opt = torch.optim.AdamW(m.parameters(), lr=a.lr, weight_decay=1e-3); steps = a.epochs * len(dl); warm = min(200, steps // 10 + 1)
    sch = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, (s + 1) / warm) * .5 * (1 + np.cos(np.pi * s / steps))); ce = nn.CrossEntropyLoss(label_smoothing=.02)
    X, I, y, _ = photos(a.work, "dev"); sub = np.random.default_rng(0).permutation(len(I))[:6000]; V = sim_rows(a.work, "va"); best = -1; log = []
    for e in range(a.epochs):
        m.train(); t0 = time.time(); tot = ok = 0; ls = 0.
        for x, l in dl:
            l = l.to(DEV); o = m(norm(x)); loss = ce(o, l); opt.zero_grad(); loss.backward(); opt.step(); sch.step()
            tot += len(l); ls += loss.detach() * len(l); ok += (o.argmax(1) == l).sum()
        p = predict(m, lambda j: X[I[sub[j]]], len(sub)); T = targets(V, sim_probs(m, a.work, V)); L = [t for t in T if not t["dead"]]
        h = dict(epoch=e + 1, loss=round(float(ls) / tot, 4), train_acc=round(float(ok) / tot, 4), photo_dev_acc=round(float((p.argmax(1) == y[sub]).mean()), 4), photo_dev_tick_auc=round(auc(p[:, 2], y[sub] == 2), 4), sim_val_recall_at_1pct_fp=round(recall_at_fp(L), 4), seconds=round(time.time() - t0))
        print(h, flush=True); log.append(h); s = h["photo_dev_acc"] + h["photo_dev_tick_auc"] + h["sim_val_recall_at_1pct_fp"]
        if s > best: best = s; torch.save({k: v.cpu() for k, v in m.state_dict().items()}, f"{a.work}/{a.name}.pt")
        json.dump(dict(count=ds.count, log=log, args={k: v for k, v in vars(a).items() if k in ("epochs", "lr", "samples", "skip")}), open(f"{a.work}/{a.name}.log.json", "w"), indent=1)


# ---- rapor ------------------------------------------------------------------
def evaluate(m, a, th):
    out = {}; X, I, y, dom = photos(a.work, "test"); p = predict(m, lambda j: X[I[j]], len(I)); t = p[:, 2]; dom = np.array(dom)
    out["photos_test"] = dict(n=len(I), accuracy=float((p.argmax(1) == y).mean()), tick_auc=auc(t, y == 2), threshold=th, tick_recall=float((t[y == 2] >= th).mean()), tick_recall_by_source={d: float((t[(dom == d) & (y == 2)] >= th).mean()) for d in sorted(set(dom[y == 2]))},
        false_tick={CLASSES[c]: [int((t[y == c] >= th).sum()), int((y == c).sum())] for c in (0, 1, 3)}, recall_per_class={CLASSES[c]: float((p[y == c].argmax(1) == c).mean()) for c in range(4)})
    R = sim_rows(a.work, "te"); Q = sim_probs(m, a.work, R); T = targets(R, Q); Z = sim_probs(m, a.work, R, True)
    live = [t for t in T if not t["dead"]]; tk = [t for t in live if t["kind"] == "tick"]; g = lambda key, L: {str(k): rate([t for t in L if t[key] == k], th) for k in sorted({t[key] for t in L}, key=str)}
    fr = lambda k, f: [shot_p(r, q) >= th for r, q in zip(R, Q) if r["k"] == "ins" and not r["dead"] and f(r)]
    one = lambda v: [int(sum(v)), len(v)]
    d = [(q[:, 2] - z[:, 2]) for r, q, z in zip(R, Q, Z) if r["cat"] == "tick" and r["found"] and r["own"]]
    out["sim_test"] = dict(note="hedef başına [ateş, toplam]; tarama + hızlı bakış + inceleme dizisi", ticks=rate(tk, th), ticks_scale3_day=rate([t for t in tk if t["scale"] == 3 and t["light"] == "day"], th), ticks_seen_25pct=rate([t for t in tk if t["seen"] >= .25], th), by_species=g("sp", tk), by_scale=g("scale", tk), by_light=g("light", [t for t in tk if t["scale"] == 3]), perched=rate([t for t in tk if t["climb"]], th),
        lost_at=dict(scan=sum(not t["scan"] for t in tk), quick_look=sum(t["scan"] and not t["look"] for t in tk), inspect=sum(t["scan"] and t["look"] and not fires(t, th) for t in tk)),
        false_by_kind={k: rate([t for t in live if t["sp"] == k], th) for k in sorted({t["sp"] for t in live if t["kind"] != "tick"})}, single_frame_ticks=one(fr(None, lambda r: r["own"] and r["cat"] == "tick")), single_frame_other=one(fr(None, lambda r: r["own"] and r["cat"] != "tick")), single_frame_ground=one(fr(None, lambda r: not r["own"])),
        jpeg_shift_median_abs=float(np.median(np.abs(np.concatenate(d)))), jpeg_shift_over_30pct=float((np.abs(np.concatenate(d)) > .3).mean()))
    pairs = [];                                                        # iki AYRI açıdan art arda kare
    for v in _by_target(R, Q): pairs += [(v[0][0], min(shot_p(*v[i]), shot_p(*v[i + 1])) >= th) for i in range(1, len(v) - 1)]
    out["sim_test"]["two_different_views_ticks"] = one([x for r, x in pairs if r["own"] and r["cat"] == "tick" and not r["dead"]]); out["sim_test"]["two_different_views_false"] = one([x for r, x in pairs if not (r["own"] and r["cat"] == "tick")])
    return out


def _by_target(R, Q):
    g = collections.OrderedDict()
    for r, q in zip(R, Q): g.setdefault(r["id"], []).append((r, q))
    return g.values()


def report(a):
    new, old = build(f"{a.work}/{a.name}.pt"), build(a.base); X, I, y, _ = photos(a.work, "dev"); V = sim_rows(a.work, "va")
    p = predict(new, lambda j: X[I[j]], len(I)); T = targets(V, sim_probs(new, a.work, V)); low, th = choose(T, p, y)
    ts = np.sort(p[y == 2, 2]); lo = float(min(th, ts[int(.01 * len(ts))]))
    sha = lambda f: hashlib.sha256(open(f, "rb").read()).hexdigest(); L = json.load(open(f"{a.work}/{a.name}.log.json"))
    rep = dict(base_sha256=sha(a.base), training=L, thresholds=dict(t_high=th, t_low=lo, lowest_with_1pct_false_alarms=low, chosen_on="photo dev + sim validation (seeds 5-8): false alarms <= 1% per class and per target kind, then raised up to 0.95 as long as no simulated tick is lost"),
        validation=dict(sim_ticks=rate([t for t in T if t["kind"] == "tick" and not t["dead"]], th), sim_other=rate([t for t in T if t["kind"] == "other"], th), sim_ground=rate([t for t in T if t["kind"] == "ground"], th)),
        new=evaluate(new, a, th), new_at_lowest_threshold=evaluate(new, a, low), old_at_own_threshold=evaluate(old, a, .9766191840171814), old_at_show_threshold=evaluate(old, a, .90))
    os.makedirs(a.out, exist_ok=True); torch.save({k: v.cpu() for k, v in new.state_dict().items()}, f"{a.out}/sim_tick_model.pt"); rep["model_sha256"] = sha(f"{a.out}/sim_tick_model.pt")
    json.dump(dict(t_high=th, t_low=lo, calibrated_on="dev", min_recall_target=None, class_names=CLASSES), open(f"{a.out}/sim_decision_threshold.json", "w"), indent=2)
    json.dump(rep, open(f"{a.out}/sim_training_report.json", "w"), indent=1, ensure_ascii=False); print(json.dumps({k: rep[k] for k in rep if k != "training"}, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    q = argparse.ArgumentParser(); s = q.add_subparsers(dest="do", required=True)
    c = s.add_parser("cache"); c.add_argument("--manifest", required=True); c.add_argument("--photos", nargs="+", required=True); c.add_argument("--work", required=True)
    for n in ("train", "report"):
        c = s.add_parser(n); c.add_argument("--work", required=True); c.add_argument("--base", required=True); c.add_argument("--name", default="sim")
        if n == "report": c.add_argument("--out", required=True); continue
        c.add_argument("--epochs", type=int, default=6); c.add_argument("--samples", type=int, default=51200); c.add_argument("--lr", type=float, default=2e-4); c.add_argument("--workers", type=int, default=8); c.add_argument("--skip", nargs="*", default=[])
    a = q.parse_args(); dict(cache=cache, train=train, report=report)[a.do](a)
