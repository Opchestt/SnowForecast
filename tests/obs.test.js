import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStations, nearestStations, parseLatest, latestHourly, distanceKm, stationSnow,
} from '../js/obs.js';

const TABLE = {
  16217: { elems: '11111111', lat: [42, 54.1], lon: [140, 45.4], alt: 176, kjName: '倶知安', enName: 'Kutchan' },
  16272: { elems: '01000000', lat: [42, 50.0], lon: [140, 40.0], alt: 113, kjName: 'ニセコ', enName: 'Niseko' },
  16281: { elems: '11112010', lat: [42, 45.0], lon: [140, 48.0], alt: 440, kjName: '真狩', enName: 'Makkari' },
  48141: { elems: '11112110', lat: [36, 41.9], lon: [137, 51.7], alt: 703, kjName: '白馬', enName: 'Hakuba' },
};

test('only snow-depth stations are kept, with decimal coordinates', () => {
  const list = parseStations(TABLE);
  assert.deepEqual(list.map((s) => s.code).sort(), ['16217', '48141']);
  const k = list.find((s) => s.code === '16217');
  assert.ok(Math.abs(k.lat - 42.9017) < 1e-3 && Math.abs(k.lon - 140.7567) < 1e-3);
});

test('nearest stations are found by distance and limited to the range', () => {
  const list = parseStations(TABLE);
  const near = nearestStations(list, { lat: 42.868, lon: 140.6734, base: 257 });
  assert.equal(near.length, 1);
  assert.equal(near[0].code, '16217');
  assert.ok(near[0].km > 5 && near[0].km < 10, `${near[0].km}`);
  assert.ok(Math.abs(distanceKm(0, 0, 0, 1) - 111.2) < 0.2);
});

test('latest time and hourly record parsing', () => {
  assert.deepEqual(parseLatest('2026-12-10T20:50:00+09:00\n'), { date: '2026-12-10', hour: 20 });
  const block = {
    20261210180000: { snow: [19, 0], snow24h: [2, 0] },
    20261210181000: { temp: [-7, 0] },
    20261210190000: { snow: [20, 0], snow24h: [3, 0] },
    20261210195000: { temp: [-7, 0] },
  };
  assert.deepEqual(latestHourly(block), { key: '20261210190000', rec: { snow: [20, 0], snow24h: [3, 0] } });
  assert.equal(latestHourly({}), null);
});

test('station snow: current values and the previous full days', async () => {
  const daily = (d, s, depth) => ({ [`${d}000000`]: { snow: [depth, 0], snow24h: [s, 0] } });
  const files = {
    'latest_time.txt': '2026-12-10T20:50:00+09:00',
    '16217/20261210_18.json': { 20261210200000: { snow: [19, 0], snow24h: [5, 0] } },
    '16217/20261210_00.json': daily('20261210', 4, 18),
    '16217/20261209_00.json': daily('20261209', 0, 15),
  };
  globalThis.fetch = async (url) => {
    const key = Object.keys(files).find((k) => url.endsWith(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    const body = files[key];
    return { ok: true, status: 200, json: async () => body, text: async () => body };
  };
  const r = await stationSnow('16217', 3);
  assert.equal(r.depth, 19);
  assert.equal(r.s24, 5);
  assert.equal(r.time, '12/10 20:00');
  assert.deepEqual(r.days, [
    { date: '2026-12-07', snow: null, depth: null },
    { date: '2026-12-08', snow: 0, depth: 15 },
    { date: '2026-12-09', snow: 4, depth: 18 },
  ]);
});
