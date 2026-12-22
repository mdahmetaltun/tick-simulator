import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RGBELoader } from './vendor/RGBELoader.js';
import { createCreatureRig, initBehaviorState, stepCreatureBiology, registerPhotoModel, releasePhotoModel } from './creatures3d.js';

// ============================================================================
// Fotoğraftan 3B canlı (photo_modeler.js)
// Kullanıcı fotoğrafta ağız ucunu, arka ucu, gövde kenarını ve bir bacağı
// işaretler; sunucu gövdeyi çıkarır, sonuç burada canlı olarak önizlenir.
// ============================================================================

const STEPS = [
  { key: 'mouth', text: 'Ağzının ucuna tıkla' },
  { key: 'tail', text: 'Gövdesinin arka ucuna tıkla' },
  { key: 'edge', text: 'Gövdenin en geniş yerinde, tam kenarına tıkla' },
  { key: 'leg', text: 'Rengini almak için bir bacağına tıkla', optional: true },
];
const PREVIEW_ID = 'custom_preview';
const MAX_SIDE = 2200;

export function createPhotoModeler({ onCreated }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('modelDialog'), cv = $('modelPhoto'), ctx = cv.getContext('2d');
  let img = null, imgUrl = '', pts = {}, step = 0, result = null, widths = null, neck = null;
  let view = { s: 1, x: 0, y: 0 }, drag = null, seq = 0, timer = 0;
  let gl = null, entity = null, raf = 0, last = 0;

  // ---- Görsel ↔ ekran ----
  const toScreen = (p) => ({ x: p.x * view.s + view.x, y: p.y * view.s + view.y });
  const toImage = (x, y) => ({ x: (x - view.x) / view.s, y: (y - view.y) / view.s });
  const at = (ev) => { const r = cv.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };

  function fit() {
    const w = cv.clientWidth, h = cv.clientHeight;
    view.s = Math.min(w / img.width, h / img.height);
    view.x = (w - img.width * view.s) / 2;
    view.y = (h - img.height * view.s) / 2;
  }

  // Eksen takımı: o = ağız ucu, u = arkaya doğru, n = sağa doğru
  function frame() {
    if (!pts.mouth || !pts.tail) return null;
    const dx = pts.tail.x - pts.mouth.x, dy = pts.tail.y - pts.mouth.y, L = Math.hypot(dx, dy) || 1;
    const u = { x: dx / L, y: dy / L };
    return { L, u, n: { x: u.y, y: -u.x }, point: (t, w) => ({ x: pts.mouth.x + u.x * t * L + u.y * w * L, y: pts.mouth.y + u.y * t * L - u.x * w * L }) };
  }

  // Sürüklenebilir tutamaçlar
  function handles() {
    const f = frame();
    if (!result || !f) return [];
    const list = result.handles.flatMap((ht, i) => [-1, 1].map((side) => ({ kind: 'width', i, side, p: f.point(neck + ht * (1 - neck), side * widths[i + (side > 0 ? result.handles.length : 0)]) })));
    if ($('modelKind').value === 'tick') list.push({ kind: 'neck', p: f.point(neck, 0) });
    list.push({ kind: 'mouth', p: pts.mouth }, { kind: 'tail', p: pts.tail });
    return list;
  }

  function draw() {
    const dpr = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr)) cv.width = Math.round(w * dpr);
    if (cv.height !== Math.round(h * dpr)) cv.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!img) return;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, view.x, view.y, img.width * view.s, img.height * view.s);

    const line = (ps, color, width, close) => {
      for (const [c, lw] of [['rgba(0,0,0,0.55)', width + 2.5], [color, width]]) {
        ctx.beginPath();
        ps.forEach((p, i) => { const q = toScreen(p); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
        if (close) ctx.closePath();
        ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.lineJoin = 'round'; ctx.stroke();
      }
    };
    const dot = (p, color, r = 6) => {
      const q = toScreen(p);
      ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, 7);
      ctx.fillStyle = color; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#070b1a'; ctx.stroke();
    };
    const f = frame();
    if (f) line([pts.mouth, pts.tail], '#8f84ff', 1.5);
    if (result && f) {
      const ts = [0, ...result.handles, 1], n = result.handles.length;
      const side = (s) => {
        const w = s < 0 ? widths.slice(0, n) : widths.slice(n), ws = [w[0] * 0.62, ...w, w.at(-1) * 0.42];
        return ts.map((t, i) => f.point(neck + t * (1 - neck), s * ws[i]));
      };
      line([...smoothPath(side(-1)), ...smoothPath(side(1)).reverse()], '#19e3c8', 2, true);
      for (const hd of handles()) dot(hd.p, hd.kind === 'width' ? '#19e3c8' : hd.kind === 'neck' ? '#ffb627' : '#8f84ff', hd.kind === 'width' ? 5 : 6.5);
    } else {
      for (const k of ['mouth', 'tail', 'edge']) if (pts[k]) dot(pts[k], k === 'edge' ? '#19e3c8' : '#8f84ff');
    }
    if (pts.leg) dot(pts.leg, '#ffb627', 5);
  }

  function smoothPath(p) {
    const out = [];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)];
      for (let k = 0; k < 8; k++) {
        const t = k / 8, t2 = t * t, t3 = t2 * t;
        const m = (q) => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t2 + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t3);
        out.push({ x: m('x'), y: m('y') });
      }
    }
    return [...out, p.at(-1)];
  }

  // ---- Durum metinleri ----
  function refresh() {
    const marking = step < STEPS.length;
    $('modelPrompt').textContent = marking ? `${step + 1}/4  ${STEPS[step].text}` : 'Yeşil çizgi gövdenin kenarına otursun. Noktaları sürükleyerek düzelt.';
    $('modelSkip').hidden = !(marking && STEPS[step].optional);
    $('modelNeckNote').hidden = !result || $('modelKind').value !== 'tick';
    $('modelThickRow').hidden = $('modelKind').value !== 'tick';
    $('modelSave').disabled = !entity;
    draw();
  }
  const setError = (msg) => { $('modelError').textContent = msg || ''; };

  function restart() {
    pts = {}; step = 0; result = null; widths = null; neck = null;
    seq++;
    clearEntity();
    setError('');
    if (img) fit();
    refresh();
  }

  // ---- İşaretleme ve sürükleme ----
  cv.addEventListener('pointerdown', (ev) => {
    if (!img || ev.button) return;
    const p = at(ev);
    const hit = handles().map((h) => { const q = toScreen(h.p); return { h, d: Math.hypot(q.x - p.x, q.y - p.y) }; }).filter((x) => x.d < 14).sort((a, b) => a.d - b.d)[0];
    drag = { start: p, last: p, handle: step >= 3 ? hit?.h : null, moved: false };
    cv.setPointerCapture(ev.pointerId);
  });
  cv.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const p = at(ev);
    if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.handle) moveHandle(drag.handle, toImage(p.x, p.y));
    else { view.x += p.x - drag.last.x; view.y += p.y - drag.last.y; }
    drag.last = p;
    draw();
  });
  cv.addEventListener('pointerup', (ev) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved) { if (d.handle) request(); return; }
    if (step >= STEPS.length) return;
    const p = at(ev), q = toImage(p.x, p.y);
    if (q.x < 0 || q.y < 0 || q.x > img.width || q.y > img.height) return;
    pts[STEPS[step].key] = q;
    step++;
    if (step >= 3) request();
    refresh();
  });
  cv.addEventListener('pointercancel', () => { drag = null; });
  cv.addEventListener('wheel', (ev) => {
    if (!img) return;
    ev.preventDefault();
    const p = at(ev), base = Math.min(cv.clientWidth / img.width, cv.clientHeight / img.height);
    const s = Math.max(base * 0.8, Math.min(base * 14, view.s * Math.exp(-ev.deltaY * 0.0018)));
    view.x = p.x - (p.x - view.x) * (s / view.s);
    view.y = p.y - (p.y - view.y) * (s / view.s);
    view.s = s;
    draw();
  }, { passive: false });

  function moveHandle(h, q) {
    const f = frame(), rel = { x: q.x - pts.mouth.x, y: q.y - pts.mouth.y };
    const along = (rel.x * f.u.x + rel.y * f.u.y) / f.L, across = (rel.x * f.n.x + rel.y * f.n.y) / f.L;
    if (h.kind === 'width') widths[h.i + (h.side > 0 ? result.handles.length : 0)] = Math.max(0.02, Math.min(0.7, across * h.side));
    else if (h.kind === 'neck') neck = Math.max(0, Math.min(0.4, along));
    else pts[h.kind] = q;
  }

  // ---- Sunucu ----
  function payload(save) {
    const xy = (p) => [p.x, p.y], points = {};
    for (const k of Object.keys(pts)) points[k] = xy(pts[k]);
    return {
      image_b64: imgUrl, points, kind: $('modelKind').value, neck, widths, save,
      colors_only: $('modelColorsOnly').checked, thickness: $('modelThick').value / 100,
      name: $('modelName').value, size_mm: Number($('modelSize').value) || 4.8,
    };
  }
  async function post(save) {
    const r = await fetch('/api/photo-model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload(save)) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.status !== 'success') throw new Error(d.error || 'Sunucu yanıt vermedi. Yeniden dene.');
    return d;
  }
  function request() { clearTimeout(timer); timer = setTimeout(update, 120); }

  async function update() {
    if (!pts.edge) return;
    const mine = ++seq;
    $('modelBusy').hidden = false;
    try {
      const d = await post(false);
      if (mine !== seq) return;
      result = d;
      widths ??= d.widths;
      neck ??= d.neck;
      const spec = { id: PREVIEW_ID, category: d.model.kind === 'tick' ? 'tick' : 'insect', model: d.model };
      clearEntity();
      await registerPhotoModel(spec);
      if (mine !== seq) return;
      showEntity(spec);
      setError('');
    } catch (e) {
      if (mine === seq) setError(e.message);
    } finally {
      if (mine === seq) { $('modelBusy').hidden = true; refresh(); }
    }
  }

  // ---- 3B önizleme ----
  function initGl() {
    const c = $('modelPreview');
    const renderer = new THREE.WebGLRenderer({ canvas: c, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x14181f);
    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 20);
    camera.position.set(1.25, 1.35, -1.35);
    const controls = new OrbitControls(camera, c);
    controls.target.set(0, 0.08, 0);
    controls.enableDamping = true;
    controls.minDistance = 0.6;
    controls.maxDistance = 5;
    controls.autoRotate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotateSpeed = 1.4;
    controls.addEventListener('start', () => { controls.autoRotate = false; });
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
    sun.position.set(1.6, 3, -1.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -1.1, right: 1.1, top: 1.1, bottom: -1.1, near: 0.5, far: 7 });
    sun.shadow.normalBias = 0.006;
    const rim = new THREE.DirectionalLight(0xbfd4ff, 1.3);
    rim.position.set(-2.2, 1.2, 1.8);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x2c313a, roughness: 0.95 }));
    floor.receiveShadow = true;
    scene.add(sun, rim, floor);
    new RGBELoader().load('/static/hdri/meadow_cloudy.hdr', (t) => {
      const pm = new THREE.PMREMGenerator(renderer);
      t.mapping = THREE.EquirectangularReflectionMapping;
      scene.environment = pm.fromEquirectangular(t).texture;
      scene.environmentIntensity = 0.6;
      t.dispose(); pm.dispose();
    });
    gl = { c, renderer, scene, camera, controls };
  }
  function clearEntity() {
    if (entity) {
      gl.scene.remove(entity.rig.root);
      entity.rig.dispose?.();
      entity = null;
    }
    releasePhotoModel(PREVIEW_ID);
  }
  function showEntity(spec) {
    const rig = createCreatureRig(spec, 512);
    entity = { id: 1, spec, rig, x: 0, z: 0, ang: Math.PI, speedM: 0.2, worldSize: 1, state: 'new' };
    initBehaviorState(entity);
    gl.scene.add(rig.root);
  }
  function loop(ms) {
    if (!dialog.open) return;
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.05, (ms - last) / 1000 || 0);
    last = ms;
    const w = gl.c.clientWidth, h = gl.c.clientHeight;
    if (w && h && (gl.w !== w || gl.h !== h)) {
      gl.w = w; gl.h = h;
      gl.renderer.setSize(w, h, false);
      gl.camera.aspect = w / h;
      gl.camera.updateProjectionMatrix();
    }
    if (entity) {
      Object.assign(entity, { x: 0, z: 0, ang: Math.PI, targetAng: Math.PI, modeTimer: 9, moveMode: 'pause' });
      stepCreatureBiology(entity, dt, ms / 1000, false, false, false, () => 0);
    }
    gl.controls.update();
    gl.renderer.render(gl.scene, gl.camera);
  }

  // ---- Pencere ----
  async function open(file, { name = '', kind = 'tick' } = {}) {
    const url = URL.createObjectURL(file);
    try {
      const im = new Image();
      im.src = url;
      await im.decode();
      const s = Math.min(1, MAX_SIDE / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * s); c.height = Math.round(im.naturalHeight * s);
      const x = c.getContext('2d');
      x.fillStyle = '#777'; x.fillRect(0, 0, c.width, c.height);      // saydam PNG'ler için nötr zemin
      x.drawImage(im, 0, 0, c.width, c.height);
      img = c;
      imgUrl = c.toDataURL('image/jpeg', 0.93);
    } catch {
      throw new Error('Bu görsel açılamadı. JPG, PNG veya WebP dosyası seç.');
    } finally {
      URL.revokeObjectURL(url);
    }
    $('modelName').value = name;
    $('modelKind').value = kind;
    dialog.showModal();
    if (!gl) initGl();
    restart();
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }

  dialog.addEventListener('close', () => { cancelAnimationFrame(raf); clearTimeout(timer); seq++; clearEntity(); img = null; imgUrl = ''; result = null; });
  $('modelCancel').addEventListener('click', () => dialog.close());
  $('modelRestart').addEventListener('click', restart);
  $('modelSkip').addEventListener('click', () => { step = STEPS.length; refresh(); });
  $('modelKind').addEventListener('change', () => { neck = null; widths = null; result = null; refresh(); request(); });
  $('modelColorsOnly').addEventListener('change', request);
  $('modelThick').addEventListener('input', request);
  $('modelSave').addEventListener('click', async () => {
    const btn = $('modelSave');
    btn.disabled = true;
    btn.textContent = 'Kaydediliyor…';
    try {
      const { specimen } = await post(true);
      await registerPhotoModel(specimen);
      dialog.close();
      onCreated(specimen);
    } catch (e) {
      setError(e.message);
    } finally {
      btn.textContent = 'Sahaya bırak';
      btn.disabled = !entity;
    }
  });
  new ResizeObserver(() => { if (img && dialog.open) { fit(); draw(); } }).observe(cv);

  return { open };
}
