import * as THREE from '../vendor/three.module.min.js';

// ============================================================================
// Drone kameraları (sensors.js). Sahneyi drone'un merceğinden gerçek çözünürlükte
// çizer, pikselleri geri okur, adayları görüntüden bulur ve kırpıntıları yapay
// zekâya yollar. Canlıların benzetimdeki yerini kullanmaz; uzaklığı da lazer
// mesafe ölçer gibi sahnenin derinliğinden okur.
// ============================================================================

export const SCAN_FOV = 34.4;                     // dikey; 50 cm'de 55 × 31 cm
const LOOK_PX = 1024, RANGE_PX = 4, MAX_RANGE = 12;

/** Ekranla aynı renkte (ton eşlemeli sRGB) çizilen, okunabilir hedef. */
function colorTarget(w, h, samples) {
  const rt = new THREE.WebGLRenderTarget(w, h, { samples, type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false });
  rt.texture.internalFormat = 'RGBA8'; rt.texture.colorSpace = THREE.SRGBColorSpace; rt.isXRRenderTarget = true;
  return rt;
}

export class Sensors {
  constructor({ renderer, scene, garden, hidden, resolution = 3840 }) {
    Object.assign(this, { renderer, scene, garden, hidden });
    this.scale = 1; this.onScan = this.onLook = () => {};
    this.scanCam = new THREE.PerspectiveCamera(SCAN_FOV, 16 / 9, 0.05, 6);
    this.lookCam = new THREE.PerspectiveCamera(5, 1, 0.05, 6);
    this.rangeCam = new THREE.PerspectiveCamera(0.15, 1, 0.04, 1.6);
    this.lookRT = colorTarget(LOOK_PX, LOOK_PX, 4);
    this.rangeRT = new THREE.WebGLRenderTarget(RANGE_PX * MAX_RANGE, RANGE_PX, { depthTexture: new THREE.DepthTexture(RANGE_PX * MAX_RANGE, RANGE_PX, THREE.UnsignedIntType) });
    this.rangeRT.scissorTest = true;
    this.depthRT = new THREE.WebGLRenderTarget(RANGE_PX * MAX_RANGE, RANGE_PX, { type: THREE.FloatType });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { d: { value: this.rangeRT.depthTexture } }, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D d; varying vec2 v; void main(){ gl_FragColor = vec4(texture2D(d, v).r, 0.0, 0.0, 1.0); }',
    }));
    this.quadScene = new THREE.Scene(); this.quadScene.add(this.quad); this.quadCam = new THREE.Camera();
    this.setResolution(resolution);
    this.worker = new Worker(new URL('./detector_worker.js', import.meta.url), { type: 'module' });
    this.jobs = new Map(); this.jobId = 0; this.pool = new Map();
    this.worker.onmessage = ({ data }) => { const j = this.jobs.get(data.id); this.jobs.delete(data.id); if (data.buf) this.give(data.buf); if (data.error) j.reject(new Error(data.error)); else j.resolve(data); };
    this.worker.onerror = (e) => { for (const j of this.jobs.values()) j.reject(new Error(`Görüntü işleyici: ${e.message}`)); this.jobs.clear(); };
  }

  setResolution(w) { this.scanRT?.dispose(); this.scanRT = colorTarget(w, Math.round(w * 9 / 16), 4); }
  take(n) { return this.pool.get(n)?.pop() || new Uint8Array(n); }
  give(buf) { const n = buf.byteLength; if (!this.pool.has(n)) this.pool.set(n, []); if (this.pool.get(n).length < 8) this.pool.get(n).push(new Uint8Array(buf)); }
  post(msg, transfer) { const id = ++this.jobId; return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject }); this.worker.postMessage({ id, ...msg }, transfer); }); }

  /** Kendi gövdemizi, işaretleri ve ışını gizleyip sahneyi hedefe çizer. */
  pass(draw, eye) {
    const r = this.renderer, shown = this.hidden.map((o) => o.visible), rt = r.getRenderTarget(), auto = r.shadowMap.autoUpdate;
    this.hidden.forEach((o) => { o.visible = false; }); r.shadowMap.autoUpdate = false;
    this.garden.setView(eye);
    draw(r);
    r.setRenderTarget(rt); r.shadowMap.autoUpdate = auto; this.hidden.forEach((o, i) => { o.visible = shown[i]; });
  }

  async shoot(rt, cam) {
    this.pass((r) => { r.setRenderTarget(rt); r.render(this.scene, cam); }, cam.position);
    const px = this.take(rt.width * rt.height * 4);
    await this.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height, px);
    return px.buffer;
  }

  /** Mesafe ölçer: verilen doğrultulardaki ilk yüzeyin noktaları. */
  async range(eye, dirs) {
    const cam = this.rangeCam, n = Math.min(MAX_RANGE, dirs.length), rt = this.rangeRT;
    cam.position.copy(eye); cam.up.set(1, 0, 0);
    this.pass((r) => {
      for (let i = 0; i < n; i++) {
        cam.lookAt(eye.x + dirs[i].x, eye.y + dirs[i].y, eye.z + dirs[i].z);
        rt.viewport.set(i * RANGE_PX, 0, RANGE_PX, RANGE_PX); rt.scissor.copy(rt.viewport);
        r.setRenderTarget(rt); r.render(this.scene, cam);
      }
      r.setRenderTarget(this.depthRT); r.render(this.quadScene, this.quadCam);
    }, eye);
    const W = RANGE_PX * MAX_RANGE, px = new Float32Array(W * RANGE_PX * 4);
    await this.renderer.readRenderTargetPixelsAsync(this.depthRT, 0, 0, W, RANGE_PX, px);
    const { near, far } = cam;
    return dirs.slice(0, n).map((d, i) => {
      const v = [];
      for (let y = 0; y < RANGE_PX; y++) for (let x = 0; x < RANGE_PX; x++) v.push(px[(y * W + i * RANGE_PX + x) * 4]);
      v.sort((a, b) => a - b);
      const z = near * far / (far - v[v.length >> 1] * (far - near));
      return new THREE.Vector3().copy(d).multiplyScalar(z).add(eye);
    });
  }

  ray(cam, px, py, W, H) { return new THREE.Vector3(px / W * 2 - 1, 1 - py / H * 2, 0.5).unproject(cam).sub(cam.position).normalize(); }

  async scan(lens, yaw) {
    const cam = this.scanCam.clone(), rt = this.scanRT, ground = this.garden.height(lens.x, lens.z);
    cam.position.set(lens.x, lens.y, lens.z); cam.up.set(Math.sin(yaw), 0, Math.cos(yaw)); cam.lookAt(lens.x, lens.y - 1, lens.z); cam.updateMatrixWorld();
    const pxPerMm = rt.height / (2 * Math.tan(SCAN_FOV * Math.PI / 360) * (lens.y - ground) * 1000), scale = this.scale;
    const buf = await this.shoot(rt, cam);
    const res = await this.post({ type: 'scan', buf, W: rt.width, H: rt.height, pxPerMm, scale }, [buf]);
    const found = res.found.filter((c) => c.score > 0), eye = cam.position;
    const pts = found.length ? await this.range(eye, found.map((c) => this.ray(cam, c.x, c.y, rt.width, rt.height))) : [];
    const targets = found.map((c, i) => ({ x: pts[i].x, y: pts[i].y, z: pts[i].z, sizeMm: c.sizeMm, score: c.score, u: c.x / rt.width, v: c.y / rt.height }));
    this.onScan({ preview: res.preview, targets, pxPerMm });
    return { targets };
  }

  /** Dar açılı kare + leke + (istenirse) yapay zekâ kırpıntısı. */
  async close(lens, t, spanMm, classify) {
    const cam = this.lookCam.clone(), eye = cam.position.set(lens.x, lens.y, lens.z), dist = eye.distanceTo(t), span = spanMm * this.scale / 1000;
    cam.fov = 2 * Math.atan(span / 2 / dist) * 180 / Math.PI; cam.up.set(0, 0, -1); cam.lookAt(t.x, t.y, t.z); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    const buf = await this.shoot(this.lookRT, cam);
    const res = await this.post({ type: 'look', buf, W: LOOK_PX, pxPerMm: LOOK_PX / (span * 1000), scale: this.scale, classify }, [buf]);
    return { ...res, eye, dir: this.ray(cam, res.x, res.y, LOOK_PX, LOOK_PX) };
  }

  /** Her çekimin iki kadrajını modele sorar. Kadrajlar kenede uzlaşırsa yükseği, uzlaşmazsa düşüğü geçerlidir. */
  async ai(shots) {
    const images = shots.flatMap((s) => s.b64);
    const r = await fetch('/api/drone/classify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ images }) });
    if (!r.ok) throw new Error(`Yapay zekâ yanıt vermedi (${r.status})`);
    const { probs } = await r.json(); let k = 0;
    return shots.map((s) => { const own = probs.slice(k, k += s.b64.length); const by = own.map((q, i) => i).sort((a, b) => own[a][2] - own[b][2]); s.pick = own[by[0]][2] >= 0.35 ? by.at(-1) : by[0]; return own[s.pick]; });
  }

  async looks(lens, targets) {
    const shots = await Promise.all(targets.map((t) => this.close(lens, t, Math.min(32, Math.max(20, t.sizeMm * 5)), true)));
    const probs = await this.ai(shots);
    const out = shots.map((s, i) => {
      const k = (targets[i].y - s.eye.y) / s.dir.y;
      return { found: s.found, p: probs[i][2], probs: probs[i], sizeMm: s.sizeMm, x: s.eye.x + s.dir.x * k, y: targets[i].y, z: s.eye.z + s.dir.z * k };
    });
    const top = out.reduce((b, o, i) => (o.found && o.p > (out[b]?.p ?? -1) ? i : b), 0);
    this.onLook({ preview: shots[top].previews[shots[top].pick], ...out[top], quick: true });
    return out;
  }

  /** Hedefe kilitli yakın kamera. track: yalnız konum ve koyuluk, yapay zekâ yok. */
  async inspect(lens, t, track = false) {
    const s = await this.close(lens, t, Math.min(32, Math.max(18, t.sizeMm * 4)), !track);
    const flat = () => s.eye.clone().addScaledVector(s.dir, (t.y - s.eye.y) / s.dir.y);
    const [[pt], probs] = await Promise.all([track ? [flat()] : this.range(s.eye, [s.dir]), track ? null : this.ai([s])]);
    // Ölçüm bir yaprağa denk geldiyse eski yükseklik geçerlidir
    if (Math.abs(pt.y - t.y) > 0.012 * this.scale && t.tries) pt.copy(flat());
    const out = { found: s.found, p: probs ? probs[0][2] : 0, probs: probs?.[0], x: pt.x, y: pt.y, z: pt.z, sizeMm: s.sizeMm, dark: s.dark };
    this.onLook({ preview: s.previews[s.pick ?? s.previews.length - 1], ...out, track });
    return out;
  }
}
