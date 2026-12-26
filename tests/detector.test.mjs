import test from 'node:test';
import assert from 'node:assert/strict';
import { findCreature } from '../static/drone/detector.js';

// Yeşil zemin üstünde kızıl-kahve oval gövde; istenirse üstünden parlak bir yaprak geçer.
function frame(shade, blade) {
  const W = 200, a = new Uint8ClampedArray(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    let c = [90, 120, 50];
    if (((x - 100) / 22) ** 2 + ((y - 100) / 30) ** 2 < 1) c = [110 * shade, 60 * shade, 45 * shade];
    if (blade && Math.abs(y - 100 - (x - 100) * 0.3) < 7) c = [150, 200, 90];
    a.set([...c, 255], (y * W + x) * 4);
  }
  return findCreature(a, W, { pxPerMm: 9 });
}

test('koyuluk canlının kendisinden okunur: üstünden geçen yaprak kararmayı gizlemez', () => {
  for (const blade of [false, true]) {
    const alive = frame(1, blade), dead = frame(0.6, blade);
    assert.ok(alive && dead); assert.ok(Math.abs(dead.dark / alive.dark - 0.6) < 0.03, `oran ${dead.dark / alive.dark}`);
  }
});
