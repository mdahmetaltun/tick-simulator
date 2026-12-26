import test from 'node:test';
import assert from 'node:assert/strict';
import { planLanes, routeAround, FlightBody, Coverage, pathLength } from '../static/drone/flight.js';

const area = { x0: -7, x1: 7, z0: -4.5, z1: 4.5 };
const obstacles = [{ x: 3, z: -1.5, r: 0.3 }, { x: -5, z: 3, r: 0.7 }, { x: 0, z: 0, r: 0.2 }];
const minGap = (path, list) => {
  let gap = Infinity;
  for (let i = 1; i < path.length; i++) for (let k = 0; k <= 40; k++) {
    const x = path[i - 1].x + (path[i].x - path[i - 1].x) * k / 40, z = path[i - 1].z + (path[i].z - path[i - 1].z) * k / 40;
    for (const o of list) gap = Math.min(gap, Math.hypot(x - o.x, z - o.z) - o.r);
  }
  return gap;
};

test('şeritler engellere güvenli mesafeden yaklaşmaz', () => {
  const path = planLanes(area, 0.45, obstacles, 0.4);
  assert.ok(minGap(path, obstacles) > 0.38, `en yakın ${minGap(path, obstacles)}`);
  assert.ok(pathLength(path) > 250 && pathLength(path) < 420);
});

test('şerit taraması alanın büyük bölümünü görür', () => {
  const path = planLanes(area, 0.45, obstacles, 0.4), cov = new Coverage(area);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], L = Math.hypot(b.x - a.x, b.z - a.z), yaw = Math.atan2(b.x - a.x, b.z - a.z);
    for (let d = 0; d <= L; d += 0.2) cov.mark(a.x + (b.x - a.x) * d / L, a.z + (b.z - a.z) * d / L, 0.155, 0.275, yaw);
  }
  assert.ok(cov.ratio > 0.9, `kapsama ${cov.ratio}`);
});

test('engel yoksa rota düz çizgidir', () => {
  assert.deepEqual(routeAround({ x: 0, z: 0 }, { x: 1, z: 1 }, [], 0.4), [{ x: 1, z: 1 }]);
});

test('gövde hedefte durur, hız sınırını aşmaz', () => {
  const b = new FlightBody({ x: 0, y: 1, z: 0 });
  let top = 0;
  for (let i = 0; i < 1200; i++) { b.moveTo({ x: 3, y: 0.5, z: 1 }, 1.2, 1 / 60); top = Math.max(top, b.speed); }
  assert.ok(Math.hypot(b.pos.x - 3, b.pos.y - 0.5, b.pos.z - 1) < 0.005);
  assert.ok(top <= 1.25);
});
