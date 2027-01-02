import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LFM, addLfm, fetchLfm, lfmBand } from '../js/lfm.js';
import { addHours, blend, localNow, modelDaily, forecastExtent } from '../js/snow.js';
import { modelsFor } from '../js/api.js';

const resort = { cc: 'JP', id: '7467b4b9' };
const elevations = [1183, 720, 257];
const models = modelsFor('JP');
const init = Date.parse('2026-12-31T15:00Z') / 1000;
const now = localNow(32400, init * 1000);
const time = Array.from({ length: 26 }, (_, i) => addHours(now, i - 1));
const hourly = { time };
for (const m of models) {
  hourly['temperature_2m_' + m] = time.map(() => -5);
  hourly['relative_humidity_2m_' + m] = time.map(() => 95);
  hourly['precipitation_' + m] = time.map(() => 1);
}
const fc = { offset: 32400, snow: elevations.map(() => ({ hourly })) };
const hours = Object.fromEntries(time.map((_, i) => [i, [1, 100, 8, 720]]));
const feed = { version: 1, init, points: { [resort.id]: hours } };
const merge = (data = feed, start = now) => addLfm(fc, resort, models, elevations, start, data);

test('Japanese forecast: valid LFM hours have one equal vote, only up to hour 18', () => {
  assert.deepEqual([0, 1, 6, 7, 10, 11, 18, 19, 24].map(lfmBand),
    [null, '0–6', '0–6', '6–10', '6–10', '10–18', '10–18', null, null]);
  const result = merge();
  assert.equal(result.used.size, 18);
  assert.equal(result.models.length, 7);
  assert.equal(models.length, 6);
  assert.ok(!hourly.temperature_2m_jma_lfm);
  const [top, mid, base] = result.snow.map(({ hourly }) => blend(hourly, result.models, 'r10'));
  time.forEach((_, i) => {
    const enabled = i >= 2 && i <= 19;
    assert.equal(top.n[i], enabled ? 7 : 6);
    assert.equal(top.snow[i], enabled ? 2 : 1);
  });
  assert.ok(top.t[2] < mid.t[2] && mid.t[2] < base.t[2]);
  assert.ok(base.rain[2] > top.rain[2]);
  const days = modelDaily(result.snow[0].hourly, LFM, 'r10', now);
  assert.deepEqual(forecastExtent(days), { end: '2027-01-01T18:00', total: 144 });
});

test('run length is measured from initialisation, including delivery delay', () => {
  const long = merge(feed, addHours(now, 2));
  assert.equal(long.used.size, 16);
  const short = merge({ ...feed, init: init + 3600 }, addHours(now, 3));
  assert.equal(short.used.size, 8);
  assert.ok(short.used.has(addHours(now, 11)));
  assert.ok(!short.used.has(addHours(now, 12)));
});

test('bad hours fall back individually and dry hours still participate', () => {
  const samples = { 1: [1, 90, 0, 10], 2: [2, 90, -1, 1], 4: [3, null, 1, 2],
    5: [1, 101, 1, 1], 6: [NaN, 90, 1, 10], 7: [1, 90, 1, 10] };
  const r = merge({ ...feed, points: { [resort.id]: samples } });
  assert.deepEqual([...r.used], [addHours(now, 1), addHours(now, 7)]);
  assert.equal(blend(r.snow[0].hourly, r.models).n[3], 6);
});

test('future, stale, absent, wrong-location and non-Japan data cannot change the forecast', () => {
  for (const data of [null, {}, { ...feed, points: {} }, { ...feed, init: init + 3600 },
    { ...feed, init: init - 4 * 3600 }, { ...feed, version: 2 }]) {
    assert.equal(merge(data).snow, fc.snow);
  }
  assert.equal(addLfm(fc, { ...resort, cc: 'CA' }, models, elevations, now, feed).models, models);
  assert.equal(addLfm({ ...fc, offset: 0 }, resort, models, elevations, now, feed).init, null);
});

test('unavailable LFM feed is optional and other countries do not request it', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  assert.equal(await fetchLfm({ cc: 'US' }), null);
  assert.equal(mock.mock.callCount(), 0);
  assert.equal(await fetchLfm(resort), null);
  assert.equal(mock.mock.callCount(), 1);
});
