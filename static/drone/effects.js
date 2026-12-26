import * as THREE from '../vendor/three.module.min.js';

// 445 nm ışın, çarpma parıltısı, ince duman ve ekran işaretleri.

function radial(stops, size = 128) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), h = size / 2, r = g.createRadialGradient(h, h, 0, h, h, h);
  for (const [t, col] of stops) r.addColorStop(t, col);
  g.fillStyle = r; g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}
function ring(color, cross) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'); g.lineWidth = 9; g.strokeStyle = 'rgba(5,8,20,0.55)';
  for (let k = 0; k < 2; k++) {
    g.beginPath(); g.arc(64, 64, 46, 0, 6.3); g.stroke();
    if (cross) { g.beginPath(); g.moveTo(44, 44); g.lineTo(84, 84); g.moveTo(84, 44); g.lineTo(44, 84); g.stroke(); }
    g.lineWidth = 5; g.strokeStyle = color;
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class Effects {
  constructor(scene) {
    this.group = new THREE.Group(); this.marks = new THREE.Group(); scene.add(this.group, this.marks);
    const add = (geo, color, opacity) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); this.group.add(m); return m; };
    this.halo = add(new THREE.CylinderGeometry(0.0032, 0.0014, 1, 14, 1, true), new THREE.Color(0.5, 0.9, 3.0), 0.40);
    this.core = add(new THREE.CylinderGeometry(0.0009, 0.0006, 1, 10, 1, true), new THREE.Color(3.2, 4.0, 6.0), 1);
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: radial([[0, 'rgba(255,255,255,1)'], [0.12, 'rgba(170,200,255,.7)'], [0.35, 'rgba(70,100,255,.16)'], [0.65, 'rgba(50,80,255,.04)'], [1, 'rgba(40,60,255,0)']]), color: new THREE.Color(1.6, 2.0, 3.6), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false }));
    this.light = new THREE.PointLight(0x4f74ff, 0, 0.5, 2);
    this.group.add(this.flash); scene.add(this.light);           // ışık sayısı değişirse bütün gölgelendiriciler yenilenir: hep sahnede durur
    this.beamT = 0; this.puffs = [];
    this.puffTex = radial([[0, 'rgba(225,228,232,.5)'], [0.5, 'rgba(215,220,226,.2)'], [1, 'rgba(210,215,222,0)']]);
    this.suspectMat = new THREE.SpriteMaterial({ map: ring('#ffb627', false), sizeAttenuation: false, depthTest: false, transparent: true, fog: false, toneMapped: false });
    this.killMat = new THREE.SpriteMaterial({ map: ring('#ff4f6d', true), sizeAttenuation: false, depthTest: false, transparent: true, fog: false, toneMapped: false });
    this.cursor = null; this.step(0);
  }

  beam(from, to) {
    const a = new THREE.Vector3().copy(from), b = new THREE.Vector3().copy(to), d = b.clone().sub(a), len = d.length();
    for (const m of [this.halo, this.core]) { m.position.copy(a).add(b).multiplyScalar(0.5); m.scale.set(1, len, 1); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), d.normalize()); }
    this.flash.position.copy(b); this.light.position.copy(b).y += 0.012;
    this.beamT = 0.06;                                                   // 50 ms darbe
  }

  puff(at, scale) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puffTex, transparent: true, depthWrite: false, opacity: 0.5 }));
    s.position.copy(at); s.material.rotation = Math.random() * 6.28;
    this.puffs.push({ s, t: 0, k: 0.0035 * Math.sqrt(scale) * (0.8 + Math.random() * 0.5), vx: (Math.random() - 0.5) * 0.016, vz: (Math.random() - 0.5) * 0.016 }); this.group.add(s);
  }

  mark(at, kind) { const s = new THREE.Sprite(kind === 'kill' ? this.killMat : this.suspectMat); s.scale.setScalar(0.034); s.position.copy(at); s.renderOrder = 9; this.marks.add(s); return s; }
  target(at) { if (this.cursor) { this.marks.remove(this.cursor); this.cursor = null; } if (at) this.cursor = this.mark(at, 'suspect'); }
  clear() { this.target(null); this.marks.clear(); for (const p of this.puffs) this.group.remove(p.s); this.puffs = []; this.beamT = 0; this.step(0); }

  step(dt) {
    this.beamT = Math.max(0, this.beamT - dt);
    const on = this.beamT > 0; this.halo.visible = this.core.visible = this.flash.visible = on;
    this.flash.scale.setScalar(0.035); this.light.intensity = on ? 0.05 : 0;
    for (const p of this.puffs) {
      p.t += dt; const a = p.t / 1.6; p.s.position.x += p.vx * dt; p.s.position.z += p.vz * dt; p.s.position.y += dt * 0.030;
      p.s.scale.setScalar(p.k * (1 + a * 7)); p.s.material.opacity = 0.42 * Math.max(0, 1 - a) * Math.min(1, a * 8);
      if (a >= 1) { this.group.remove(p.s); p.s.material.dispose(); }
    }
    this.puffs = this.puffs.filter((p) => p.t < 1.6);
  }
}
