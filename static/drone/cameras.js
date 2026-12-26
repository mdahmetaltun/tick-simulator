import * as THREE from '../vendor/three.module.min.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { SCAN_FOV } from './sensors.js';
import { PAD } from './garden.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const CLOSE = ['approach', 'inspect', 'confirm', 'fire', 'verify'];

/** Görünüm kameraları: otomatik, takip, drone gözü, yakın çekim, serbest. */
export class ViewCameras {
  constructor(canvas, height) {
    this.cam = new THREE.PerspectiveCamera(42, 16 / 9, 0.015, 140); this.height = height;
    this.mode = 'auto'; this.reset();
    this.orbit = new OrbitControls(this.cam, canvas); Object.assign(this.orbit, { enabled: false, enableDamping: true, minDistance: 0.06, maxDistance: 16, maxPolarAngle: 1.62 });
    this.cam.position.copy(this.pos); this.orbit.target.copy(this.look);
  }

  reset() { this.pos = V(-3.2, 2.3, 0.6); this.look = V(PAD.x, PAD.y, PAD.z); this.fov = 42; this.shot = this.last = ''; this.clock = 0; }

  setMode(m) { this.mode = m; this.orbit.enabled = m === 'free'; if (m === 'free') { this.cam.up.set(0, 1, 0); this.orbit.target.copy(this.look); this.orbit.update(); } this.shot = ''; }

  /** Otomatik modda duruma ve süreye göre plan seçer. */
  plan(m) {
    if (this.mode === 'follow') return CLOSE.includes(m.state) ? 'near' : 'chase';
    if (['docked', 'takeoff', 'land', 'charge', 'done'].includes(m.state)) return 'pad';
    if (['fire', 'verify', 'confirm'].includes(m.state) && m.target) return 'tick';
    if (CLOSE.includes(m.state)) return 'near';
    if (m.state === 'scan' || m.state === 'climb') return ['chase', 'low', 'chase', 'high'][Math.floor(this.clock / 11) % 4];
    return 'chase';
  }

  update(dt, m, scale) {
    this.clock += dt;
    const l = m.body.lens, yaw = m.body.yaw, f = V(Math.sin(yaw), 0, Math.cos(yaw)), s = V(f.z, 0, -f.x), at = V(l.x, l.y, l.z);
    if (this.mode === 'free') { this.orbit.update(); this.look.copy(this.orbit.target); return this.cam; }
    if (this.mode === 'eye' || this.mode === 'macro') {
      const t = m.target, macro = this.mode === 'macro';
      this.cam.position.copy(at); this.cam.up.copy(macro ? V(0, 0, -1) : f);
      this.cam.lookAt(macro && t ? V(t.x, t.y, t.z) : V(l.x, l.y - 1, l.z));
      const span = 0.020 * scale, want = macro ? 2 * Math.atan(span / 2 / Math.max(0.1, t ? l.y - t.y : 0.5)) * 57.3 : SCAN_FOV;
      this.look.set(l.x, this.height(l.x, l.z), l.z); this.lens(want); return this.cam;
    }
    const name = this.plan(m), t = m.target, cut = name !== this.shot; this.shot = name;
    let p, q, fov = 40;
    const spin = this.clock * 0.05;
    if (name === 'pad') { p = V(PAD.x + 2.1 * Math.cos(0.75 + Math.sin(spin) * 0.25), PAD.y + 0.35, PAD.z + 2.1 * Math.sin(0.95 + Math.sin(spin) * 0.25)); q = at.clone().add(V(0.15, 0.02, 0)); fov = 36; }
    else if (name === 'chase') { p = at.clone().addScaledVector(f, -1.05).addScaledVector(s, 0.75).add(V(0, 0.42, 0)); q = at.clone().addScaledVector(f, 0.25).add(V(0, -0.08, 0)); }
    else if (name === 'low') { p = at.clone().addScaledVector(f, 1.25).addScaledVector(s, 0.55); p.y = this.height(p.x, p.z) + 0.24; q = at.clone().add(V(0, -0.02, 0)); fov = 44; }
    else if (name === 'high') { p = at.clone().addScaledVector(s, 2.3).addScaledVector(f, -1.2).add(V(0, 1.7, 0)); q = at.clone().add(V(0, -0.2, 0)); }
    else if (name === 'near') { p = at.clone().addScaledVector(f, 0.80).addScaledVector(s, 0.72).add(V(0, 0.16, 0)); q = at.clone().add(V(0, -0.09, 0)); fov = 40; }
    else { const k = 0.030 + 0.016 * scale; q = V(t.x, t.y + 0.004 * scale, t.z); const a = yaw + 0.9 + Math.sin(this.clock * 0.25) * 0.25; p = V(t.x + Math.sin(a) * k, Math.max(t.y, this.height(t.x, t.z)) + k * 2.1, t.z + Math.cos(a) * k); fov = 32; }
    p.x = Math.min(7.3, Math.max(-7.4, p.x)); p.z = Math.min(4.9, Math.max(-4.75, p.z));
    p.y = Math.max(p.y, this.height(p.x, p.z) + 0.05);
    const jump = cut && (name === 'tick' || this.last === 'tick' || this.pos.distanceTo(p) > 2.5), k = jump ? 1 : 1 - Math.exp(-dt * 2.6);
    this.last = name;
    this.pos.lerp(p, k); this.look.lerp(q, jump ? 1 : 1 - Math.exp(-dt * 4.5)); this.fov += (fov - this.fov) * k;
    this.cam.up.set(0, 1, 0); this.cam.position.copy(this.pos); this.cam.lookAt(this.look); this.lens(this.fov);
    return this.cam;
  }

  lens(f) { if (Math.abs(this.cam.fov - f) > 1e-3) { this.cam.fov = f; this.cam.updateProjectionMatrix(); } }
}
