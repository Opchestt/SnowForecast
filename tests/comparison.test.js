import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addHours, blend, comparisonDays, comparisonSnow, forecastExtent, modelDaily } from '../js/snow.js';

const now = '2026-12-25T17:00';
const time = Array.from({ length: 384 }, (_, i) => addHours(now, i));

test('comparison extends past ten days, retains dry forecasts and drops trailing nulls', () => {
  const h = {
    time,
    temperature_2m: time.map(() => -5),
    precipitation: time.map((_, i) => i <= 376 ? 0 : null),
  };
  const gfs = modelDaily(h, 'gfs_seamless', 'auto', now);
  const empty = new Map();
  const days = comparisonDays([{ top: empty, base: gfs }], now);
  assert.equal(days.length, 17);
  assert.equal(days.at(-1), '2027-01-10');
  assert.equal(gfs.get(days.at(-1)).n, 3);
  assert.deepEqual(forecastExtent(gfs), { end: '2027-01-10T09:00', total: 0 });
  assert.deepEqual(forecastExtent(empty), { end: null, total: null });
  assert.deepEqual(comparisonDays([{ top: empty, base: empty }], now), []);
});

test('the 06:00 hour ends the previous ski day and the endpoint keeps its local date', () => {
  const after = '2026-12-31T04:00';
  const top = comparisonSnow([
    { time: after, snow: 50 },
    { time: '2026-12-31T06:00', snow: 2 },
    { time: '2027-01-02T06:00', snow: 1 },
    { time: '2027-01-02T07:00', snow: null },
  ], after);
  assert.deepEqual(comparisonDays([{ top, base: new Map() }], after),
    ['2026-12-30', '2026-12-31', '2027-01-01']);
  assert.deepEqual(forecastExtent(top), { end: '2027-01-02T06:00', total: 3 });
});

test('a single long-range model extends the table but not the multi-model average', () => {
  const h = {
    time: time.slice(0, 4),
    temperature_2m_a: [-5, -5, null, null], precipitation_a: [1, 0, 0, 0],
    temperature_2m_b: [-5, -5, -5, -5], precipitation_b: [1, 0, 0, null],
  };
  const a = modelDaily(h, 'a', 'auto', now);
  const b = modelDaily(h, 'b', 'auto', now);
  const mix = blend(h, ['a', 'b']);
  const avg = comparisonSnow(mix.time.map((time, i) => ({ time, snow: mix.snow[i] })), now);
  assert.equal(forecastExtent(a).end, time[1]);
  assert.equal(forecastExtent(b).end, time[2]);
  assert.equal(forecastExtent(avg).end, time[1]);
});
