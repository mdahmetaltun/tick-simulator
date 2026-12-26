import * as THREE from '../vendor/three.module.min.js';

// ============================================================================
// Drone kameraları (sensors.js). Sahneyi drone'un merceğinden gerçek çözünürlükte
// çizer, pikselleri geri okur, adayları görüntüden bulur ve kırpıntıları yapay
// zekâya yollar. Canlıların benzetimdeki yerini kullanmaz; uzaklığı da lazer
// mesafe ölçer gibi sahnenin derinliğinden okur.
// ============================================================================

export const SCAN_FOV = 34.4;                     // dikey; 50 cm'de 55 × 31 cm
const LOOK_PX = 1024, RANGE_W = 1024, RANGE_H = 576, SPOT = 4, MAX_RANGE = 12;

/** Görünüm penceresiyle aynı biçimde (doğrusal, kenarı yumuşatılmış) çizim hedefi: aynı gölgelendiriciler kullanılır. */
const drawTarget = (w, h) => new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType });
/** Ekranla aynı renkte (ton eşlemeli sRGB), okunabilir hedef. */
function readTarget(w, h) {
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false });
  rt.texture.internalFormat = 'RGBA8'; rt.texture.colorSpace = THREE.SRGBColorSpace; rt.isXRRenderTarget = true;
  return rt;
}
const FULL = 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }';
const quad = (uniforms, fragmentShader) => { const s = new THREE.Scene(), m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms, vertexShader: FULL, fragmentShader, depthTest: false, depthWrite: false })); m.frustumCulled = false; s.add(m); return { scene: s, u: uniforms }; };

export class Sensors {
  constructor({ renderer, scene, garden, hidden, resolution = 3840, live = true }) {
    Object.assign(this, { renderer, scene, garden, hidden, live });
    this.scale = 1; this.onScan = this.onLook = () => {}; this.waiting = []; this.reads = []; this.buffers = new Map();
    this.scanCam = new THREE.PerspectiveCamera(SCAN_FOV, 16 / 9, 0.05, 6);
    this.lookCam = new THREE.PerspectiveCamera(5, 1, 0.05, 6);
    this.lookRT = drawTarget(LOOK_PX, LOOK_PX); this.lookOut = readTarget(LOOK_PX, LOOK_PX);
    this.rangeRT = new THREE.WebGLRenderTarget(RANGE_W, RANGE_H, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(RANGE_W, RANGE_H, THREE.UnsignedIntType) });
    this.depthRT = new THREE.WebGLRenderTarget(SPOT * MAX_RANGE, SPOT, { type: THREE.FloatType, depthBuffer: false });
    // Renk: her k×k piksel ton eşlemesinden sonra ortalanır (kamera algılayıcısındaki gözek birleştirme)
    this.develop = quad({ t: { value: null }, k: { value: 1 } }, `uniform sampler2D t; uniform int k;
      void main(){ vec3 s = vec3(0.0); ivec2 o = ivec2(gl_FragCoord.xy) * k;
        for (int j = 0; j < k; j++) for (int i = 0; i < k; i++) s += linearToOutputTexel(vec4(toneMapping(texelFetch(t, o + ivec2(i, j), 0).rgb), 1.0)).rgb;
        gl_FragColor = vec4(s / float(k * k), 1.0); }`);
    this.spots = quad({ d: { value: this.rangeRT.depthTexture }, p: { value: Array.from({ length: MAX_RANGE }, () => new THREE.Vector2()) }, stride: { value: 1 } }, `uniform highp sampler2D d; uniform vec2 p[${MAX_RANGE}]; uniform float stride;
      void main(){ ivec2 c = ivec2(gl_FragCoord.xy); vec2 at = p[c.x / ${SPOT}] + (vec2(c.x % ${SPOT}, c.y) - 1.5) * stride;
        gl_FragColor = vec4(texelFetch(d, ivec2(clamp(at, vec2(0.0), vec2(${RANGE_W - 1}, ${RANGE_H - 1}))), 0).r, 0.0, 0.0, 1.0); }`);
    this.quadCam = new THREE.Camera();
    this.setResolution(resolution);
    this.jobs = new Map(); this.jobId = 0; this.pool = new Map();
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2));
    this.workers = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./detector_worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => { const j = this.jobs.get(data.id); this.jobs.delete(data.id); if (data.buf) this.give(data.buf); if (data.error) j.reject(new Error(data.error)); else j.resolve(data); };
      w.onerror = (e) => { for (const j of this.jobs.values()) j.reject(new Error(`Görüntü işleyici: ${e.message}`)); this.jobs.clear(); };
      return w;
    });
  }

  setResolution(w) { this.resolution = w; this.scanRTs?.forEach((s) => { s.rt.dispose(); s.out.dispose(); }); this.scanRTs = new Map(); }
  /** Algılayıcı boyu ve gözek birleştirme: bulucunun çalıştığı ≈3,4 px/mm'ye ekran kartında inilir. */
  scanTarget(heightM) {
    const w = this.scale >= 2 ? Math.min(1920, this.resolution) : this.resolution, h = Math.round(w * 9 / 16);
    const mm = h / (2 * Math.tan(SCAN_FOV * Math.PI / 360) * heightM * 1000), k = Math.min(4, Math.max(1, Math.round(mm * this.scale / 3.4))), key = `${w}/${k}`;
    if (!this.scanRTs.has(key)) this.scanRTs.set(key, { rt: drawTarget(w, h), out: readTarget(Math.floor(w / k), Math.floor(h / k)), k });
    return { ...this.scanRTs.get(key), pxPerMm: mm / k };
  }

  /** Canlı ekranda her kareye en çok bir kamera çekimi düşer; görüntü duraklamaz. */
  slot() { return this.live && !document.hidden ? new Promise((r) => this.waiting.push(r)) : null; }
  tick() {
    // Aynı karede ya hazır bir görüntü okunur ya da yeni çekim yapılır
    const gl = this.renderer.getContext(), i = this.reads.findIndex((r) => gl.getSyncParameter(r.sync, gl.SYNC_STATUS) === gl.SIGNALED);
    if (i >= 0) this.collect(this.reads.splice(i, 1)[0]); else this.waiting.shift()?.();
  }

  /**
   * Bağlı hedefi ekran kartı belleğine kopyalatır; kopya bitince okur. Tamponlar
   * yeniden kullanılır: tarayıcı ancak o zaman ana akışı durdurmadan okuyabilir.
   */
  read(w, h, out, type) {
    const gl = this.renderer.getContext(), size = out.byteLength, buf = this.buffers.get(size)?.pop() || gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    if (!buf.size) { gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ); buf.size = size; }
    gl.readPixels(0, 0, w, h, gl.RGBA, type, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const job = { buf, out, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) }; gl.flush();
    return new Promise((resolve) => {
      job.resolve = resolve;
      if (this.live) { this.reads.push(job); return; }
      const poll = () => { if (gl.clientWaitSync(job.sync, 0, 0) === gl.TIMEOUT_EXPIRED) setTimeout(poll, 4); else this.collect(job); };
      setTimeout(poll);
    });
  }
  collect({ buf, out, sync, resolve }) {
    const gl = this.renderer.getContext(); gl.deleteSync(sync);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    if (!this.buffers.has(buf.size)) this.buffers.set(buf.size, []); this.buffers.get(buf.size).push(buf);
    resolve(out);
  }

  take(n) { return this.pool.get(n)?.pop() || new Uint8Array(n); }
  give(buf) { const n = buf.byteLength; if (!this.pool.has(n)) this.pool.set(n, []); if (this.pool.get(n).length < 8) this.pool.get(n).push(new Uint8Array(buf)); }
  post(msg, transfer) { const id = ++this.jobId; return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject }); this.workers[id % this.workers.length].postMessage({ id, ...msg }, transfer); }); }

  /** Kendi gövdemizi, işaretleri ve ışını gizleyip sahneyi hedefe çizer. */
  pass(draw, eye) {
    const r = this.renderer, shown = this.hidden.map((o) => o.visible), rt = r.getRenderTarget(), { autoUpdate, needsUpdate } = r.shadowMap;
    this.hidden.forEach((o) => { o.visible = false; }); r.shadowMap.autoUpdate = r.shadowMap.needsUpdate = false;
    this.garden.setView(eye); this.garden.setFar(false);
    draw(r);
    r.setRenderTarget(rt); Object.assign(r.shadowMap, { autoUpdate, needsUpdate }); this.garden.setFar(true); this.hidden.forEach((o, i) => { o.visible = shown[i]; });
  }

  async shoot(rt, out, cam, k = 1) {
    await this.slot();
    const px = this.take(out.width * out.height * 4), gl = this.renderer.getContext(); let done;
    this.pass((r) => {
      r.setRenderTarget(rt); r.render(this.scene, cam);
      this.develop.u.t.value = rt.texture; this.develop.u.k.value = k; r.setRenderTarget(out); r.render(this.develop.scene, this.quadCam);
      done = this.read(out.width, out.height, px, gl.UNSIGNED_BYTE);
    }, cam.position);
    await done;
    return px.buffer;
  }

  /** Mesafe ölçer: kameranın gördüğü noktalarda (u, v: 0-1, sol üstten) ilk yüzeyin yeri. */
  async range(cam, spots) {
    await this.slot();
    const n = Math.min(MAX_RANGE, spots.length), rt = this.rangeRT, w = Math.round(RANGE_H * cam.aspect), W = SPOT * MAX_RANGE;
    rt.viewport.set(0, 0, w, RANGE_H);
    for (let i = 0; i < n; i++) this.spots.u.p.value[i].set(spots[i].u * w, (1 - spots[i].v) * RANGE_H);
    this.spots.u.stride.value = cam.fov < 15 ? 5 : 1;
    const px = new Float32Array(W * SPOT * 4); let done;
    this.pass((r) => { r.setRenderTarget(rt); r.render(this.scene, cam); r.setRenderTarget(this.depthRT); r.render(this.spots.scene, this.quadCam); done = this.read(W, SPOT, px, r.getContext().FLOAT); }, cam.position);
    await done;
    const { near, far } = cam, fwd = cam.getWorldDirection(new THREE.Vector3());
    return spots.slice(0, n).map((p, i) => {
      const v = [];
      for (let y = 0; y < SPOT; y++) for (let x = 0; x < SPOT; x++) v.push(px[(y * W + i * SPOT + x) * 4]);
      v.sort((a, b) => a - b);
      const z = near * far / (far - v[v.length >> 1] * (far - near)), d = this.ray(cam, p.u, p.v, 1, 1);
      return d.multiplyScalar(z / d.dot(fwd)).add(cam.position);
    });
  }

  ray(cam, px, py, W, H) { return new THREE.Vector3(px / W * 2 - 1, 1 - py / H * 2, 0.5).unproject(cam).sub(cam.position).normalize(); }

  async scan(lens, yaw) {
    const cam = this.scanCam.clone(), scale = this.scale, { rt, out, k, pxPerMm } = this.scanTarget(lens.y - this.garden.height(lens.x, lens.z)), W = out.width, H = out.height;
    cam.position.set(lens.x, lens.y, lens.z); cam.up.set(Math.sin(yaw), 0, Math.cos(yaw)); cam.lookAt(lens.x, lens.y - 1, lens.z); cam.updateMatrixWorld();
    const buf = await this.shoot(rt, out, cam, k);
    const res = await this.post({ type: 'scan', buf, W, H, pxPerMm, scale }, [buf]);
    const found = res.found.filter((c) => c.score > 0).map((c) => ({ ...c, u: c.x / W, v: c.y / H }));
    const pts = found.length ? await this.range(cam, found) : [];
    const targets = found.map((c, i) => ({ x: pts[i].x, y: pts[i].y, z: pts[i].z, sizeMm: c.sizeMm, score: c.score, u: c.u, v: c.v }));
    this.onScan({ preview: res.preview, targets, pxPerMm });
    return { targets };
  }

  /** Dar açılı kare + leke + (istenirse) yapay zekâ kırpıntısı. */
  async close(lens, t, spanMm, classify) {
    const cam = this.lookCam.clone(), eye = cam.position.set(lens.x, lens.y, lens.z), dist = eye.distanceTo(t), span = spanMm * this.scale / 1000;
    cam.fov = 2 * Math.atan(span / 2 / dist) * 180 / Math.PI; cam.up.set(0, 0, -1); cam.lookAt(t.x, t.y, t.z); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    const buf = await this.shoot(this.lookRT, this.lookOut, cam);
    const res = await this.post({ type: 'look', buf, W: LOOK_PX, pxPerMm: LOOK_PX / (span * 1000), scale: this.scale, classify }, [buf]);
    return { ...res, eye, cam, dir: this.ray(cam, res.x, res.y, LOOK_PX, LOOK_PX) };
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
    const [[pt], probs] = await Promise.all([track ? [flat()] : this.range(s.cam, [{ u: s.x / LOOK_PX, v: s.y / LOOK_PX }]), track ? null : this.ai([s])]);
    // Ölçüm bir yaprağa denk geldiyse eski yükseklik geçerlidir
    if (Math.abs(pt.y - t.y) > 0.012 * this.scale && t.tries) pt.copy(flat());
    const out = { found: s.found, p: probs ? probs[0][2] : 0, probs: probs?.[0], x: pt.x, y: pt.y, z: pt.z, sizeMm: s.sizeMm, dark: s.dark };
    this.onLook({ preview: s.previews[s.pick ?? s.previews.length - 1], ...out, track });
    return out;
  }
}
