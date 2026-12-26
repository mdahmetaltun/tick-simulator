import * as THREE from '../vendor/three.module.min.js';

// Güvenlik kilidini deneyen ziyaretçiler: bahçe kapısından eve yürüyen bir
// insan ve çimi boydan boya geçen bir kedi. İkisi de kodla modellenir.

const mat = (color, roughness = 0.85) => new THREE.MeshStandardMaterial({ color, roughness });
const part = (geo, m, parent, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; parent.add(o); return o; };
const group = (parent, x, y, z) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };
/** Uçları farklı kalınlıkta uzuv; üst ucu orijinde, aşağı uzanır. */
function limb(r0, r1, len) {
  const p = []; const n = 7;
  for (let i = 0; i <= n; i++) { const a = i / n * Math.PI / 2; p.push(new THREE.Vector2(r1 * Math.sin(a), -len - r1 * Math.cos(a) * 0.8)); }
  p.push(new THREE.Vector2((r0 + r1) / 2 * 1.06, -len * 0.45));
  for (let i = 0; i <= n; i++) { const a = i / n * Math.PI / 2; p.push(new THREE.Vector2(r0 * Math.cos(a), r0 * Math.sin(a) * 0.8)); }
  return new THREE.LatheGeometry(p, 18);
}

function person() {
  const root = new THREE.Group(), skin = mat(0xc58f6d, 0.6), shirt = mat(0x3f6f8f), jeans = mat(0x2c3a52), shoe = mat(0x3a2e27, 0.6), hair = mat(0x2b1d14, 0.7);
  const hip = group(root, 0, 0.93, 0);
  const torso = part(new THREE.LatheGeometry([[0, -0.08], [0.13, -0.07], [0.155, 0], [0.142, 0.16], [0.165, 0.34], [0.172, 0.44], [0.12, 0.53], [0.055, 0.56], [0, 0.565]].map(([x, y]) => new THREE.Vector2(x, y)), 28), shirt, hip);
  torso.scale.z = 0.64;
  const seat = part(new THREE.SphereGeometry(0.158, 24, 16), jeans, hip, 0, -0.05, 0); seat.scale.set(1, 0.62, 0.72);
  part(new THREE.CylinderGeometry(0.052, 0.058, 0.11, 18), skin, hip, 0, 0.59, 0.004);
  const head = part(new THREE.SphereGeometry(0.098, 28, 22), skin, hip, 0, 0.73, 0.012); head.scale.set(0.84, 1.18, 0.98);
  const cap = part(new THREE.SphereGeometry(0.104, 28, 18, 0, 6.2832, 0, 1.75), hair, hip, 0, 0.745, -0.004); cap.scale.set(0.88, 1.14, 1.0); cap.rotation.x = -0.35;
  part(new THREE.ConeGeometry(0.013, 0.032, 10), skin, hip, 0, 0.722, 0.112).rotation.x = 0.5;
  const legs = [-1, 1].map((s) => { const a = group(hip, s * 0.085, -0.06, 0); part(limb(0.082, 0.058, 0.40), jeans, a); const k = group(a, 0, -0.41, 0); part(limb(0.058, 0.042, 0.38), jeans, k); const f = part(new THREE.CapsuleGeometry(0.043, 0.15, 6, 14), shoe, k, 0, -0.43, 0.055); f.rotation.x = Math.PI / 2; f.scale.set(0.9, 1, 0.8); return { a, k }; });
  const arms = [-1, 1].map((s) => { const a = group(hip, s * 0.195, 0.44, 0); a.rotation.z = s * 0.10; part(limb(0.052, 0.040, 0.26), shirt, a); const k = group(a, 0, -0.27, 0); part(limb(0.037, 0.027, 0.23), skin, k); const h = part(new THREE.SphereGeometry(0.040, 14, 12), skin, k, 0, -0.29, 0); h.scale.set(0.6, 1.2, 0.9); return { a, k }; });
  return {
    root, speed: 1.15,
    pose(d) {
      const f = d / 0.72 * Math.PI, s = Math.sin(f);
      legs.forEach((l, i) => { const q = i ? -s : s, c = i ? -Math.cos(f) : Math.cos(f); l.a.rotation.x = -q * 0.48; l.k.rotation.x = 0.12 + Math.max(0, c) * 0.85; });
      arms.forEach((l, i) => { l.a.rotation.x = (i ? -s : s) * 0.42; l.k.rotation.x = -0.32; });
      hip.position.y = 0.915 + Math.abs(Math.cos(f)) * 0.022; hip.rotation.y = s * 0.05;
    },
  };
}

function cat() {
  const root = new THREE.Group(), fur = mat(0x8f7a63, 0.95), dark = mat(0x5b4a3a, 0.95), pale = mat(0xd8cbb8, 0.95), eye = mat(0x9bb53c, 0.2);
  const b = group(root, 0, 0.205, 0);
  const trunk = part(new THREE.CapsuleGeometry(0.058, 0.20, 10, 22), fur, b); trunk.rotation.x = Math.PI / 2; trunk.scale.set(0.92, 1, 1.12);
  for (let i = 0; i < 5; i++) { const t = part(new THREE.TorusGeometry(0.0585, 0.006, 6, 22, 3.6), dark, b, 0, 0.003, -0.10 + i * 0.045); t.rotation.z = -0.23; t.scale.set(0.93, 1.13, 1); }
  const neck = part(new THREE.CapsuleGeometry(0.037, 0.05, 8, 16), fur, b, 0, 0.045, 0.165); neck.rotation.x = 0.8;
  const h = group(b, 0, 0.092, 0.205);
  part(new THREE.SphereGeometry(0.046, 22, 18), fur, h).scale.set(1, 0.92, 0.96);
  part(new THREE.SphereGeometry(0.021, 14, 12), pale, h, 0, -0.014, 0.036);
  for (const s of [-1, 1]) { const e = part(new THREE.ConeGeometry(0.018, 0.036, 4), fur, h, s * 0.027, 0.046, -0.002); e.rotation.z = -s * 0.22; part(new THREE.SphereGeometry(0.0066, 10, 8), eye, h, s * 0.019, 0.007, 0.040); }
  const legs = [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([s, z]) => { const a = group(b, s * 0.036, -0.02, z * 0.115); part(limb(0.026, 0.014, 0.09), fur, a); const k = group(a, 0, -0.095, 0); part(limb(0.014, 0.0115, 0.075), fur, k); part(new THREE.SphereGeometry(0.016, 12, 10), pale, k, 0, -0.078, 0.007); return { a, k, ph: (s * z > 0 ? 0 : Math.PI) + (z > 0 ? 0 : 0.6) }; });
  const tail = []; let p = group(b, 0, 0.035, -0.155);
  for (let i = 0; i < 7; i++) { part(new THREE.CapsuleGeometry(0.0125 - i * 0.0008, 0.030, 5, 10), i % 2 ? dark : fur, p, 0, 0, -0.019).rotation.x = Math.PI / 2; tail.push(p); p = group(p, 0, 0, -0.038); }
  return {
    root, speed: 0.62,
    pose(d, t) {
      const f = d / 0.30 * 6.283;
      for (const l of legs) { l.a.rotation.x = -Math.sin(f + l.ph) * 0.5; l.k.rotation.x = Math.max(0, Math.cos(f + l.ph)) * 0.8; }
      tail.forEach((g, i) => { g.rotation.x = (i ? 0.24 : 0.35); g.rotation.y = Math.sin(t * 1.8 - i * 0.6) * 0.14; });
      h.rotation.y = Math.sin(t * 0.7) * 0.35; b.position.y = 0.203 + Math.sin(f * 2) * 0.003;
    },
  };
}

const ROUTES = {
  person: [[2.0, 7.2], [2.0, 4.7], [1.55, 1.8], [1.25, -1.2], [0.95, -4.35], 'wait', [1.25, -1.2], [1.55, 1.8], [2.0, 4.7], [2.0, 7.2]],
  cat: [[-7.2, 1.9], [-3.6, 0.6], [-0.4, 2.2], [2.8, 2.7], 'wait', [5.2, 1.0], [7.2, -1.4]],
};

export class Visitors {
  constructor(scene, height) { this.scene = scene; this.height = height; this.list = []; this.time = 0; }

  spawn(kind) {
    if (this.list.some((v) => v.kind === kind)) return;
    const v = { kind, ...(kind === 'cat' ? cat() : person()), route: [...ROUTES[kind]], dist: 0, wait: 0 };
    const [x, z] = v.route.shift(); v.x = x; v.z = z; v.ang = Math.atan2(v.route[0][0] - x, v.route[0][1] - z);
    this.scene.add(v.root); this.list.push(v); this.step(0);
  }

  step(dt) {
    this.time += dt;
    for (const v of this.list) {
      const n = v.route[0];
      if (n === 'wait') { v.wait += dt; if (v.wait > 6) { v.route.shift(); v.wait = 0; } } else if (n) {
        const dx = n[0] - v.x, dz = n[1] - v.z, d = Math.hypot(dx, dz), s = Math.min(d, v.speed * dt);
        const q = Math.atan2(dx, dz) - v.ang; v.ang += Math.atan2(Math.sin(q), Math.cos(q)) * Math.min(1, dt * 5);
        if (d > 1e-6) { v.x += dx / d * s; v.z += dz / d * s; v.dist += s; }
        if (d < 0.05) v.route.shift();
      }
      v.pose(v.dist, this.time);
      v.root.position.set(v.x, this.height(v.x, v.z), v.z); v.root.rotation.y = v.ang;
      if (!v.route.length) { this.scene.remove(v.root); v.root.traverse((o) => { o.geometry?.dispose(); }); }
    }
    this.list = this.list.filter((v) => v.route.length);
  }

  /** Radar: bahçedeki en yakın canlının yatay uzaklığı (m). */
  nearest(p) { return this.list.length ? Math.min(...this.list.map((v) => Math.hypot(v.x - p.x, v.z - p.z))) : null; }
  clear() { for (const v of this.list) this.scene.remove(v.root); this.list = []; }
}
