import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REGIONS, regionOf, candidates, snowSums, ranked, fetchRanking,
} from '../js/rank.js';
import { slr } from '../js/snow.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} ≉ ${b}`);
const NOW = 1_800_000_000 - (1_800_000_000 % 3600); // an exact hour, Unix seconds

/** Hourly data from now-167 h to now+168 h, like Open-Meteo with past_hours=167&forecast_hours=169. */
function hours(fn) {
  const time = [];
  const T = [];
  const RH = [];
  const P = [];
  for (let h = -167; h <= 168; h++) {
    const v = fn(h);
    time.push(NOW + h * 3600);
    T.push(v.t);
    RH.push(v.rh ?? 90);
    P.push(v.p);
  }
  return { time, temperature_2m: T, relative_humidity_2m: RH, precipitation: P };
}

test('regions: countries map to one ranking region', () => {
  assert.equal(regionOf('JP'), 'jp');
  assert.equal(regionOf('CA'), 'na');
  assert.equal(regionOf('CH'), 'eu');
  assert.equal(regionOf('KR'), 'ea');
  assert.equal(regionOf('NZ'), null);
  assert.equal(regionOf(''), null);
});

test('candidates: biggest resorts of the region by lifts, then vertical', () => {
  const list = [
    { id: 'a', cc: 'JP', lifts: 5, base: 500, top: 1000 },
    { id: 'b', cc: 'JP', lifts: 20, base: 300, top: 1200 },
    { id: 'c', cc: 'JP', lifts: 5, base: 400, top: 1400 },
    { id: 'd', cc: 'US', lifts: 30, base: 2000, top: 3000 },
    { id: 'e', cc: 'JP', lifts: 50, base: 800, top: 800 }, // no vertical: no summit to rank
  ];
  assert.deepEqual(candidates(list, 'jp').map((r) => r.id), ['b', 'c', 'a']);
  assert.deepEqual(candidates(list, 'na').map((r) => r.id), ['d']);
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `r${i}`, cc: 'JP', lifts: i, base: 0, top: 100 }));
  assert.equal(candidates(many, 'jp').length, REGIONS.jp.n);
  assert.equal(candidates(many, 'jp')[0].id, 'r399');
});

test('snow sums: past and future windows, every snow-to-liquid mode', () => {
  // 1 mm every hour at -10 °C in the past, 2 mm per hour at +8 °C (rain) in the future
  const s = snowSums(hours((h) => (h <= 0 ? { p: 1, t: -10 } : { p: 2, t: 8 })), NOW, [null]);
  const perHour = slr(-10) / 10;
  near(s.auto.p24, 24 * perHour, 0.1);
  near(s.auto.p72, 72 * perHour, 0.1);
  near(s.auto.p168, 168 * perHour, 0.1);
  assert.equal(s.auto.f24, 0);
  assert.equal(s.auto.f72, 0);
  assert.equal(s.auto.f168, 0);
  near(s.r10.p24, 24, 0.01);
  near(s.r7.p24, 24 * 0.7, 0.01);
});

test('snow sums: a window missing more than 3 hours is unknown', () => {
  const s = snowSums(hours((h) => ({ p: h > -10 && h <= -5 ? null : 1, t: -5 })), NOW, [null]);
  assert.equal(s.auto.p24, null);
  assert.equal(s.auto.p168, null);
  assert.ok(s.auto.f72 > 0);
  // the forecast running out early (e.g. a model that ends after 4 days)
  const short = snowSums(hours((h) => ({ p: h > 96 ? null : 1, t: -5 })), NOW, [null]);
  assert.equal(short.auto.f168, null);
  assert.ok(short.auto.f72 > 0);
  assert.ok(short.auto.p24 > 0);
});

test('snow sums: averaged over the region\'s models, whichever are left', () => {
  const a = hours(() => ({ p: 1, t: -5 }));
  const b = hours((h) => ({ p: h > 96 ? null : 3, t: -5 }));
  const c = hours((h) => ({ p: 2, t: h > 0 ? 9 : -5 }));
  const h = { time: a.time };
  for (const [m, x] of Object.entries({ a, b, c })) {
    for (const k of ['temperature_2m', 'relative_humidity_2m', 'precipitation']) h[`${k}_${m}`] = x[k];
  }
  const s = snowSums(h, NOW, ['a', 'b', 'c']);
  near(s.r10.p24, 24 * 2, 0.06); // (1 + 3 + 2) / 3 mm at 10:1
  near(s.r10.f24, 24 * (4 / 3), 0.06); // c brings rain
  near(s.r10.f168, 96 * (4 / 3) + 72 * 0.5, 0.06); // b has ended: a and c only
});

test('ranked: highest first, unknowns dropped, limited', () => {
  const items = [
    { id: 'a', sums: { auto: { p24: 3 } } },
    { id: 'b', sums: { auto: { p24: null } } },
    { id: 'c', sums: { auto: { p24: 12 } } },
    { id: 'd', sums: { auto: { p24: 7 } } },
  ];
  assert.deepEqual(ranked(items, 'p24', 'auto').map((x) => x.id), ['c', 'd', 'a']);
  assert.deepEqual(ranked(items, 'p24', 'auto', 2).map((x) => [x.id, x.v]), [['c', 12], ['d', 7]]);
  assert.deepEqual(ranked(items, 'p24', 'r10'), []);
});

test('fetchRanking: summits in chunks of 100 locations, then served from cache', async () => {
  const list = Array.from({ length: 230 }, (_, i) => ({
    id: `x${i}`, cc: 'JP', lifts: 300 - i, lat: 36 + i / 100, lon: 138, base: 500, top: 1000 + i,
  }));
  const urls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    const n = new URL(String(url)).searchParams.get('latitude').split(',').length;
    // first location of every chunk is warm (rain), the rest cold (snow)
    const locs = Array.from({ length: n }, (_, k) => ({ hourly: hours(() => ({ p: 1, t: k === 0 ? 5 : -10 })) }));
    return { ok: true, status: 200, json: async () => locs };
  };
  try {
    const nowMs = NOW * 1000 + 15 * 60 * 1000;
    const d = await fetchRanking('jp', list, { nowMs });
    assert.equal(urls.length, 3);
    const q = new URL(urls[0]).searchParams;
    assert.equal(q.get('latitude').split(',').length, 100);
    assert.equal(q.get('elevation').split(',')[1], '1001');
    assert.equal(q.get('models'), REGIONS.jp.models.join(','));
    assert.equal(q.get('past_hours'), '167');
    assert.equal(q.get('forecast_hours'), '169');
    assert.equal(new URL(urls[2]).searchParams.get('latitude').split(',').length, 30);
    assert.equal(d.items.length, 230);
    assert.deepEqual(d.items.slice(0, 2).map((x) => x.id), ['x0', 'x1']);
    assert.equal(d.items[0].sums.auto.p24, 0); // +5 °C: rain
    assert.ok(d.items[1].sums.auto.p24 > 20);
    assert.equal(d.items[100].sums.auto.f168, 0); // first of the second chunk
    assert.ok(d.items[101].sums.auto.f168 > 100);
    await fetchRanking('jp', list, { nowMs: nowMs + 30 * 60 * 1000 });
    assert.equal(urls.length, 3, 'second call within the hour uses the cache');
  } finally {
    globalThis.fetch = realFetch;
  }
});
