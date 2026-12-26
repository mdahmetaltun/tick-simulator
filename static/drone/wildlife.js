import * as THREE from '../vendor/three.module.min.js';
import { createCreatureRig, initBehaviorState, applyLegKinematics } from '../creatures3d.js';
import { createRng } from '../meadow_plants.js';
import { gardenHeight, tallness, isPaved, SCAN_AREA, OBSTACLES } from './garden.js';

// ============================================================================
// Bahçedeki canlılar (wildlife.js): kene, akar ve böcekler gerçek boy ve hızda
// gezer. Keneler durup koku arar, ot tabanında gizlenir ya da başak sapına
// tırmanıp ön bacaklarını açarak pusuda bekler.
// ============================================================================

const UP = new THREE.Vector3(0, 1, 0);
const TICK_WEIGHTS = { hyalomma_marginatum: 5, rhipicephalus_bursa: 4, ixodes_ricinus_female: 3, dermacentor_adult: 3, ixodes_nymph: 3, amblyomma_adult: 1 };
export const DOSE_PER_PULSE_J = 0.10;

// Gövde kemiğine bağlı köşelerin boyu: katalogdaki mm değeri bu uzunluğa oturtulur
const bodyLengths = new Map();
function bodyLength(id, mesh) {
  if (!bodyLengths.has(id)) {
    const p = mesh.geometry.attributes.position, b = mesh.geometry.attributes.skinIndex;
    let lo = Infinity, hi = -Infinity, wide = 0, top = 0;
    for (let i = 0; i < p.count; i++) if (b.getX(i) === 0) { lo = Math.min(lo, p.getZ(i)); hi = Math.max(hi, p.getZ(i)); wide = Math.max(wide, Math.abs(p.getX(i))); top = Math.max(top, p.getY(i)); }
    bodyLengths.set(id, { len: hi - lo, half: wide, mid: (hi + lo) / 2, top });
  }
  return bodyLengths.get(id);
}

export class Wildlife {
  constructor(scene, catalog, perches) {
    this.scene = scene; this.catalog = catalog.filter((s) => s.category !== 'debris' && !s.id.startsWith('custom_')); this.perches = perches;
    this.list = []; this.scale = 1; this.time = 0;
  }

  clear() { for (const e of this.list) { this.scene.remove(e.group); e.rig.dispose?.(); } this.list = []; }

  /** Aynı tohum aynı canlıları aynı yerlere koyar. */
  populate({ ticks, others, seed, area = SCAN_AREA }) {
    this.clear();
    const rnd = this.rnd = createRng(Math.max(1, (seed * 7919) % 2147483646));
    for (let i = 0; i < 5; i++) rnd();
    const kinds = this.catalog.filter((s) => s.category === 'tick'), rest = this.catalog.filter((s) => s.category !== 'tick');
    const total = kinds.reduce((s, k) => s + (TICK_WEIGHTS[k.id] || 1), 0);
    for (let i = 0; i < ticks; i++) {
      let r = rnd() * total, spec = kinds[0];
      for (const k of kinds) { r -= TICK_WEIGHTS[k.id] || 1; if (r <= 0) { spec = k; break; } }
      this.add(spec, area);
    }
    for (let i = 0; i < others; i++) this.add(rest[Math.floor(rnd() * rest.length)], area);
  }

  add(spec, area) {
    const rnd = this.rnd;
    let x, z, n = 0;
    do {
      x = area.x0 + 0.1 + rnd() * (area.x1 - area.x0 - 0.2); z = area.z0 + 0.1 + rnd() * (area.z1 - area.z0 - 0.2);
      // Keneler biçilmemiş kenarları sever
    } while (n++ < 60 && (OBSTACLES.some((o) => Math.hypot(x - o.x, z - o.z) < o.r + 0.12) || isPaved(x, z, 0.05) || (spec.category === 'tick' && rnd() > 0.45 + tallness(x, z))));
    const rig = createCreatureRig(spec), e = {
      id: this.list.length + 1, spec, rig, group: rig.root, x, z, ang: rnd() * 6.283, sizeVar: 0.90 + rnd() * 0.2,
      alive: true, dose: 0, needJ: Math.max(1, spec.pulses_required) * DOSE_PER_PULSE_J * (0.75 + rnd() * 0.4), climb: null, area, heat: 0, hits: 0, inspected: 0,
    };
    initBehaviorState(e);
    e.modeTimer = 0.4 + rnd() * 3; e.stridePhase = rnd() * 6; e.questTime = rnd() * 10; e.targetAng = e.ang;
    e.skin = this.meshOf(e); e.body = bodyLength(spec.id, e.skin);
    if (spec.category === 'tick' && rnd() < 0.30) {
      const near = this.perches.filter((p) => Math.hypot(p.x - x, p.z - z) < 1.6 && p.x > area.x0 && p.x < area.x1 && p.z > area.z0 && p.z < area.z1 && !p.used);
      if (near.length) { const p = near[Math.floor(rnd() * near.length)]; p.used = true; e.climb = { p, t: 0.30 + rnd() * 0.42, goal: 0.35 + rnd() * 0.38 }; }
    }
    this.scene.add(e.group); this.list.push(e); this.resize(e); this.place(e);
    return e;
  }

  meshOf(e) { let m = null; e.group.traverse((o) => { if (o.isSkinnedMesh) m = o; }); return m; }
  resize(e) { e.lengthM = e.spec.size_mm / 1000 * e.sizeVar * this.scale; e.worldSize = e.lengthM / e.body.len; e.group.scale.setScalar(e.worldSize); }
  setScale(k) { this.scale = k; for (const e of this.list) { this.resize(e); this.place(e); } }

  place(e) {
    const g = e.group;
    if (e.climb) {
      // Sap: seedHeadGeometry içindeki eğri (0,03t², 0,205t, 0,01t²)
      const { p, t } = e.climb, s = p.s;
      const at = new THREE.Vector3(p.x + 0.030 * t * t * s, p.y + 0.205 * t * s, p.z + 0.010 * t * t * s);
      const dir = new THREE.Vector3(0.060 * t, 0.205, 0.020 * t).normalize();
      // Baş yukarı, karın sapa dönük
      const out = new THREE.Vector3(Math.sin(e.ang), 0, Math.cos(e.ang)); out.addScaledVector(dir, -out.dot(dir)).normalize();
      const side = new THREE.Vector3().crossVectors(out, dir.clone().negate()).normalize();
      g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, out, dir.clone().negate()));
      g.position.copy(at).addScaledVector(out, 0.0012 * s);
    } else {
      const y = gardenHeight(e.x, e.z), d = 0.01;
      const n = new THREE.Vector3(gardenHeight(e.x - d, e.z) - gardenHeight(e.x + d, e.z), 2 * d, gardenHeight(e.x, e.z - d) - gardenHeight(e.x, e.z + d)).normalize();
      g.position.set(e.x, y + 0.0015 + 0.006 * (this.scale - 1), e.z);     // büyütülmüş canlı çim tabanına gömülmez
      g.quaternion.setFromUnitVectors(UP, n).multiply(new THREE.Quaternion().setFromAxisAngle(UP, e.ang + Math.PI));
    }
  }

  /** Uzaktaki canlının gölgesi seçilmez, çizilmez. */
  setView(p) { for (const e of this.list) if (e.skin) e.skin.castShadow = Math.hypot(e.x - p.x, e.z - p.z) < 2.2 * Math.max(1, this.scale / 2); }

  /** Gövde merkezi (dünya) */
  center(e, out = new THREE.Vector3()) { return e.group.localToWorld(out.set(0, e.body.top * 0.8, e.body.mid)); }

  step(dt) {
    this.time += dt;
    const rnd = this.rnd;
    for (const e of this.list) {
      if (!e.alive) { e.deathCurl = Math.min(1, e.deathCurl + dt * 4); applyLegKinematics(e, 0, this.time); continue; }
      if (e.heat > 0.02) {                                   // ışın altında kasılma
        e.heat = Math.max(0, e.heat - dt * 1.2); e.deathCurl = Math.min(0.75, e.dose / e.needJ * 0.75);
        applyLegKinematics(e, 0, this.time, true); continue;
      }
      e.questTime += dt; e.modeTimer -= dt;
      const kind = e.rig.gaitType, tick = kind === 'tick';
      const real = e.spec.speed_mm_s / 1000 * this.scale;
      if (e.modeTimer <= 0) {
        const walk = e.moveMode !== 'walk';
        e.moveMode = walk ? 'walk' : 'pause';
        e.modeTimer = walk ? (kind === 'spider' ? 0.4 + rnd() * 0.5 : 1.2 + rnd() * 3.2) : (tick ? 1.0 + rnd() * 5 : 0.3 + rnd() * 1.2);
        if (walk) e.targetAng = e.ang + (rnd() - 0.5) * (tick ? 1.5 : 1.9);
        if (e.climb && walk) e.climb.goal = 0.25 + rnd() * 0.45;
      }
      let want = e.moveMode === 'walk' ? real * (kind === 'spider' ? 1.8 : 1) : 0;
      if (e.climb) {
        const gap = e.climb.goal - e.climb.t;
        want *= Math.abs(gap) < 0.01 ? 0 : 0.35;
        e.climb.t += Math.sign(gap) * want * dt / (0.205 * e.climb.p.s);
      } else {
        let d = e.targetAng - e.ang; d = Math.atan2(Math.sin(d), Math.cos(d));
        e.ang += d * Math.min(1, dt * (tick ? 2.4 : 6));
        const x = e.x + Math.sin(e.ang) * e.curSpeed * dt, z = e.z + Math.cos(e.ang) * e.curSpeed * dt, a = e.area;
        if (x < a.x0 || x > a.x1 || z < a.z0 || z > a.z1 || OBSTACLES.some((o) => Math.hypot(x - o.x, z - o.z) < o.r + 0.05)) { e.targetAng = e.ang = Math.atan2((a.x0 + a.x1) / 2 - e.x, (a.z0 + a.z1) / 2 - e.z) + (rnd() - 0.5); } else { e.x = x; e.z = z; }
      }
      e.curSpeed += (want - e.curSpeed) * Math.min(1, dt * 9);
      e.stridePhase += e.curSpeed * dt / e.worldSize * (kind === 'ant' ? 16.5 : kind === 'spider' ? 13.5 : 12);
      this.place(e);
      applyLegKinematics(e, Math.min(1, e.curSpeed / Math.max(1e-4, real)), this.time);
    }
  }

  /** Ölçüm için: noktaya en yakın canlı (drone kullanmaz). */
  nearest(p, limit) {
    const c = new THREE.Vector3(); let best = null, bd = limit;
    for (const e of this.list) { this.center(e, c); const d = Math.hypot(c.x - p.x, c.z - p.z); if (d < bd) { bd = d; best = e; } }
    return best;
  }

  /** Işının (origin → aim) gövdesine değdiği en yakın canlı; { e, dist, range }. */
  hitTest(origin, aim, slack = 0) {
    const dir = aim.clone().sub(origin).normalize(), c = new THREE.Vector3();
    let best = null;
    for (const e of this.list) {
      this.center(e, c).sub(origin);
      const range = c.dot(dir), dist = Math.sqrt(Math.max(0, c.lengthSq() - range * range));
      if (range > 0 && dist < Math.max(e.body.half * e.worldSize, e.lengthM * 0.30) + slack && (!best || range < best.range)) best = { e, dist, range };
    }
    return best;
  }

  /** Bir atış darbesinin enerjisini aktarır. Ölürse true. */
  burn(e, joule) {
    if (!e.alive) return false;
    e.dose += joule; e.heat = 1; e.hits++;
    const k = Math.min(1, e.dose / e.needJ);
    // Kütikula ısındıkça hafifçe koyulaşır; 2 W'lık kısa darbeler gövdeyi kor gibi parlatmaz
    for (const m of e.rig.tintMaterials) { m.userData.base ??= m.color.clone(); m.color.copy(m.userData.base).multiplyScalar(1 - 0.12 * k); }
    if (e.dose < e.needJ) return false;
    e.alive = false;
    for (const m of e.rig.tintMaterials) { m.color.copy(m.userData.base).multiplyScalar(0.38); m.emissive?.setHex(0); if ('clearcoat' in m) m.clearcoat = 0.03; }
    return true;
  }
}
