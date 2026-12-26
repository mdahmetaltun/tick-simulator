// ============================================================================
// Uçuş planı ve kinematik (flight.js): Three.js'e bağlı değildir, testlenir.
// Koordinatlar metre; x-z yatay düzlem.
// ============================================================================

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Doğru parçası (a→b) engel çemberine giriyor mu? Girdiği/çıktığı t aralığı. */
export function segmentCircle(a, b, c, r) {
  const dx = b.x - a.x, dz = b.z - a.z, fx = a.x - c.x, fz = a.z - c.z;
  const A = dx * dx + dz * dz;
  if (A < 1e-12) return null;
  const B = 2 * (fx * dx + fz * dz), C = fx * fx + fz * fz - r * r, D = B * B - 4 * A * C;
  if (D <= 0) return null;
  const s = Math.sqrt(D), t0 = (-B - s) / (2 * A), t1 = (-B + s) / (2 * A);
  if (t1 <= 0 || t0 >= 1) return null;
  return [t0, t1];
}

/** a→b yolunu engellerin çevresinden dolaştırır; b dahil ara noktaları döndürür. */
export function routeAround(a, b, obstacles, clearance, bounds = null, depth = 0) {
  let first = null;
  for (const o of obstacles) {
    const r = o.r + clearance;
    // Hedef ya da başlangıç çemberin içindeyse engel, o uçtan çıkış yönünde sayılmaz
    if (Math.hypot(a.x - o.x, a.z - o.z) < r - 1e-6 || Math.hypot(b.x - o.x, b.z - o.z) < r - 1e-6) continue;
    const hit = segmentCircle(a, b, o, r);
    if (hit && (!first || hit[0] < first.t)) first = { t: hit[0], o, r };
  }
  if (!first || depth > 8) return [{ x: b.x, z: b.z }];
  const { o, r } = first, R = r * 1.02;
  // Çizgiyi son ana kadar izler, engele değdiği yerden çıkacağı yere yay çizer:
  // teğet geçiş daha kısa olurdu ama şeridin büyük bölümü taranmadan kalırdı
  const [t0, t1] = segmentCircle(a, b, o, R) || segmentCircle(a, b, o, r);
  const angleAt = (t) => Math.atan2(a.z + (b.z - a.z) * t - o.z, a.x + (b.x - a.x) * t - o.x);
  const s = angleAt(Math.max(0, t0)), e = angleAt(Math.min(1, t1));
  const arcs = [1, -1].map((dir) => {
    let sweep = (e - s) * dir;
    while (sweep < 0) sweep += Math.PI * 2;
    const n = Math.max(2, Math.ceil(sweep / 0.3)), k = 1 / Math.cos(sweep / n / 2);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const q = s + dir * sweep * (i / n);
      pts.push({ x: o.x + Math.cos(q) * R * k, z: o.z + Math.sin(q) * R * k });
    }
    const out = bounds && pts.some((p) => p.x < bounds.x0 || p.x > bounds.x1 || p.z < bounds.z0 || p.z > bounds.z1);
    return { pts, cost: sweep * R + (out ? 1e3 : 0) };
  });
  const arc = arcs[0].cost <= arcs[1].cost ? arcs[0].pts : arcs[1].pts;
  return [...arc, ...routeAround(arc[arc.length - 1], b, obstacles.filter((q) => q !== o), clearance, bounds, depth + 1)];
}

/** Bölgeyi z boyunca şeritlere böler; gidiş-geliş (boustrophedon) noktaları verir. */
export function planLanes(area, spacing, obstacles, clearance, inset = 0.14) {
  const width = area.z1 - area.z0, n = Math.max(1, Math.ceil(width / spacing - 1e-6));
  const blocked = (p) => obstacles.some((o) => Math.hypot(p.x - o.x, p.z - o.z) < o.r + clearance);
  const path = [];
  for (let i = 0; i < n; i++) {
    const z = area.z0 + (width * (i + 0.5)) / n;
    let a = { x: area.x0 + inset, z }, b = { x: area.x1 - inset, z };
    if (i % 2) [a, b] = [b, a];
    // Uçları engelin içinde kalan şeritler kısaltılır
    const dir = Math.sign(b.x - a.x);
    while (blocked(a) && (b.x - a.x) * dir > 0.1) a.x += dir * 0.05;
    while (blocked(b) && (b.x - a.x) * dir > 0.1) b.x -= dir * 0.05;
    if (blocked(a) || blocked(b)) continue;
    const from = path.length ? path[path.length - 1] : null;
    if (from) path.push(...routeAround(from, a, obstacles, clearance, area)); else path.push(a);
    path.push(...routeAround(a, b, obstacles, clearance, area));
  }
  return path;
}

export const pathLength = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0), 0);

/** İvme ve hız sınırlı uçuş gövdesi. pos: optik kafanın merceği. */
export class FlightBody {
  constructor(pos) {
    this.pos = { ...pos }; this.vel = { x: 0, y: 0, z: 0 }; this.acc = { x: 0, y: 0, z: 0 };
    this.yaw = 0; this.maxAcc = 1.8; this.clock = 0;
    this.jitter = { x: 0, y: 0, z: 0 };
  }

  /** Hedefe doğru, durabileceği hızla ilerler. Kalan mesafeyi döndürür. */
  moveTo(target, speed, dt, stop = true) {
    const d = { x: target.x - this.pos.x, y: target.y - this.pos.y, z: target.z - this.pos.z };
    const dist = Math.hypot(d.x, d.y, d.z);
    const v = stop ? Math.min(speed, Math.sqrt(2 * this.maxAcc * 0.55 * dist), dist * 3.2) : speed;
    const k = dist > 1e-6 ? v / dist : 0;
    for (const a of ['x', 'y', 'z']) {
      const want = d[a] * k;
      const dv = clamp((want - this.vel[a]) * Math.min(1, dt * 7), -this.maxAcc * dt, this.maxAcc * dt);
      this.acc[a] = dt > 0 ? dv / dt : 0;
      this.vel[a] += dv;
      this.pos[a] += this.vel[a] * dt;
    }
    return dist;
  }

  /** Havada asılı kalırken birkaç milimetrelik gerçekçi salınım. */
  hoverNoise(dt, amount = 1) {
    this.clock += dt;
    const t = this.clock, A = 0.0035 * amount;
    this.jitter.x = A * (Math.sin(t * 2.1) + 0.5 * Math.sin(t * 5.3 + 1));
    this.jitter.y = A * 0.7 * (Math.sin(t * 1.7 + 2) + 0.4 * Math.sin(t * 6.1));
    this.jitter.z = A * (Math.sin(t * 1.9 + 4) + 0.5 * Math.sin(t * 4.7 + 3));
  }

  get lens() { return { x: this.pos.x + this.jitter.x, y: this.pos.y + this.jitter.y, z: this.pos.z + this.jitter.z }; }
  get speed() { return Math.hypot(this.vel.x, this.vel.y, this.vel.z); }
}

/** Taranan alanı hücre hücre tutar. */
export class Coverage {
  constructor(area, cell = 0.125) {
    this.area = area; this.cell = cell;
    this.nx = Math.round((area.x1 - area.x0) / cell); this.nz = Math.round((area.z1 - area.z0) / cell);
    this.seen = new Uint8Array(this.nx * this.nz); this.count = 0;
  }

  /** Yönlü dikdörtgen ayak izini işaretler (yaw: ilerleme yönü). */
  mark(cx, cz, halfAlong, halfAcross, yaw) {
    const R = Math.hypot(halfAlong, halfAcross), s = Math.sin(yaw), c = Math.cos(yaw), { cell, area } = this;
    for (let j = Math.max(0, Math.floor((cz - R - area.z0) / cell)); j < Math.min(this.nz, (cz + R - area.z0) / cell); j++) {
      for (let i = Math.max(0, Math.floor((cx - R - area.x0) / cell)); i < Math.min(this.nx, (cx + R - area.x0) / cell); i++) {
        const dx = area.x0 + (i + 0.5) * cell - cx, dz = area.z0 + (j + 0.5) * cell - cz;
        if (Math.abs(dx * s + dz * c) > halfAlong || Math.abs(dx * c - dz * s) > halfAcross) continue;
        const k = j * this.nx + i;
        if (!this.seen[k]) { this.seen[k] = 1; this.count++; }
      }
    }
  }

  get ratio() { return this.count / this.seen.length; }
}
