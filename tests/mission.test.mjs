import test from 'node:test';
import assert from 'node:assert/strict';
import { Mission, pulsesFor } from '../static/drone/mission.js';

// Kameranın yerine geçen sahte algı: ayak izindeki canlıları bildirir.
function rig({ creatures, radar = () => null, ...opt }) {
  const log = [], area = { x0: 0, x1: 3, z0: 0, z1: 1.8 };
  const read = (c) => (c ? { found: true, p: c.p, x: c.x, y: 0, z: c.z, sizeMm: 5, dark: c.dead ? 40 : 100 } : { found: false, p: 0 });
  const at = (t) => creatures.find((c) => Math.hypot(c.x - t.x, c.z - t.z) < 0.01);
  const m = new Mission({
    area, obstacles: [], pad: { x: -1, y: 1.85, z: -1 }, thresholds: { t_high: 0.977, t_low: 0.05 },
    sense: {
      scan: async (l) => ({ targets: creatures.filter((c) => Math.abs(c.x - l.x) < 0.155 && Math.abs(c.z - l.z) < 0.275).map((c) => ({ x: c.x, y: 0, z: c.z, sizeMm: 5 })) }),
      looks: async (l, ts) => ts.map((t) => read(at(t))), inspect: async (l, t) => read(at(t)), radar,
    },
    act: { ground: () => 0, emit: (type, d) => log.push({ type, ...d, t: m?.t }), pulse: (l, aim) => { log.push({ type: 'pulse', speed: m.body.speed, h: l.y, lock: m.lock }); const c = at(aim); if (c && ++c.hits >= 5) c.dead = true; } },
    ...opt,
  });
  return { m, log };
}
const tick = (x, z, p = 0.99) => ({ x, z, p, hits: 0 });
async function run(m, until, max = 60000, each = () => {}) {
  for (let i = 0; i < max && !until(); i++) { if (!m.update(1 / 30)) await new Promise((r) => setImmediate(r)); else if (i % 4 === 0) await null; each(); }
}

test('görev: tarar, keneyi vurur, başka canlıya ateş etmez, platforma döner', async () => {
  const c = [tick(1.2, 0.5), tick(2.4, 1.4), { ...tick(0.7, 1.1, 0.02) }];
  const { m, log } = rig({ creatures: c }); m.start();
  await run(m, () => m.state === 'done');
  assert.equal(m.state, 'done'); assert.equal(m.stats.kills, 2); assert.equal(c[2].hits, 0);
  assert.ok(m.coverage.ratio > 0.93, `kapsama ${m.coverage.ratio}`);
  for (const p of log.filter((e) => e.type === 'pulse')) { assert.ok(p.speed <= 0.05); assert.ok(Math.abs(p.h - 0.30) < 0.03); }
  assert.ok(Math.abs(m.body.pos.y - 1.85) < 1e-6);
});

test('eşiğin altında kalan şüpheliye ateş edilmez', async () => {
  const c = [tick(1.2, 0.5, 0.9)], { m, log } = rig({ creatures: c }); m.start();
  await run(m, () => m.state === 'done');
  assert.equal(log.filter((e) => e.type === 'pulse').length, 0); assert.ok(m.stats.unsure >= 1);
});

test('insan yaklaşınca atış hemen kesilir, 60 sn kilitli kalır, sonra görev sürer', async () => {
  const c = [tick(1.2, 0.5)]; let near = false, cut = null;
  const { m, log } = rig({ creatures: c, radar: () => (near ? 2 : null) }); m.start();
  await run(m, () => m.stats.shots === 2); assert.equal(m.state, 'fire');
  near = true; cut = m.t; await run(m, () => m.t > cut + 5); near = false; const left = m.t;
  const shots = m.stats.shots; assert.equal(shots, 2);
  await run(m, () => m.stats.shots > shots);
  assert.ok(m.t - left >= 60, `kilit ${m.t - left}`); assert.equal(log.filter((e) => e.type === 'pulse' && e.lock > 0).length, 0);
  await run(m, () => m.state === 'done'); assert.equal(m.stats.kills, 1);
});

test('elle onayda onaysız atış olmaz', async () => {
  const { m } = rig({ creatures: [tick(1.2, 0.5)], manual: true }); m.start();
  await run(m, () => m.state === 'confirm'); const t = m.t; await run(m, () => m.t > t + 10);
  assert.equal(m.stats.shots, 0); m.approve(true); await run(m, () => m.state === 'done'); assert.equal(m.stats.kills, 1);
});

test('pil azalınca döner, şarj olur, kalan alanı tamamlar', async () => {
  const { m } = rig({ creatures: [], cfg: { flightTime: 24 } }); m.start();
  await run(m, () => m.state === 'done'); assert.ok(m.stats.charges >= 1); assert.ok(m.coverage.ratio > 0.93);
});

test('algı yanıt vermezse benzetim saati bekler', async () => {
  const { m } = rig({ creatures: [] }); m.sense.scan = () => new Promise(() => {}); m.start();
  await run(m, () => m.state === 'scan'); let held = false;
  for (let i = 0; i < 200; i++) if (!m.update(1 / 30)) held = true;
  assert.ok(held); const t = m.t; m.update(1 / 30); assert.equal(m.t, t);
});

test('darbe sayısı sabit cihazın kuralıyla aynı', () => { assert.equal(pulsesFor(3.5), 4); assert.equal(pulsesFor(1), 1); assert.equal(pulsesFor(20), 26); });

test('yapay zekâ çökerse ateş etmeden platforma döner', async () => {
  const { m, log } = rig({ creatures: [tick(1.2, 0.5)] }); m.sense.looks = m.sense.scan = async () => { throw new Error('bağlantı yok'); }; m.start();
  await run(m, () => m.state === 'done');
  assert.equal(m.state, 'done'); assert.equal(m.stats.shots, 0); assert.equal(log.filter((e) => e.type === 'error').length, 2);
});

test('yürüyen keneyi önünden vurur; gözden kaybolanı vuruldu saymaz', async () => {
  for (const vanish of [false, true]) {
    const c = tick(1.2, 0.5); let hits = 0, shots = 0;
    const see = () => (vanish && shots > 3 ? { found: false, p: 0 } : { found: true, p: 0.99, x: c.x, y: 0, z: c.z, sizeMm: 5, dark: 100 });
    const { m } = rig({ creatures: [c] }); m.sense.looks = async () => [see()]; m.sense.inspect = async () => see();
    m.act.pulse = (l, a) => { shots++; if (Math.hypot(a.x - c.x, a.z - c.z) < 0.0012) hits++; }; m.start();
    await run(m, () => m.stats.kills || m.stats.unsure || m.state === 'done', 60000, () => { if (m.state === 'fire') c.x += 0.0085 / 30; });
    assert.equal(m.stats.kills, 0); assert.ok(hits / shots > 0.9, `isabet ${hits}/${shots}`);
  }
});

test('zeminden yükselmeyen lekeye, yapay zekâ kene dese bile ateş edilmez', async () => {
  const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }), inspect = m.sense.inspect;
  m.sense.inspect = async (...a) => ({ ...await inspect(...a), relief: 0.1 }); m.start();
  await run(m, () => m.state === 'done');
  assert.equal(log.filter((e) => e.type === 'pulse').length, 0); assert.ok(m.stats.rejected >= 1);
});

test('ilk hızlı bakışta seçilemeyen keneye başka açıdan bir kez daha bakılır, sonra vazgeçilir', async () => {
  for (const [good, kills] of [[2, 1], [99, 0]]) {
    const c = [tick(1.2, 0.5)], { m } = rig({ creatures: c, cfg: { quickLooks: 2 } }), looks = m.sense.looks, seen = [];
    m.sense.looks = async (l, ts) => { seen.push({ x: l.x, z: l.z, t: m.t }); return seen.length < good ? ts.map(() => ({ found: false, p: 0 })) : looks(l, ts); };
    m.start(); await run(m, () => m.state === 'done' || (seen.length > 1 && m.t > seen[0].t + 5 && kills === 0));
    assert.equal(m.stats.kills, kills); assert.equal(seen.length >= 2, true);
    assert.ok(Math.hypot(seen[1].x - seen[0].x, seen[1].z - seen[0].z) >= 0.08);
    if (!kills) assert.equal(seen.length, 2);
  }
});

test('atış sırasında kene belirgin kararıp öyle kalırsa kalan darbeler atılmaz; tek karelik gölge atışı kesmez', async () => {
  for (const [dead, spent] of [[true, [5, 7]], [false, [9, 40]]]) {
    const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }), inspect = m.sense.inspect; let n = 0;
    m.sense.inspect = async (l, t, track) => { const r = await inspect(l, t, track); if (!dead && r.found) r.dark = track && m.state === 'fire' && ++n === 4 ? 40 : 100; return r; };
    m.start(); await run(m, () => m.state === 'done' || log.some((e) => e.type === 'state' && e.state === 'verify'));
    const shots = log.filter((e) => e.type === 'pulse').length;
    assert.ok(shots >= spent[0] && shots <= spent[1], `darbe ${shots}`);
  }
});

test('bakış açısı değişince koyulaşan canlı kene ateş edilmeden vuruldu sayılmaz, atış da erken kesilmez', async () => {
  const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }), inspect = m.sense.inspect; let first = null;
  // Yandan incelenirken açık renk, tam tepeden koyu görünür; ölünce daha da koyulaşır
  m.sense.inspect = async (l, t, track) => { const r = await inspect(l, t, track), side = m.state === 'inspect'; if (r.found) r.dark = (side ? 100 : 72) * (c[0].dead ? 0.4 : 1); return r; };
  m.start(); await run(m, () => m.stats.kills || m.state === 'done');
  first = log.findIndex((e) => e.type === 'state' && e.state === 'verify');
  assert.ok(log.slice(0, first).filter((e) => e.type === 'pulse').length >= 5, 'ilk atış erken kesildi');
  assert.equal(m.stats.kills, 1); assert.ok(c[0].dead);
});

test('hiç darbe atılmadıysa karanlık görünen kene vuruldu sayılmaz; ateş, kenenin tanındığı açıdan açılır', async () => {
  const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }), inspect = m.sense.inspect; let gap = 0, seen = null;
  m.sense.inspect = async (l, t, track) => { const r = await inspect(l, t, track); if (m.state === 'inspect') seen = l; if (m.state === 'fire' && !m.target.total) gap = Math.max(gap, Math.hypot(l.x - seen.x, l.z - seen.z)); if (m.state === 'fire') return { found: false, p: 0 }; if (m.state === 'verify') r.dark = 20; return r; };
  m.start(); await run(m, () => m.stats.unsure || m.stats.kills || m.state === 'done');
  assert.equal(m.stats.shots, 0); assert.equal(m.stats.kills, 0); assert.ok(gap <= 0.03, `sapma ${gap}`);
});

test('ikinci atıştan önce hedef yapay zekâyla yeniden tanınır: araya giren başka canlıya ateş edilmez', async () => {
  const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }), inspect = m.sense.inspect;
  // İlk atıştan sonra izlenen lekenin yerinde artık başka bir canlı var: kararmaz, model onu kene saymaz
  m.sense.inspect = async (l, t, track) => { const r = await inspect(l, t, track); if (m.target?.salvos && m.state !== 'fire') { r.dark = 100; if (!track) r.p = 0.01; } return r; };
  c[0].hits = -1e6; m.start(); await run(m, () => m.stats.unsure || m.stats.kills || m.state === 'done');
  assert.equal(log.filter((e) => e.type === 'fire').length, 1); assert.equal(m.stats.kills, 0); assert.equal(m.stats.unsure, 1);
});

test('etkisiz kalan atıştan sonra kene yeniden tanınırsa atış yinelenir', async () => {
  const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }); c[0].hits = -14; m.start();
  await run(m, () => m.state === 'done');
  assert.ok(log.filter((e) => e.type === 'fire').length >= 2); assert.equal(m.stats.kills, 1);
});

test('hızlı bakışta düz ölçülen ama kene denen yer elenmez, yakından bakılır; toprak lekesi yine elenir', async () => {
  for (const [p, seen] of [[0.9, 1], [0.2, 0]]) {
    const { m } = rig({ creatures: [tick(1.2, 0.5, p)] }), looks = m.sense.looks;
    m.sense.looks = async (l, ts) => (await looks(l, ts)).map((r) => ({ ...r, relief: 0 })); m.start();
    await run(m, () => m.state === 'done'); assert.equal(m.stats.inspected > 0 ? 1 : 0, seen);
  }
});

test('yeni atışta tek darbe atılmadan ne atış kesilir ne de kene vuruldu sayılır', async () => {
  const c = [tick(1.2, 0.5)], { m, log } = rig({ creatures: c }), inspect = m.sense.inspect; c[0].hits = -1e6;
  // İlk atıştan sonra kene gölgeye girer: canlıdır ama koyu görünür
  m.sense.inspect = async (l, t, track) => { const r = await inspect(l, t, track); if (r.found) r.dark = m.target?.salvos >= 2 ? 60 : 100; return r; };
  m.start(); await run(m, () => m.target?.salvos === 2 && m.state === 'verify');
  const i = log.findLastIndex((e) => e.type === 'fire'); assert.ok(log.slice(i).some((e) => e.type === 'pulse'));
});

test('inceleme sürerken yürüyen kene kaybedilmez', async () => {
  const c = tick(1.2, 0.5), { m } = rig({ creatures: [c] }); let looks = 0;
  const see = (p) => ({ found: true, p, x: c.x, y: 0, z: c.z, sizeMm: 5, dark: c.dead ? 40 : 100 });
  m.sense.looks = async () => [see(0.99)];
  m.sense.inspect = async (l, t, track) => see(track || ++looks > 4 ? 0.99 : 0.8);      // önce kararsız, sonra emin
  m.act.pulse = (l, a) => { if (Math.hypot(a.x - c.x, a.z - c.z) < 0.003 && ++c.hits >= 5) c.dead = true; };
  m.start(); await run(m, () => m.stats.kills || m.stats.unsure || m.stats.rejected || m.state === 'done', 60000, () => { if (m.state === 'inspect') c.x += 0.0085 / 30; });
  assert.ok(looks > 4); assert.equal(m.stats.kills, 1);
});

test('hızlı bakış uzun sürse de tarama kareleri seyrekleşmez: her yer en az iki karede görünür', async () => {
  const { m } = rig({ creatures: [tick(1.2, 0.5, 0.01), tick(1.6, 0.6, 0.01), tick(2.1, 0.4, 0.01)], cfg: { maxScanLag: 4 } }), at = [], { scan, looks } = m.sense;
  const later = (s, f) => { const t0 = m.t; return new Promise((ok) => { const go = () => (m.t - t0 >= s ? ok(f()) : setImmediate(go)); go(); }); };
  m.sense.scan = (l) => { at.push({ x: l.x, z: l.z }); return later(0.12, () => scan(l)); }; m.sense.looks = (l, ts) => later(0.7, () => looks(l, ts));
  m.start(); await run(m, () => m.state === 'done');
  const gaps = at.slice(1).map((p, i) => Math.hypot(p.x - at[i].x, p.z - at[i].z)).filter((d) => d < 0.4);
  assert.ok(Math.max(...gaps) < 0.2, `en büyük aralık ${Math.max(...gaps)}`); assert.ok(m.stats.looks >= 3);
});
