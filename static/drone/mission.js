import { routeAround, planLanes, FlightBody, Coverage, pathLength } from './flight.js';

// ============================================================================
// Görev yöneticisi (mission.js): kalkış → tarama → inceleme → atış → doğrulama
// → dönüş → şarj. Three.js'e bağlı değildir. Kenelerin gerçek yerini bilmez;
// dünyayı yalnız `sense` (kamera + yapay zekâ + mesafe) ile görür.
//
// sense:
//   scan(lens, yaw)                → { origin, targets: [{ x, y, z, sizeMm, score }] }
//   looks(lens, targets)           → [{ found, p, probs, x, y, z, sizeMm, dark }]   dar açılı hızlı bakış
//   inspect(lens, target)          → aynısı, tek hedef ve en yüksek büyütme
//   radar()                        → en yakın insan/hayvanın drone'a uzaklığı (m) ya da null
// act:
//   ground(x, z), pulse(lens, aim) , emit(type, data)
// ============================================================================

export const CFG = {
  scanAlt: 0.50, inspectAlt: 0.30, transitAlt: 2.45, laneGap: 0.45, scanSpeed: 0.5,
  frameStep: 0.12,              // iki tarama karesi arasında alınan yol (m)
  maxStep: 0.15,                // sonuç gecikse de kareler bundan seyrek olamaz: her yer en az iki karede görünür
  halfAlong: 0.155, halfAcross: 0.275,
  suspectP: 0.05,               // hızlı bakışta inceleme başlatan olasılık (yalnız zeminden yükselen lekede)
  maxScanLag: 0.24, lookLag: 0.12, aimLag: 0.04,   // algı sonucu bu kadar gecikirse benzetim saati bekler (s)
  quickLooks: 1, lookShift: 0.08,   // seçilemeyen yere en çok bu kadar kez, en az bu kadar kayarak bakılır (m)
  looksPerFrame: 6, inspectTries: 7, minTries: 4,
  flatP: 0.5,                   // düz ölçülse de model bu kadar eminse yakından bakılır: kene kare ile ölçüm arasında yürümüş olabilir
  minRelief: 0.8,               // çevresinden bu kadar yükselmeyen leke zemin desenidir (mm)
  pulseGap: 0.10, pulseJ: 0.10, maxSalvos: 4, burntAt: 0.80, deadAt: 0.80,
  safeRadius: 4.0, lockTime: 60, safeAlt: 2.6,
  flightTime: 18 * 60, reserve: 0.18, chargeTime: 25,
  clearance: 0.36,
};

/** Kene boyundan darbe sayısı (server.py _tick_pulses ile aynı kural). */
export const pulsesFor = (sizeMm) => Math.min(26, Math.max(1, Math.round((sizeMm / 3.5) ** 2.2 * 4)));

const LABEL = { docked: 'Platformda', takeoff: 'Kalkış', transit: 'Bölgeye gidiyor', scan: 'Tarama', approach: 'Şüpheliye iniyor', inspect: 'Yakın inceleme', confirm: 'Atış onayı bekleniyor', fire: 'Lazer atışı', verify: 'Doğrulama', climb: 'Taramaya dönüyor', return: 'Platforma dönüyor', land: 'İniş', charge: 'Şarj oluyor', hold: 'Güvenlik kilidi', done: 'Görev tamamlandı' };

export class Mission {
  constructor({ area, obstacles, pad, sense, act, thresholds, manual = false, scale = 1, cfg = {} }) {
    Object.assign(this, { area, obstacles, pad, sense, act, thresholds, manual, scale });
    this.cfg = { ...CFG, ...cfg };
    this.body = new FlightBody({ ...pad });
    this.path = planLanes(area, this.cfg.laneGap, obstacles, this.cfg.clearance);
    this.pathLen = pathLength(this.path);
    this.index = 0; this.coverage = new Coverage(area);
    this.state = 'docked'; this.t = 0; this.stateT = 0; this.rotor = 0; this.battery = 1;
    this.queue = []; this.visited = []; this.kills = []; this.target = null;
    this.busy = null; this.peek = null; this.toLook = []; this.lastFrame = null; this.lock = 0; this.yaw = Math.PI / 2;
    this.stats = { frames: 0, looks: 0, inspected: 0, rejected: 0, unsure: 0, shots: 0, joule: 0, kills: 0, locks: 0, charges: 0, distance: 0 };
  }

  /** Ağaç tacı: tarama irtifasında altından geçilir, yüksek uçuşta çevresinden dolaşılır. */
  get canopies() { return this.obstacles.filter((o) => o.canopy).map((o) => ({ x: o.x, z: o.z, r: o.canopy })); }
  clearOf(p) {
    for (const o of this.canopies) { const d = Math.hypot(p.x - o.x, p.z - o.z), R = o.r + 0.4; if (d < R) { const s = d > 0.01 ? R / d : 0; return { x: o.x + (s ? (p.x - o.x) * s : R), z: o.z + (p.z - o.z) * s }; } }
    return { x: p.x, z: p.z };
  }

  get label() { return LABEL[this.state]; }
  get airborne() { return !['docked', 'charge', 'done'].includes(this.state); }

  set(state) { if (state === this.state) return; const from = this.state; this.state = state; this.stateT = 0; this.act.emit('state', { from, state, label: LABEL[state] }); }
  start() { if (this.state === 'docked' || this.state === 'charge') this.set('takeoff'); }
  approve(yes) { if (this.state !== 'confirm') return; if (yes) this.beginFire(); else { this.stats.rejected++; this.finish('operatör reddetti'); } }

  /** Eşzamansız algı isteği. Sonuç gelene kadar maxLag kadar uçulur, sonra saat bekler. */
  ask(promise, maxLag, done) {
    this.busy = this.job(promise, maxLag, done);
  }
  job(promise, maxLag, done) {
    const job = { age: 0, maxLag, ready: null, done };
    promise.then((r) => { job.ready = { r }; }, (error) => { job.ready = { error }; });
    return job;
  }

  /** @returns false: algı sonucu bekleniyor, zaman ilerlemedi. */
  update(dt) {
    for (const slot of ['busy', 'peek']) {
      const b = this[slot]; if (!b) continue;
      if (b.ready) {
        this[slot] = null;
        if (b.ready.error) this.fault(b.ready.error); else { this.fails = 0; if (!b.cancelled) b.done(b.ready.r); }
      } else if ((b.age += dt) > b.maxLag) return false;
    }
    this.t += dt; this.stateT += dt;
    this.safety(dt);
    const p = this.body.pos, before = { ...p };
    this[this.state]?.(dt);
    this.stats.distance += Math.hypot(p.x - before.x, p.y - before.y, p.z - before.z);
    if (this.airborne) {
      this.battery = Math.max(0, this.battery - dt / this.cfg.flightTime);
      this.body.hoverNoise(dt, this.state === 'takeoff' && this.stateT < 2 ? 0 : 1);
      const d = Math.atan2(Math.sin(this.yaw - this.body.yaw), Math.cos(this.yaw - this.body.yaw));
      this.body.yaw += Math.max(-2.2 * dt, Math.min(2.2 * dt, d * Math.min(1, dt * 4)));
      this.rotor = Math.min(1, this.rotor + dt * 0.7);
    } else this.rotor = Math.max(0, this.rotor - dt * 0.55);
    return true;
  }

  /** Göremeyen drone uçmaya devam etmez: art arda üç hatada platforma döner. */
  fault(error) {
    this.fails = (this.fails || 0) + 1;
    if (this.fails === 1) this.act.emit('error', { message: String(error.message || error) });
    if (this.fails === 3) { this.act.emit('error', { message: 'Algı çalışmıyor, platforma dönülüyor' }); this.abort(); }
  }

  // ---- güvenlik -----------------------------------------------------------
  safety(dt) {
    const d = this.sense.radar();
    const near = d !== null && d < this.cfg.safeRadius;
    if (near) {
      if (this.lock <= 0) { this.stats.locks++; this.act.emit('lock', { distance: d }); }
      this.lock = this.cfg.lockTime;                       // kilit, bölge boşaldıktan sonra işler
      if (['scan', 'approach', 'inspect', 'confirm', 'fire', 'verify', 'climb', 'transit'].includes(this.state)) {
        this.drop();
        if (this.target) { this.queue.unshift(this.target); this.target = null; }
        this.set('hold');
      }
    } else if (this.lock > 0) { this.lock -= dt; if (this.lock <= 0) this.act.emit('unlock', {}); }
  }

  hold(dt) {
    const p = this.body.pos;
    this.holdAt ??= this.clearOf(p);
    const out = Math.hypot(this.holdAt.x - p.x, this.holdAt.z - p.z) < 0.1;
    this.body.moveTo({ ...this.holdAt, y: out ? this.cfg.safeAlt : p.y }, 1.2, dt);
    if (this.lock <= 0) { this.holdAt = null; this.set('climb'); }
    else if (this.battery < this.cfg.reserve) { this.holdAt = null; this.set('return'); }
  }

  // ---- uçuş -----------------------------------------------------------------
  takeoff(dt) {
    if (this.rotor < 0.98 || this.lock > 0) return;
    if (this.body.moveTo({ x: this.pad.x, y: this.cfg.transitAlt, z: this.pad.z }, 0.7, dt) < 0.04) this.go(this.clearOf(this.resumeAt || this.path[Math.min(this.index, this.path.length - 1)]), 'transit');
  }

  go(to, state) { this.route = routeAround(this.body.pos, to, this.canopies, 0.35); this.set(state); }

  follow(dt, speed, alt) {
    const next = this.route[0]; if (!next) return true;
    this.yaw = Math.hypot(next.x - this.body.pos.x, next.z - this.body.pos.z) > 0.3 ? Math.atan2(next.x - this.body.pos.x, next.z - this.body.pos.z) : this.yaw;
    if (this.body.moveTo({ x: next.x, y: alt, z: next.z }, speed, dt, this.route.length === 1) < (this.route.length === 1 ? 0.05 : 0.2)) this.route.shift();
    return !this.route.length;
  }

  transit(dt) { if (this.follow(dt, 1.8, this.cfg.transitAlt)) this.set('climb'); }

  scanY(x, z) { return this.act.ground(x, z) + this.cfg.scanAlt; }

  /** İncelemeden ya da geçişten sonra şerit üstündeki noktaya, tarama irtifasına döner. */
  climb(dt) {
    if (this.nextTarget()) return;
    const a = this.resumeAt || this.path[Math.min(this.index, this.path.length - 1)], y = this.scanY(a.x, a.z), p = this.body.pos;
    if (p.y - this.scanY(p.x, p.z) > 0.35) { this.body.moveTo({ x: p.x, y: this.scanY(p.x, p.z), z: p.z }, 0.9, dt); return; }   // yüksekten önce dik iner
    if (this.body.moveTo({ x: a.x, y, z: a.z }, 0.9, dt) < 0.03) { this.resumeAt = null; this.set('scan'); }
  }

  scan(dt) {
    if (this.battery < this.cfg.reserve) { this.resumeAt = { x: this.body.pos.x, z: this.body.pos.z }; this.act.emit('low', {}); this.set('return'); return; }
    if (this.index >= this.path.length) { this.glance(); if (!this.busy && !this.peek && !this.toLook.length) { this.complete = true; this.set('return'); } return; }
    const p = this.body.pos, next = this.path[this.index], flat = Math.hypot(next.x - p.x, next.z - p.z);
    if (Math.abs(next.x - p.x) > 0.35) this.yaw = next.x > p.x ? Math.PI / 2 : -Math.PI / 2;
    // Kare işlenirken yavaşlar, sonuç gecikirse durur: kareler arasında boşluk kalmaz
    const gone = this.busy && this.lastFrame ? Math.hypot(p.x - this.lastFrame.x, p.z - this.lastFrame.z) : 0, cruise = Math.min(this.cfg.scanSpeed, Math.max(0, this.cfg.maxStep - gone) * 6);
    // Hedef noktayı aşmadan, düz çizgide sabit irtifayla
    const last = this.index === this.path.length - 1, look = 0.25, k = Math.min(1, look / Math.max(1e-6, flat));
    const q = { x: p.x + (next.x - p.x) * k, z: p.z + (next.z - p.z) * k };
    this.body.moveTo({ x: q.x, y: this.scanY(p.x, p.z), z: q.z }, cruise, dt, last && flat < look);
    if (flat < 0.05) this.index++;
    const f = this.lastFrame, turned = Math.abs(Math.atan2(Math.sin(this.yaw - this.body.yaw), Math.cos(this.yaw - this.body.yaw)));
    if (!this.busy && (!f || Math.hypot(p.x - f.x, p.z - f.z) >= this.cfg.frameStep || turned > 0.4 && this.t - f.t > 0.4)) this.capture();
    this.glance();
  }

  capture() {
    const lens = this.body.lens, yaw = this.body.yaw;
    this.lastFrame = { x: lens.x, z: lens.z, t: this.t }; this.stats.frames++;
    this.coverage.mark(lens.x, lens.z, this.cfg.halfAlong, this.cfg.halfAcross, yaw);
    this.ask(this.sense.scan(lens, yaw), this.cfg.maxScanLag, ({ targets }) => {
      for (const c of targets) if (!this.known(c) && !this.toLook.some((o) => this.near(o, c, 12)) && !this.peek?.at.some((o) => this.near(o, c, 12))) this.toLook.push(c);
    });
  }

  /** Bekleyen adaylara hızlı bakış. Tarama kareleriyle aynı anda yürür: bakış uzun sürse de tarama aksamaz. */
  glance() {
    if (this.peek || !this.toLook.length) return;
    const fresh = this.toLook.sort((a, b) => this.seen(a) - this.seen(b)).splice(0, this.cfg.looksPerFrame), eye = this.body.lens;      // önce hiç bakılmamış yerler
    this.stats.looks += fresh.length;
    this.peek = this.job(this.sense.looks(eye, fresh), this.cfg.maxScanLag, (res) => {
        res.forEach((r, i) => {
          const c = r.found ? { ...fresh[i], x: r.x, z: r.z, sizeMm: r.sizeMm } : fresh[i];
          if (r.found && r.p >= (this.isFlat(r) ? this.cfg.flatP : this.cfg.suspectP)) { if (!this.queue.some((o) => this.near(o, c, 6))) this.queue.push({ ...c, p: r.p, ray: fresh[i].ray }); } else this.passed(c, eye);
        });
        if (this.queue.length && this.state === 'scan') { this.resumeAt = { x: this.body.pos.x, z: this.body.pos.z }; this.act.emit('suspect', { n: this.queue.length }); this.nextTarget(); }
    });
    this.peek.at = fresh;
  }

  drop() { for (const b of [this.busy, this.peek]) if (b) b.cancelled = true; this.toLook = []; }

  seen(c) { return +this.visited.some((v) => this.near(v, c, 12)); }

  /** Hızlı bakışta seçilemeyen yer: önü yaprakla kapalı olabilir, başka açıdan bir kez daha bakılır. */
  passed(c, eye) {
    const v = this.visited.find((o) => this.near(o, c, 12)), looks = (v?.looks || 0) + 1;
    if (v) this.visited.splice(this.visited.indexOf(v), 1);
    this.visited.push({ x: c.x, z: c.z, t: this.t, looks, from: { x: eye.x, z: eye.z } });
  }
  isFlat(r) { return r.relief != null && r.relief < this.cfg.minRelief; }
  near(a, b, mm) { return Math.hypot(a.x - b.x, a.z - b.z) < mm / 1000 * this.scale; }

  /** Az önce bakılan yere ya da vurulmuş keneye yeniden bakılmaz. */
  known(c) {
    this.visited = this.visited.filter((v) => this.t - v.t < 25);
    const p = this.body.pos, again = (v) => v.looks < this.cfg.quickLooks && Math.hypot(p.x - v.from.x, p.z - v.from.z) >= this.cfg.lookShift;
    return this.visited.some((v) => this.near(v, c, 12) && !again(v)) || this.kills.some((k) => this.near(k, c, 14));
  }

  // ---- inceleme ve atış -------------------------------------------------------
  nextTarget() {
    if (!this.queue.length || this.battery < this.cfg.reserve) return false;
    const p = this.body.pos;
    this.queue.sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z));
    this.target = { ...this.queue.shift(), tries: 0, streak: 0, best: 0, salvos: 0 };
    this.set('approach'); return true;
  }

  over(dt, dx = 0, dz = 0) {
    const t = this.target, y = Math.max(t.y ?? 0, this.act.ground(t.x, t.z)) + this.cfg.inspectAlt;
    return this.body.moveTo({ x: t.x + dx, y, z: t.z + dz }, 0.8, dt);
  }

  approach(dt) { if (this.over(dt) < 0.02 && this.body.speed < 0.05) { this.stats.inspected++; this.settle = 0; this.set('inspect'); } }

  inspect(dt) {
    const t = this.target;
    // Yaprak altındakini görebilmek için her denemede birkaç santim yana kayar
    const k = t.streak ? t.offset ?? 0 : t.tries, a = k * 2.4; t.offset = k;
    // Sapa tırmanmış kene tam tepeden incecik görünür: ona baştan eğik bakılır
    const perched = t.y - this.act.ground(t.x, t.z) > 0.03, r = perched ? 0.17 : [0, 0.045, 0.045, 0.09, 0.13, 0.17][Math.min(k, 5)];
    t.view = [Math.cos(a) * r, Math.sin(a) * r];
    const gap = this.over(dt, ...t.view);
    this.settle = gap < 0.015 && this.body.speed < 0.04 ? (this.settle || 0) + dt : 0;
    if (this.busy || this.settle < 0.18) return;
    this.settle = 0;
    this.ask(this.sense.inspect(this.body.lens, t), this.cfg.lookLag, (r) => {
      if (this.state !== 'inspect') return;
      t.tries++;
      if (r.found && this.isFlat(r)) { r = { ...r, p: 0 }; t.flat = (t.flat || 0) + 1; }
      // Yanındaki başka bir lekeye sıçradıysa bu hedefin karesi değildir
      t.home ??= { x: t.x, z: t.z }; if (r.found && !this.near(r, t.home, 14)) r = { ...r, found: false };
      if (r.found && r.p >= 0.5) t.home = { x: r.x, z: r.z };                       // kene yürüyor: ölçü noktası onunla birlikte gider
      t.wide = !r.found;
      // Yaprak yalnız küçültür: boy için en büyük ölçüm geçerlidir, doz ona göre verilir
      if (r.found) { t.sizeMm = t.seen ? Math.max(t.sizeMm, r.sizeMm) : r.sizeMm; t.seen = true; t.x = r.x; t.y = r.y; t.z = r.z; t.dark = r.dark; }
      t.best = Math.max(t.best, r.found ? r.p : 0); t.last = r;
      t.streak = r.found && r.p >= this.thresholds.t_high ? t.streak + 1 : 0;
      this.act.emit('look', { p: r.found ? r.p : 0, streak: t.streak, tries: t.tries });
      if (t.streak >= 2) { if (this.manual) this.set('confirm'); else this.beginFire(); return; }
      if (t.tries >= this.cfg.inspectTries || (t.tries >= this.cfg.minTries && t.best < 0.5) || (t.flat >= 2 && t.best < 0.10)) {
        if (t.total) { this.stats.unsure++; this.finish('doğrulanamadı'); } else if (t.best >= 0.5) { this.stats.unsure++; this.finish('kararsız'); } else { this.stats.rejected++; this.finish('kene değil'); }
      }
    });
  }

  /** Operatör beklerken hedefi görüntüden izler. */
  confirm(dt) { this.over(dt, ...this.target.view); this.track(0.4); }

  track(every) {
    const t = this.target;
    if (this.busy || this.t - (t.trackT ?? -9) < every) return;
    t.trackT = this.t;
    this.ask(this.sense.inspect(this.body.lens, t, true), this.cfg.lookLag, (r) => { if (this.target === t && r.found) { t.x = r.x; t.y = r.y; t.z = r.z; t.dark = r.dark; } });
  }

  beginFire() {
    const t = this.target;
    if (this.lock > 0) return;
    t.pulses = pulsesFor(t.sizeMm); t.fired = 0; t.salvos++; t.total ??= 0; t.nextPulse = 0.2; t.fixT = undefined; t.seenT = 0; t.burnt = 0;
    this.act.emit('fire', { pulses: t.pulses, sizeMm: t.sizeMm, p: t.best }); this.set('fire');
  }

  /**
   * Her darbe taze bir kareye bakılarak atılır: yürüyen kenenin hızı ardışık
   * karelerden kestirilir ve ışın görüntü gecikmesi kadar öne tutulur.
   */
  fire(dt) {
    const t = this.target;
    if (this.over(dt, ...t.view) > 0.03) { t.seenT = t.nextPulse = this.stateT; if (this.stateT < 6) return; }      // yapay zekânın keneyi tanıdığı açıdan ateş eder
    if (this.stateT - (t.seenT ?? 0) > 1.5) { t.check = null; this.set('verify'); return; }      // hedef gözden kayboldu
    if (this.busy || this.stateT < t.nextPulse || this.body.speed > 0.05) return;                 // yalnız asılı dururken
    const shotT = this.t;
    this.ask(this.sense.inspect(this.body.lens, t, true), this.cfg.aimLag, (r) => {
      if (this.state !== 'fire' || this.target !== t || this.lock > 0 || !r.found || !this.near(r, t, 4)) return;      // 4 mm'den uzağa sıçrayan leke başka bir şeydir
      const step = this.t - shotT + dt, gap = shotT - (t.fixT ?? -9), v = gap < 0.4 ? { x: (r.x - t.x) / gap, z: (r.z - t.z) / gap } : { x: 0, z: 0 };
      if (Math.hypot(v.x, v.z) > 0.03 * this.scale) v.x = v.z = 0;                               // kene bu kadar hızlı olamaz: ölçüm sıçradı
      Object.assign(t, { x: r.x, y: r.y, z: r.z, fixT: shotT, seenT: this.stateT, nextPulse: this.stateT + this.cfg.pulseGap - dt });
      // Koyuluk ölçüsü ilk darbeden önce, atışla aynı açıdan alınır; inceleme karesi başka açıdandır
      if (!t.total) t.dark0 = t.dark0 ? (t.dark0 + r.dark) / 2 : r.dark;
      t.burnt = t.fired && r.dark < t.dark0 * this.cfg.burntAt ? t.burnt + 1 : 0;
      if (t.burnt >= 2) { t.check = null; t.lost = 0; this.set('verify'); return; }                // karardı ve öyle kaldı: kalan darbeler boşa gitmesin, doğrulansın
      if (gap > 0.4) { t.nextPulse = this.stateT; return; }                                       // ilk kare yalnız hız ölçer
      this.act.pulse(this.body.lens, { x: r.x + v.x * step, y: r.y, z: r.z + v.z * step }, this.cfg.pulseJ);
      this.stats.shots++; t.total++; this.stats.joule += this.cfg.pulseJ;
      if (++t.fired >= t.pulses) { t.check = null; t.lost = 0; this.set('verify'); }
    });
  }

  /** Atıştan sonra iki kare: leke yerinden oynamadıysa ve karardıysa etkisiz. Görünmeyen kene vuruldu sayılmaz. */
  verify(dt) {
    const t = this.target; this.over(dt, ...t.view);
    if (this.busy || this.stateT < 0.6 || (t.check && this.t - t.check.t < 1.1)) return;
    this.ask(this.sense.inspect(this.body.lens, t, true), this.cfg.lookLag, (r) => {
      if (this.state !== 'verify') return;
      if (!r.found || !this.near(r, t, 12)) { t.check = null; t.lost = (t.lost || 0) + 1; if (t.lost > 6) { this.stats.unsure++; this.finish('doğrulanamadı'); } return; }
      if (!t.check) { t.check = { ...r, t: this.t }; return; }
      const moved = Math.hypot(r.x - t.check.x, r.z - t.check.z) * 1000 / this.scale;
      t.x = r.x; t.y = r.y; t.z = r.z;
      if (t.fired && moved < 0.6 && r.dark < t.dark0 * this.cfg.deadAt) { this.kills.push({ x: t.x, z: t.z, t: this.t, sizeMm: t.sizeMm, p: t.best }); this.stats.kills++; this.act.emit('kill', { x: t.x, y: t.y, z: t.z, sizeMm: t.sizeMm, p: t.best }); this.finish('vuruldu'); return; }
      if (t.salvos < this.cfg.maxSalvos) this.recheck(); else { this.stats.unsure++; this.finish('doğrulanamadı'); }
    });
  }

  /** Atış etkisiz kaldıysa hedef baştan tanınır: bu sırada kene yürümüş, yerine başka bir canlı gelmiş olabilir. */
  recheck() {
    const t = this.target; Object.assign(t, { tries: 0, streak: 0, best: 0, flat: 0, offset: 0, home: null }); this.settle = 0;
    this.set('inspect');
  }

  finish(why) {
    const t = this.target; this.target = null;
    if (why !== 'vuruldu') this.visited.push({ x: t.x, z: t.z, t: this.t });
    this.act.emit('finish', { why, p: t.best, x: t.x, z: t.z });
    this.set('climb');
  }

  // ---- dönüş ve şarj ----------------------------------------------------------
  return(dt) {
    const p = this.body.pos;
    if (!this.rising) {
      const c = this.leaveAt ??= this.clearOf(p), out = Math.hypot(c.x - p.x, c.z - p.z) < 0.1;
      this.body.moveTo({ ...c, y: out ? this.cfg.transitAlt : p.y }, 1.2, dt);
      if (!out || this.cfg.transitAlt - p.y > 0.1) return;
      this.rising = true; this.leaveAt = null; this.route = routeAround(p, this.pad, this.canopies, 0.35); }
    if (this.follow(dt, 1.8, this.cfg.transitAlt)) { this.rising = false; this.set('land'); }
  }

  land(dt) {
    const p = this.body.pos; this.yaw = Math.PI / 2;
    const h = p.y - this.pad.y;
    this.body.moveTo({ ...this.pad }, h > 0.25 ? 0.45 : 0.18, dt);
    if (h < 0.004) { Object.assign(p, this.pad); this.body.vel = { x: 0, y: 0, z: 0 }; this.body.jitter = { x: 0, y: 0, z: 0 }; if (this.complete) this.set('done'); else { this.stats.charges++; this.set('charge'); } }
  }

  charge(dt) { this.battery = Math.min(1, this.battery + dt / this.cfg.chargeTime); if (this.battery >= 1 && this.lock <= 0) this.set('takeoff'); }
  done(dt) { this.battery = Math.min(1, this.battery + dt / this.cfg.chargeTime); }
  abort() { if (!this.airborne || this.state === 'return' || this.state === 'land') return; this.drop(); this.queue = []; this.target = null; this.complete = true; this.holdAt = null; this.set('return'); }
}
