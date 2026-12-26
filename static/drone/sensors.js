import * as THREE from '../vendor/three.module.min.js';

// ============================================================================
// Drone kameraları (sensors.js). Sahneyi drone'un merceğinden gerçek çözünürlükte
// çizer, pikselleri ayrı iş parçacığında okur, adayları görüntüden bulur ve kırpıntıları yapay
// zekâya yollar. Canlıların benzetimdeki yerini kullanmaz; uzaklığı da lazer
// mesafe ölçer gibi sahnenin derinliğinden okur.
// ============================================================================

/** Ekran tuvali en az bu kadar olmalı: çekimler onun arka yüzünden alınır. */
export const MIN_CANVAS = { w: 1920, h: 1080 };
export const SCAN_FOV = 34.4;                     // dikey; 50 cm'de 55 × 31 cm
const MIN_SCORE = -2;                             // aday sıralama puanı; daha yükseği nimfleri eler, hızlı bakışta yer var
const LOOK_PX = 1024, RANGE_W = 1024, RANGE_H = 576, SPOT = 4, MAX_RANGE = 12;

/** Görünüm penceresiyle aynı biçimde (doğrusal, kenarı yumuşatılmış) çizim hedefi: aynı gölgelendiriciler kullanılır. */
const drawTarget = (w, h) => new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType });
const FULL = 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }';
const quad = (uniforms, fragmentShader) => { const s = new THREE.Scene(), m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms, vertexShader: FULL, fragmentShader, depthTest: false, depthWrite: false })); m.frustumCulled = false; s.add(m); return { scene: s, u: uniforms }; };

export class Sensors {
  constructor({ renderer, scene, garden, hidden, laserLight = null, resolution = 3840, live = true }) {
    Object.assign(this, { renderer, scene, garden, hidden, laserLight, live });
    this.scale = 1; this.model = 'photo'; this.onScan = this.onLook = () => {}; this.waiting = [];
    this.scanCam = new THREE.PerspectiveCamera(SCAN_FOV, 16 / 9, 0.05, 6);
    this.lookCam = new THREE.PerspectiveCamera(5, 1, 0.05, 6);
    this.lookRT = drawTarget(LOOK_PX, LOOK_PX);
    this.rangeRT = new THREE.WebGLRenderTarget(RANGE_W, RANGE_H, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(RANGE_W, RANGE_H, THREE.UnsignedIntType) });
    // Renk: her k×k piksel ton eşlemesinden sonra ortalanır (kamera algılayıcısındaki gözek birleştirme)
    this.develop = quad({ t: { value: null }, k: { value: 1 } }, `uniform sampler2D t; uniform int k;
      void main(){ vec3 s = vec3(0.0); ivec2 o = ivec2(gl_FragCoord.xy) * k;
        for (int j = 0; j < k; j++) for (int i = 0; i < k; i++) s += linearToOutputTexel(vec4(toneMapping(texelFetch(t, o + ivec2(i, j), 0).rgb), 1.0)).rgb;
        gl_FragColor = vec4(s / float(k * k), 1.0); }`);
    this.spots = quad({ d: { value: this.rangeRT.depthTexture }, p: { value: Array.from({ length: MAX_RANGE }, () => new THREE.Vector2()) }, stride: { value: 1 } }, `uniform highp sampler2D d; uniform vec2 p[${MAX_RANGE}]; uniform float stride;
      void main(){ ivec2 c = ivec2(gl_FragCoord.xy); vec2 at = p[c.x / ${SPOT}] + (vec2(c.x % ${SPOT}, c.y) - 1.5) * stride;
        vec3 e = fract(min(texelFetch(d, ivec2(clamp(at, vec2(0.0), vec2(${RANGE_W - 1}, ${RANGE_H - 1}))), 0).r, 0.9999999) * vec3(1.0, 255.0, 65025.0)); e.xy -= e.yz / 255.0; gl_FragColor = vec4(e, 1.0); }`);
    this.quadCam = new THREE.Camera();
    this.setResolution(resolution);
    this.jobs = new Map(); this.jobId = 0;
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2));
    this.workers = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./detector_worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => { const j = this.jobs.get(data.id); this.jobs.delete(data.id); if (data.error) j.reject(new Error(data.error)); else j.resolve(data); };
      w.onerror = (e) => { for (const j of this.jobs.values()) j.reject(new Error(`Görüntü işleyici: ${e.message}`)); this.jobs.clear(); };
      return w;
    });
  }

  setResolution(w) { this.resolution = w; this.scanRTs?.forEach((s) => { s.rt.dispose(); }); this.scanRTs = new Map(); }
  /** Algılayıcı boyu ve gözek birleştirme: bulucunun çalıştığı ≈3,4 px/mm'ye ekran kartında inilir. */
  scanTarget(heightM) {
    const w = this.scale >= 2 ? Math.min(1920, this.resolution) : this.resolution, h = Math.round(w * 9 / 16);
    const mm = h / (2 * Math.tan(SCAN_FOV * Math.PI / 360) * heightM * 1000), k = Math.min(4, Math.max(1, Math.round(mm * this.scale / 3.4))), key = `${w}/${k}`;
    if (!this.scanRTs.has(key)) this.scanRTs.set(key, { rt: drawTarget(w, h), W: Math.floor(w / k), H: Math.floor(h / k), k });
    return { ...this.scanRTs.get(key), pxPerMm: mm / k };
  }

  /** Canlı ekranda her kareye en çok bir çekim düşer; çekim, ekran çiziminden hemen önce ve aynı anda yapılır. */
  slot(draw) { return this.live && !document.hidden ? new Promise((ok, no) => this.waiting.push(() => { try { ok(draw()); } catch (e) { no(e); } })) : Promise.resolve(draw()); }
  /** @returns bu karede çekim yapıldı mı */
  tick() { const go = this.waiting.shift(); go?.(); return !!go; }

  /**
   * Çekimi ekran tuvalinin arka yüzüne basıp anlık görüntüsünü alır; pikselleri
   * işleyici kendi iş parçacığında okur. Ana akış ekran kartını hiç beklemez.
   * Hemen ardından gelen ekran çizimi arka yüzün üstünü örter.
   */
  snap(pass, w, h) {
    const r = this.renderer, c = r.domElement;
    if (w > c.width || h > c.height) throw new Error(`Ekran tuvali çekimden küçük (${c.width}×${c.height})`);
    r.setRenderTarget(null); r.setViewport(0, 0, w, h); r.render(pass.scene, this.quadCam); r.setViewport(0, 0, c.width, c.height);
    return createImageBitmap(c, 0, c.height - h, w, h, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  }

  post(msg, transfer) { const id = ++this.jobId; return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject }); this.workers[id % this.workers.length].postMessage({ id, ...msg }, transfer); }); }

  /** Kendi gövdemizi, işaretleri ve ışını gizleyip sahneyi hedefe çizer. Kameranın önündeki süzgeç 445 nm'yi geçirmez: lazer parıltısı ölçümü bozmaz. */
  pass(draw, eye) {
    const r = this.renderer, shown = this.hidden.map((o) => o.visible), rt = r.getRenderTarget(), { autoUpdate, needsUpdate } = r.shadowMap;
    const glow = this.laserLight?.intensity; if (glow) this.laserLight.intensity = 0;                // görünürlüğü değişmez: ışık sayısı gölgelendiricileri yeniler
    this.hidden.forEach((o) => { o.visible = false; }); r.shadowMap.autoUpdate = r.shadowMap.needsUpdate = false;
    this.garden.setView(eye); this.garden.setFar(false);
    draw(r);
    if (glow) this.laserLight.intensity = glow;
    r.setRenderTarget(rt); Object.assign(r.shadowMap, { autoUpdate, needsUpdate }); this.garden.setFar(true); this.hidden.forEach((o, i) => { o.visible = shown[i]; });
  }

  shoot(rt, W, H, cam, k = 1) {
    return this.slot(() => {
      let shot;
      this.pass((r) => {
        r.setRenderTarget(rt); r.render(this.scene, cam);
        this.develop.u.t.value = rt.texture; this.develop.u.k.value = k; shot = this.snap(this.develop, W, H);
      }, cam.position);
      return shot;
    });
  }

  /** Mesafe ölçer: kameranın gördüğü noktalarda (u, v: 0-1, sol üstten) ilk yüzeyin yeri. */
  async range(cam, spots) {
    const n = Math.min(MAX_RANGE, spots.length), rt = this.rangeRT, w = Math.round(RANGE_H * cam.aspect), W = SPOT * MAX_RANGE;
    const bmp = await this.slot(() => {
      let shot; const { p, stride } = this.spots.u;
      rt.viewport.set(0, 0, w, RANGE_H); stride.value = cam.fov < 15 ? 5 : 1;
      for (let i = 0; i < n; i++) p.value[i].set(spots[i].u * w, (1 - spots[i].v) * RANGE_H);
      this.pass((r) => { r.setRenderTarget(rt); r.render(this.scene, cam); shot = this.snap(this.spots, W, SPOT); }, cam.position);
      return shot;
    });
    const { px } = await this.post({ type: 'read', bmp, W, H: SPOT }, [bmp]), at = (i) => px[i] / 255 + px[i + 1] / 65025 + px[i + 2] / 16581375;
    const { near, far } = cam, fwd = cam.getWorldDirection(new THREE.Vector3());
    return spots.slice(0, n).map((p, i) => {
      const v = [];
      for (let y = 0; y < SPOT; y++) for (let x = 0; x < SPOT; x++) v.push(at((y * W + i * SPOT + x) * 4));
      v.sort((a, b) => a - b);
      const z = near * far / (far - v[v.length >> 1] * (far - near)), d = this.ray(cam, p.u, p.v, 1, 1);
      return d.multiplyScalar(z / d.dot(fwd)).add(cam.position);
    });
  }

  ray(cam, px, py, W, H) { return new THREE.Vector3(px / W * 2 - 1, 1 - py / H * 2, 0.5).unproject(cam).sub(cam.position).normalize(); }

  async scan(lens, yaw) {
    const cam = this.scanCam.clone(), scale = this.scale, { rt, W, H, k, pxPerMm } = this.scanTarget(lens.y - this.garden.height(lens.x, lens.z));
    cam.position.set(lens.x, lens.y, lens.z); cam.up.set(Math.sin(yaw), 0, Math.cos(yaw)); cam.lookAt(lens.x, lens.y - 1, lens.z); cam.updateMatrixWorld();
    const bmp = await this.shoot(rt, W, H, cam, k);
    const res = await this.post({ type: 'scan', bmp, W, H, pxPerMm, scale }, [bmp]);
    const found = res.found.filter((c) => c.score > MIN_SCORE).map((c) => ({ ...c, u: c.x / W, v: c.y / H }));
    const pts = found.length ? await this.range(cam, found) : [];
    const targets = found.map((c, i) => ({ x: pts[i].x, y: pts[i].y, z: pts[i].z, sizeMm: c.sizeMm, score: c.score, u: c.u, v: c.v }));
    this.onScan({ preview: res.preview, targets, pxPerMm });
    return { targets };
  }

  /** Dar açılı kare + leke + (istenirse) yapay zekâ kırpıntısı. */
  async close(lens, t, spanMm, classify) {
    const cam = this.lookCam.clone(), eye = cam.position.set(lens.x, lens.y, lens.z), dist = eye.distanceTo(t), span = spanMm * this.scale / 1000;
    cam.fov = 2 * Math.atan(span / 2 / dist) * 180 / Math.PI; cam.up.set(0, 0, -1); cam.lookAt(t.x, t.y, t.z); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    const bmp = await this.shoot(this.lookRT, LOOK_PX, LOOK_PX, cam);
    const res = await this.post({ type: 'look', bmp, W: LOOK_PX, pxPerMm: LOOK_PX / (span * 1000), scale: this.scale, classify }, [bmp]);
    return { ...res, eye, cam, dir: this.ray(cam, res.x, res.y, LOOK_PX, LOOK_PX) };
  }

  /** Her çekimin iki kadrajını modele sorar. Kadrajlar kenede uzlaşırsa yükseği, uzlaşmazsa düşüğü geçerlidir. */
  async ai(shots) {
    const images = shots.flatMap((s) => s.b64);
    const r = await fetch('/api/drone/classify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ images, model: this.model }) });
    if (!r.ok) throw new Error(`Yapay zekâ yanıt vermedi (${r.status})`);
    const { probs } = await r.json(); let k = 0;
    return shots.map((s) => { const own = probs.slice(k, k += s.b64.length); const by = own.map((q, i) => i).sort((a, b) => own[a][2] - own[b][2]); s.pick = own[by[0]][2] >= 0.35 ? by.at(-1) : by[0]; s.best = by.at(-1); s.own = own; return own[s.pick]; });
  }

  /** Lekenin ortası ile çevresinde sekiz nokta ölçülür: çevreden yükselmeyen leke canlı değil, zeminin desenidir. */
  async profile(s, t) {
    const span = 2 * Math.tan(s.cam.fov * Math.PI / 360) * s.eye.distanceTo(t) * 1000 / this.scale, ring = Math.max(2.2, s.sizeMm * 0.85) / span, u = s.x / LOOK_PX, v = s.y / LOOK_PX;
    const [pt, ...around] = await this.range(s.cam, [{ u, v }, ...Array.from({ length: 8 }, (_, i) => ({ u: u + Math.cos(i * 0.785) * ring, v: v + Math.sin(i * 0.785) * ring }))]);
    return { pt, relief: (pt.y - around.map((q) => q.y).sort((a, b) => a - b)[2]) * 1000 / this.scale };      // mm; en alçak üçüncü nokta: yapraklar zemini yüksek göstermesin
  }

  async looks(lens, targets) {
    const shots = await Promise.all(targets.map((t) => this.close(lens, t, Math.min(32, Math.max(20, t.sizeMm * 5)), true)));
    const [probs, forms] = await Promise.all([this.ai(shots), Promise.all(shots.map((s, i) => (s.found ? this.profile(s, targets[i]) : { relief: null })))]);
    const out = shots.map((s, i) => {
      const k = (targets[i].y - s.eye.y) / s.dir.y;
      return { found: s.found, p: probs[i][2], probs: probs[i], sizeMm: s.sizeMm, relief: forms[i].relief, x: s.eye.x + s.dir.x * k, y: targets[i].y, z: s.eye.z + s.dir.z * k };
    });
    const top = out.reduce((b, o, i) => (o.found && o.p > (out[b]?.p ?? -1) ? i : b), 0);
    this.onLook({ preview: shots[top].previews[shots[top].pick], ...out[top], quick: true });
    return out;
  }

  /** Hedefe kilitli yakın kamera. track: yalnız konum ve koyuluk, yapay zekâ yok. */
  async inspect(lens, t, track = false) {
    const s = await this.close(lens, t, t.wide ? 40 : Math.min(32, Math.max(18, t.sizeMm * 4)), !track);      // az önce kaybolduysa daha geniş bakar
    const flat = () => s.eye.clone().addScaledVector(s.dir, (t.y - s.eye.y) / s.dir.y);
    const [m, probs] = await Promise.all([track ? { pt: flat(), relief: null } : this.profile(s, t), track ? null : this.ai([s])]), { pt, relief } = m;
    // Ölçüm bir yaprağa denk geldiyse eski yükseklik geçerlidir
    if (Math.abs(pt.y - t.y) > 0.012 * this.scale && t.tries) pt.copy(flat());
    if (relief > 0.8 && s.found) s.pick = s.best;                    // zeminden yükselen bir cisim: yanlış alarmın asıl kaynağı olan toprak deseni elendi
    const out = { found: s.found, p: probs ? s.own[s.pick][2] : 0, probs: probs && s.own[s.pick], x: pt.x, y: pt.y, z: pt.z, sizeMm: s.sizeMm, dark: s.dark, relief };
    this.onLook({ preview: s.previews[s.pick ?? s.previews.length - 1], ...out, track });
    return out;
  }
}
