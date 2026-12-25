import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStations, nearestStations, parseLatest, latestHourly, distanceKm, stationSnow,
  median3, sumGains, seasonStart, snotelSummary, ecccSummary, ecccDayStart, providerFor,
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
  const near = nearestStations(list, { lat: 42.868, lon: 140.6734, target: 257 });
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

test('depth gains ignore one-off sensor spikes', () => {
  assert.deepEqual(median3([10, 30, 10, 10]), [10, 10, 10, 10]);
  // a 15 cm rise that settles 3 cm the next hour counts as 12 cm
  assert.equal(sumGains([10, 10, 25, 22, 22, 40]), 12 + 18);
  assert.equal(sumGains([50, 48, 47]), 0);
  assert.equal(sumGains([10, null, 20]), 10);
});

test('season starts on 1 October', () => {
  assert.equal(seasonStart('2026-12-10'), '2026-10-01');
  assert.equal(seasonStart('2027-03-05'), '2026-10-01');
  assert.equal(seasonStart('2027-09-01'), '2027-10-01');
});

test('which station network covers a resort', () => {
  assert.equal(providerFor({ cc: 'JP', lat: 36.7, lon: 137.8 }), 'jma');
  assert.equal(providerFor({ cc: 'US', lat: 40.6, lon: -111.6 }), 'snotel');
  assert.equal(providerFor({ cc: 'CA', lat: 50.1, lon: -122.9 }), 'eccc');
  assert.equal(providerFor({ cc: 'CH', lat: 46, lon: 7.7 }), null);
  assert.equal(providerFor({ cc: '', lat: 39.6, lon: -106 }), 'snotel');
  assert.equal(providerFor({ cc: '', lat: 51, lon: -116 }), 'eccc');
});

test('SNOTEL hourly depths become depth now, 24 h change and daily gains', () => {
  const hourly = [];
  // 3 days of hours: depth 50 cm, +20 cm during the second day, then settles 2 cm
  for (let d = 8; d <= 10; d++) {
    for (let h = 0; h < 24; h++) {
      if (d === 10 && h > 5) break;
      let cm = 50;
      if (d === 9) cm = 50 + Math.min(20, h * 2);
      if (d === 10) cm = 68;
      hourly.push({ date: `2026-12-${String(d).padStart(2, '0')} ${String(h).padStart(2, '0')}:00`, cm });
    }
  }
  const s = snotelSummary(hourly, 2);
  assert.equal(s.depth, 68);
  assert.equal(s.time, '2026-12-10 05:00');
  assert.equal(s.change24, 68 - 60); // 2026-12-09 05:00 was 60
  assert.deepEqual(s.days.map((x) => x.date), ['2026-12-08', '2026-12-09']);
  assert.equal(s.days[0].v, 0);
  assert.equal(s.days[1].v, 20);
});

test('ECCC daily records: snowfall where measured, else depth gains', () => {
  const recs = [
    { LOCAL_DATE: '2026-12-06 00:00:00', SNOW_ON_GROUND: 97, TOTAL_SNOW: 3 },
    { LOCAL_DATE: '2026-12-07 00:00:00', SNOW_ON_GROUND: 99, TOTAL_SNOW: 10 },
    { LOCAL_DATE: '2026-12-08 00:00:00', SNOW_ON_GROUND: 107, TOTAL_SNOW: 8 },
    { LOCAL_DATE: '2026-12-09 00:00:00', SNOW_ON_GROUND: null, TOTAL_SNOW: null },
  ];
  const s = ecccSummary(recs, 3);
  assert.equal(s.lastDate, '2026-12-08');
  assert.equal(s.measuresSnow, true);
  assert.deepEqual(s.list.map((x) => x.v), [3, 10, 8]);
  assert.equal(s.season, 21);
  const depthOnly = ecccSummary(recs.map((x) => ({ ...x, TOTAL_SNOW: null })), 2);
  assert.equal(depthOnly.measuresSnow, false);
  assert.deepEqual(depthOnly.list.map((x) => x.v), [2, 8]);
  assert.equal(ecccSummary([{ LOCAL_DATE: '2026-12-01 00:00:00', SNOW_ON_GROUND: null, TOTAL_SNOW: null }]), null);
});

test('Canadian climate day: from 8 am local time; a depth gain belongs to the day before', () => {
  assert.equal(ecccDayStart(-122.9, true), 16); // Whistler: 08:00 PST
  assert.equal(ecccDayStart(-74.6, true), 13); // Tremblant: 08:00 EST
  assert.equal(ecccDayStart(-122.9, false), -8);
});
