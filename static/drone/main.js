import * as THREE from '../vendor/three.module.min.js';
import { EffectComposer } from '../vendor/EffectComposer.js';
import { RenderPass } from '../vendor/RenderPass.js';
import { UnrealBloomPass } from '../vendor/UnrealBloomPass.js';
import { OutputPass } from '../vendor/OutputPass.js';
import { preloadTickModels } from '../tick_model.js';
import { preloadInsectModels } from '../insect_models.js';
import { createGarden, GARDEN, SCAN_AREA, SHORT_AREA, OBSTACLES, PAD, DEVICE, gardenHeight } from './garden.js';
import { createDrone, LENS_Y } from './drone_model.js';
import { Wildlife } from './wildlife.js';
import { Sensors, MIN_CANVAS } from './sensors.js';
import { Visitors } from './visitors.js';
import { Effects } from './effects.js';
import { ViewCameras } from './cameras.js';
import { Mission, CFG } from './mission.js';

const $ = (id) => document.getElementById(id), params = new URLSearchParams(location.search);
const num = (v, d = 0) => v.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v) => `%${num(v * 100)}`, clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const STEP = 1 / 30, manualClock = params.has('step');         // ?step: sınama, zamanı dışarıdan yürütür

const stage = $('stage'), renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: manualClock });
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();

let garden, drone, wildlife, sensors, visitors, fx, cams, composer, renderPass, mission, thresholds, seed = 1, speed = 1, paused = false, scale = 3;
let truth, models;
// Canlı ekranda saat algıyı beklemez: drone gerçekteki gibi yavaşlar ya da asılı kalır
const LIVE = { maxScanLag: 4, lookLag: 2, aimLag: 0.3 };

function fail(text) { $('loading').classList.remove('off'); $('loading').innerHTML = ''; const b = document.createElement('strong'); b.textContent = 'Drone simülasyonu açılamadı'; const s = document.createElement('span'); s.textContent = text; $('loading').append(b, s); }

async function boot() {
  const [model, cat] = await Promise.all(['/api/drone/model', '/api/specimens'].map(async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u} yanıt vermedi (${r.status})`); return r.json(); }));
  models = model.models; $('model').innerHTML = models.map((m) => `<option value="${m.id}">${m.label}</option>`).join(''); $('model').value = models.some((m) => m.id === params.get('model')) ? params.get('model') : 'photo'; pickModel(model.device);
  garden = await createGarden(scene, renderer, { quality: Number(params.get('quality')) || 1 });
  await garden.setLight('day');
  $('loadingTxt').textContent = '3B keneler ve diğer canlılar yükleniyor';
  await Promise.all([preloadTickModels(cat.specimens.filter((s) => s.category === 'tick' && !s.id.startsWith('custom_')).map((s) => s.id)), preloadInsectModels()]);
  drone = createDrone(); scene.add(drone.root);
  wildlife = new Wildlife(scene, cat.specimens, garden.perches); visitors = new Visitors(scene, gardenHeight); fx = new Effects(scene);
  sensors = new Sensors({ renderer, scene, garden, hidden: [drone.root, fx.group, fx.marks], laserLight: fx.light, resolution: Number(params.get('cam')) || 3840, live: false });
  sensors.onScan = drawScan; sensors.onLook = drawLook;
  cams = new ViewCameras($('view'), gardenHeight);
  const size = new THREE.Vector2(); renderer.getDrawingBufferSize(size);
  sharp = manualClock ? 1 : Number(params.get('px')) || Math.min(devicePixelRatio, 1.5);
  composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 }));
  renderPass = new RenderPass(scene, cams.cam); composer.addPass(renderPass); composer.addPass(new UnrealBloomPass(size, 0.34, 0.35, 2.2)); composer.addPass(new OutputPass());
  new ResizeObserver(resize).observe(stage); resize();
  bars(); newGarden(); wire(); await warmUp(); render(0);
  $('loading').classList.add('off'); $('btnStart').disabled = $('btnPause').disabled = false;
  window.droneSim = { get mission() { return mission; }, wildlife, sensors, visitors, cams, garden, advance, render, get truth() { return truth; } };
  if (!manualClock) { sensors.live = true; requestAnimationFrame(loop); }
}

/** Bütün gölgelendiriciler yükleme ekranında derlenir: ilk çekimde ve ilk atışta donma olmaz. */
async function warmUp() {
  $('loadingTxt').textContent = 'Kameralar ve yapay zekâ ısınıyor';
  const x = 3, z = 3, y = gardenHeight(x, z), lens = { x, y: y + 0.5, z }, spot = { x, y, z, sizeMm: 3 };
  visitors.spawn('person'); visitors.spawn('cat'); fx.beam(new THREE.Vector3(x, y + 0.3, z), new THREE.Vector3(x, y, z)); fx.puff(new THREE.Vector3(x, y, z), 1); fx.mark(spot, 'kill'); fx.step(0.01);
  // Her nesne bir kez çizilir: gölgelendiriciler derlenir, geometriler ekran kartına yüklenir
  const hidden = []; scene.traverse((o) => { if (o.isMesh || o.isSprite || o.isGroup) { hidden.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; } });
  drone.root.visible = true; composer.render(0); await sensors.scan(lens, 0);
  for (const [o, v, f] of hidden) { o.visible = v; o.frustumCulled = f; }
  await sensors.looks(lens, [spot]); await sensors.inspect(lens, spot);
  visitors.clear(); fx.clear();
  if (manualClock) return;
  // Netlik ölçümü en ağır görünümde: tarama uçuşunu arkadan izleyen kamera
  const p = { ...mission.body.pos }; Object.assign(mission.body.pos, { x, y: y + 0.5, z }); mission.set('scan'); for (let i = 0; i < 20; i++) cams.update(0.2, mission, scale);
  calibrate(); Object.assign(mission.body.pos, p); newGarden(); cams.reset();
}

/** Etkin model ve ateş eşiği. Sunumda büyütülen keneyi yapraklar daha çok böler: 10 Aralık modelinde eşik 0,90'a iner. */
function pickModel(device = '') {
  const m = models.find((q) => q.id === $('model').value); thresholds = { t_high: m.t_high, t_low: m.t_low };
  if (sensors) sensors.model = m.id;
  if (!testMode() && m.id === 'photo') thresholds.t_high = 0.90;
  $('modelBadge').textContent = m.label; if (device) $('modelBadge').title = `ResNet18 · ${device}`;
}

function resize() {
  const w = Math.max(2, stage.clientWidth), h = Math.max(2, stage.clientHeight);
  // Tuval sabit boydadır, netlik yalnız iç çizimin boyunu değiştirir
  const k = Math.max(sharp, MIN_CANVAS.w / w, MIN_CANVAS.h / h); renderer.setSize(Math.ceil(w * k), Math.ceil(h * k), false);
  composer.setPixelRatio(1); composer.setSize(Math.round(w * sharp), Math.round(h * sharp));
  cams.cam.aspect = w / h; cams.cam.updateProjectionMatrix();
}

const testMode = () => document.querySelector('[name=mode]:checked').value === 'test';
const area = () => (document.querySelector('[name=area]:checked').value === 'short' ? SHORT_AREA : SCAN_AREA);

/** Canlıları ve görevi baştan kurar. */
function newGarden() {
  const ticks = Number($('count').value); scale = testMode() ? 1 : Number($('scale').value);
  pickModel(); $('scale').disabled = testMode(); $('scaleOut').textContent = `${num(scale, scale % 1 ? 1 : 0)}×`;
  for (const p of garden.perches) p.used = false;
  wildlife.scale = scale; wildlife.populate({ ticks, others: Math.round(ticks * 0.6) + 2, seed: Number(params.get('seed')) || seed, area: area() });
  visitors.clear(); fx.clear(); sensors.scale = scale;
  truth = { ticks, killed: 0, wrong: new Set(), missed: 0, finishes: [] };
  mission = new Mission({
    area: area(), obstacles: OBSTACLES, pad: { x: PAD.x, y: PAD.y + LENS_Y, z: PAD.z }, thresholds, manual: $('manual').checked, scale,
    sense: { scan: (l, y) => sensors.scan(l, y), looks: (l, t) => sensors.looks(l, t), inspect: (l, t, k) => sensors.inspect(l, t, k), radar: () => visitors.nearest(mission.body.pos) },
    act: { ground: gardenHeight, pulse, emit }, cfg: { ...(manualClock ? {} : LIVE), quickLooks: Number(params.get('looks')) || CFG.quickLooks },
  });
  $('log').innerHTML = ''; $('btnStart').textContent = 'Kalkış'; mapBase(); hud(); drawMap();
}

/** Bir lazer darbesi. Kime değdiğini yalnız benzetim bilir; drone sonucu kameradan anlar. */
function pulse(lens, aim) {
  const from = new THREE.Vector3(lens.x, lens.y, lens.z), to = new THREE.Vector3(aim.x, aim.y, aim.z);
  to.x += (Math.random() - 0.5) * 0.0004; to.z += (Math.random() - 0.5) * 0.0004;       // galvo ayna hatası
  fx.beam(from, to);
  const hit = wildlife.hitTest(from, to);
  if (!hit) { truth.missed++; return; }
  fx.puff(to, scale);
  if (hit.e.spec.category !== 'tick') truth.wrong.add(hit.e);
  if (wildlife.burn(hit.e, 0.10) && hit.e.spec.category === 'tick') truth.killed++;
}

const WHY = { vuruldu: 'Kene vuruldu, hareketsiz', 'kene değil': 'Yakından bakıldı, kene değil', 'kararsız': 'Emin olunamadı, ateş edilmedi', 'doğrulanamadı': 'Atış yapıldı, etkisi doğrulanamadı', 'operatör reddetti': 'Operatör atışı reddetti' };
function emit(type, d) {
  if (type === 'state') { fx.target(null); if (d.state === 'confirm') $('confirmTxt').textContent = `Kene olasılığı ${pct(mission.target.best)}. Ateş edilsin mi?`; $('confirm').hidden = d.state !== 'confirm'; }
  if (type === 'finish') truth.finishes.push({ why: d.why, p: d.p, id: wildlife.nearest(d, 0.012 * scale)?.spec.id ?? null });
  if (type === 'finish') log(WHY[d.why] + (d.p ? ` (${pct(d.p)})` : ''), d.why === 'vuruldu' ? 'hit' : '');
  if (type === 'kill') fx.mark(d, 'kill');
  if (type === 'lock') log(`${num(d.distance, 1)} m yakında canlı var: lazer kapandı`, 'warn');
  if (type === 'unlock') log('Kilit açıldı, görev sürüyor');
  if (type === 'low') log('Pil azaldı, platforma dönüyor', 'warn');
  if (type === 'error') log(d.message, 'warn');
  if (type === 'state' && d.state === 'takeoff') log('Kalkış');
  if (type === 'state' && d.state === 'done') log('Görev tamamlandı, platformda');
}
function log(text, cls = '') { const li = document.createElement('li'), t = document.createElement('time'); t.textContent = clock(mission.t); li.className = cls; li.append(t, document.createTextNode(text)); $('log').prepend(li); while ($('log').children.length > 60) $('log').lastChild.remove(); }

// ---- zaman ---------------------------------------------------------------------
function advance(dt) {
  if (!mission.update(dt)) return false;
  wildlife.step(dt); visitors.step(dt); fx.step(dt); pose();
  return true;
}
let prev = 0, frame = 0, between = false;
function loop(now) {
  requestAnimationFrame(loop);
  // 120 Hz ekranda kareler 8 ve 17 ms arasında gidip gelmesin: sabit 60. Ara karede yalnız drone kamerası çalışır
  if (now - prev < 10.5) { between = true; if (sensors.tick()) composer.passes.at(-1).render(renderer, null, composer.readBuffer); return; }
  const gap = (now - prev) / 1000 || 0, real = Math.min(0.1, gap); prev = now;
  if (!between) sensors.tick();
  between = false;
  // Adım, geçen gerçek süreye eşittir: hareket ekran yenilemesiyle birebir akar
  if (!paused && real) { const n = Math.ceil(real * speed / STEP), dt = real * speed / n; for (let i = 0; i < n && advance(dt); i++); }
  render(real); pace(gap);
}

/**
 * Görünümün çim yoğunluğu ve netliği açılışta bir kez, ölçülerek seçilir: görev içinde
 * boy değiştirmek takılma yapar. Drone'un kendi kamerası her bilgisayarda aynı, tam yoğun çimi görür.
 */
let sharp = 1, lawn = Number(params.get('lawn')) || 1, shadowEvery = 2;
function calibrate() {
  const gl = renderer.getContext(), px = new Uint8Array(4), most = sharp;
  for (let round = 0; round < 4; round++) {
    const ms = [];
    for (let i = 0; i < 7; i++) { const t = performance.now(); render(STEP); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); ms.push(performance.now() - t); }
    const mid = ms.slice(1).sort((a, b) => a - b)[3];
    if (mid < 10) break;
    if (lawn > 0.45) { lawn = Math.max(0.45, lawn * Math.min(0.8, 9 / mid)); continue; }
    const want = Math.min(most, Math.max(0.8, sharp * Math.sqrt(9 / mid)));
    if (Math.abs(want - sharp) < 0.06) break;
    sharp = want; resize();
  }
}
/** Sonradan sürekli yetişilemezse (başka program ekran kartını yorarsa) en çok iki kez düşer. */
const times = []; let drops = 0;
function pace(gap) {
  if (gap <= 0 || gap > 0.25 || times.push(gap) < 180) return;
  const mid = times.sort((a, b) => a - b)[90]; times.length = 0;
  if (mid < 0.024 || drops++ >= 2) return;
  if (sharp > 0.85) { sharp = Math.max(0.8, sharp * 0.8); resize(); } else shadowEvery = 4;
}

function pose() {
  const b = mission.body, l = b.lens, r = drone.root, air = mission.airborne;
  r.position.set(l.x, l.y - LENS_Y, l.z); r.rotation.y = b.yaw;
  const s = Math.sin(b.yaw), c = Math.cos(b.yaw), fwd = b.acc.x * s + b.acc.z * c + (b.vel.x * s + b.vel.z * c) * 0.25, side = b.acc.x * c - b.acc.z * s;
  tilt.x += (fwd / 9.8 - tilt.x) * 0.2; tilt.z += (-side / 9.8 - tilt.z) * 0.2;
  // Merkez mercek: eğilirken kamera noktası yerinde kalır, optik kafa dengelidir
  drone.body.rotation.set(air ? tilt.x : 0, 0, air ? tilt.z : 0);
  const h = l.y - gardenHeight(l.x, l.z);
  garden.setWash(l.x, l.y, l.z, air ? mission.rotor * Math.max(0, Math.min(1, 1.5 - h * 0.75)) : 0);
}
const tilt = { x: 0, z: 0 };

function render(real) {
  if (!mission.t) pose();
  drone.update((real || STEP) * speed, mission.rotor);
  const lock = mission.lock > 0, firing = mission.state === 'fire';
  drone.setStatus(lock ? 0xff4f6d : firing ? 0x5e88ff : mission.target ? 0xffb627 : 0x19e3c8, firing ? 3 : 2);
  garden.setTime(mission.t);
  if (mission.target && !firing && cams.mode !== 'macro') { if (!fx.cursor) fx.target(mission.target); fx.cursor.position.set(mission.target.x, mission.target.y, mission.target.z); } else if (fx.cursor) fx.target(null);
  fx.marks.visible = $('marks').checked && cams.shot !== 'tick';
  const cam = cams.update(real || STEP, mission, scale), own = cams.mode === 'eye' || cams.mode === 'macro';
  drone.root.visible = !own; wildlife.setView(cam.position); garden.setView(cam.position, mission.airborne ? mission.body.pos : null, own || cams.shot === 'tick' ? 1 : lawn);
  renderer.shadowMap.autoUpdate = manualClock; if (frame % shadowEvery === 0) renderer.shadowMap.needsUpdate = true;
  composer.render(real || STEP); drone.root.visible = true;
  if (frame++ % 6 === 0 || manualClock) { hud(); drawMap(); }
}

// ---- ekran -----------------------------------------------------------------------
const NAMES = ['Diğer böcek', 'Akar', 'Kene', 'Alakasız'];
function bars() { $('bars').innerHTML = NAMES.map((n, i) => `<div class="${i === 2 ? 'tick' : ''}"><span>${n}</span><b>–</b><i></i></div>`).join(''); }
function drawLook(r) {
  const c = $('lookView'), g = c.getContext('2d'); g.drawImage(r.preview, 0, 0, c.width, c.height); r.preview.close();
  if (!r.probs) return;
  [...$('bars').children].forEach((d, i) => { d.children[1].textContent = pct(r.probs[i]); d.children[2].style.setProperty('--v', r.probs[i]); });
  const top = r.probs.indexOf(Math.max(...r.probs));
  $('verdict').textContent = !r.found ? 'Görüntüde canlı bulunamadı' : top === 2 ? (r.p >= mission.thresholds.t_high ? `Kene, yaklaşık ${num(r.sizeMm, 1)} mm` : 'Kene olabilir, ateş eşiğinin altında') : `${NAMES[top]}, ateş edilmez`;
}
function drawScan({ preview, targets }) {
  const c = $('scanView'), g = c.getContext('2d'); g.drawImage(preview, 0, 0, c.width, c.height); preview.close();
  g.strokeStyle = '#ffb627'; g.lineWidth = 2;
  for (const t of targets) g.strokeRect(t.u * c.width - 11, t.v * c.height - 11, 22, 22);
  $('scanInfo').textContent = targets.length ? `${targets.length} aday` : 'aday yok';
}

const painted = {}, mapC = $('map'), mg = mapC.getContext('2d'), base = document.createElement('canvas'); base.width = mapC.width; base.height = mapC.height;
const K = mapC.width / (GARDEN.x1 - GARDEN.x0), X = (x) => (x - GARDEN.x0) * K, Z = (z) => (z - GARDEN.z0) * K;
function mapBase() {
  const g = base.getContext('2d'); g.clearRect(0, 0, base.width, base.height); g.fillStyle = '#16233a'; g.fillRect(0, 0, base.width, base.height);
  const a = mission.area; g.strokeStyle = 'rgba(255,255,255,.25)'; g.setLineDash([6, 5]); g.strokeRect(X(a.x0), Z(a.z0), (a.x1 - a.x0) * K, (a.z1 - a.z0) * K); g.setLineDash([]);
  for (const o of OBSTACLES) { g.fillStyle = '#3a4a68'; g.beginPath(); g.arc(X(o.x), Z(o.z), o.r * K, 0, 6.3); g.fill(); }
  g.fillStyle = '#9aa5d8'; g.fillRect(X(DEVICE.x) - 4, Z(DEVICE.z) - 4, 8, 8);
}
function drawMap() {
  // Taranan hücreler haritaya bir kez işlenir
  const c = mission.coverage, s = c.cell * K;
  if (painted.of !== c) { painted.of = c; painted.cells = new Uint8Array(c.seen.length); painted.count = 0; }
  if (painted.count !== c.count) {
    const g = base.getContext('2d'); g.fillStyle = 'rgba(25,227,200,.27)'; painted.count = c.count;
    for (let k = 0; k < c.seen.length; k++) if (c.seen[k] && !painted.cells[k]) { painted.cells[k] = 1; g.fillRect(X(c.area.x0 + (k % c.nx) * c.cell), Z(c.area.z0 + Math.floor(k / c.nx) * c.cell), s, s); }
  }
  mg.drawImage(base, 0, 0);
  const dot = (p, r, col) => { mg.fillStyle = col; mg.beginPath(); mg.arc(X(p.x), Z(p.z), r, 0, 6.3); mg.fill(); };
  for (const q of mission.queue) dot(q, 6, '#ffb627'); if (mission.target) dot(mission.target, 6, '#ffb627');
  for (const k of mission.kills) dot(k, 6, '#ff4f6d');
  for (const v of visitors.list) dot(v, 7, '#fff');
  const p = mission.body.pos, a = mission.body.yaw; mg.save(); mg.translate(X(p.x), Z(p.z)); mg.rotate(-a); mg.fillStyle = '#fff'; mg.beginPath(); mg.moveTo(0, 12); mg.lineTo(-8, -8); mg.lineTo(8, -8); mg.fill(); mg.restore();
}

function hud() {
  const m = mission, h = m.body.lens.y - gardenHeight(m.body.pos.x, m.body.pos.z);
  $('stateTxt').textContent = m.label;
  $('stateSub').textContent = m.lock > 0 ? `lazer ${Math.ceil(m.lock)} sn kilitli` : m.state === 'inspect' && m.target ? `${m.target.tries + 1}. bakış, ${m.target.streak}/2 onay` : m.state === 'fire' ? `${m.target.fired}/${m.target.pulses} darbe` : '';
  $('stateDot').className = `dot ${m.lock > 0 ? 'lock' : m.state === 'fire' ? 'fire' : m.target ? 'warn' : ''}`;
  $('tAlt').textContent = `${num(h, 2)} m`; $('tSpd').textContent = `${num(m.airborne ? m.body.speed : 0, 1)} m/s`; $('tBat').textContent = pct(m.battery); $('tTime').textContent = clock(m.t);
  $('covTxt').textContent = `${pct(m.coverage.ratio)} tarandı`;
  const s = m.stats, rows = [['Drone’un bildirdiği'], ['Vurulan kene', s.kills], ['Yakından bakılan', s.inspected], ['Kene değil / kararsız', `${s.rejected} / ${s.unsure}`], ['Lazer darbesi', `${s.shots} (${num(s.joule, 1)} J)`], ['Güvenlik kilidi', s.locks],
    [testMode() ? 'Gerçekte olan (ölçüm)' : 'Gerçekte olan (sunum, ölçüm sayılmaz)'], ['Bahçedeki kene', truth.ticks], ['Ölen kene', truth.killed], ['Yanlışlıkla vurulan canlı', truth.wrong.size], ['Boşa giden darbe', truth.missed]];
  $('stats').innerHTML = rows.map(([k, v]) => (v === undefined ? `<dt class="head">${k}</dt>` : `<dt>${k}</dt><dd>${v}</dd>`)).join('');
}

function wire() {
  $('cams').addEventListener('click', (e) => { const b = e.target.closest('[data-cam]'); if (!b) return; for (const o of $('cams').children) { o.classList.toggle('active', o === b); o.setAttribute('aria-pressed', o === b); } cams.setMode(b.dataset.cam); });
  $('btnStart').addEventListener('click', () => { if (mission.state === 'done') newGarden(); if (mission.airborne) mission.abort(); else { mission.start(); $('btnStart').textContent = 'Platforma dön'; } });
  $('btnPause').addEventListener('click', () => { paused = !paused; $('btnPause').textContent = paused ? 'Sürdür' : 'Duraklat'; });
  $('btnYes').addEventListener('click', () => mission.approve(true)); $('btnNo').addEventListener('click', () => mission.approve(false));
  $('btnNew').addEventListener('click', () => { seed++; newGarden(); });
  for (const n of document.querySelectorAll('[name=mode],[name=area]')) n.addEventListener('change', newGarden);
  $('count').addEventListener('input', () => { $('countOut').textContent = $('count').value; }); $('count').addEventListener('change', newGarden);
  $('scale').addEventListener('input', () => { scale = Number($('scale').value); $('scaleOut').textContent = `${num(scale, scale % 1 ? 1 : 0)}×`; wildlife.setScale(scale); sensors.scale = mission.scale = scale; });
  $('model').addEventListener('change', newGarden);
  $('light').addEventListener('change', () => garden.setLight($('light').value)); $('speed').addEventListener('change', () => { speed = Number($('speed').value); });
  $('manual').addEventListener('change', () => { mission.manual = $('manual').checked; });
  for (const b of document.querySelectorAll('[data-visit]')) b.addEventListener('click', () => visitors.spawn(b.dataset.visit));
}

boot().catch((e) => { console.error(e); fail(`${e.message}. Sunucunun çalıştığından emin olup sayfayı yenile.`); });
