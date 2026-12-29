import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addHours, blend, buildRows, localNow, next24Hours, nextNight, sumWindow } from '../js/snow.js';

const now = '2026-12-31T22:00';
const time = Array.from({ length: 26 }, (_, i) => addHours(now, i));

test('24 resort-local hour endings cross midnight and match the board window', () => {
  const local = localNow(9 * 3600, Date.parse('2026-12-31T13:48:00Z'));
  assert.equal(local, now);
  const rows = time.map((time, i) => ({ time, snow: i + 1, rain: 0 }));
  const hours = next24Hours(rows, local);
  assert.equal(hours.length, 24);
  assert.equal(hours[0].time, '2026-12-31T23:00');
  assert.equal(hours[1].time, '2027-01-01T00:00');
  assert.equal(hours.at(-1).time, '2027-01-01T22:00');
  assert.equal(hours.reduce((sum, r) => sum + r.snow, 0), sumWindow(rows, now, time[24]).value);
});

test('a missing timestamp or insufficient models leaves a gap, never shifts later hours', () => {
  const rows = [
    { time: time[1], snow: 0, rain: 0, cloud: 0 },
    { time: time[3], snow: null, rain: null, cloud: 0, n: 0 },
    { time: time[4], snow: 1, rain: 0 },
  ];
  const hours = next24Hours(rows, now);
  assert.equal(hours[0].snow, 0);
  assert.equal(hours[0].icon, 'clear-night');
  for (const i of [1, 2, 23]) {
    assert.equal(hours[i].time, time[i + 1]);
    assert.equal(hours[i].snow, null);
    assert.equal(hours[i].icon, null);
  }
  assert.equal(hours[3].icon, 'snow');
  assert.equal(hours[3].cloud, undefined);
  assert.equal(next24Hours([], now).length, 24);
});

test('night uses the ski-day boundaries and counts only hours in the window', () => {
  const hours = next24Hours(time.map((time) => ({ time, snow: 0, rain: 0, cloud: 10 })), now);
  const iconAt = (h) => hours.find((r) => r.time.endsWith(h)).icon;
  assert.equal(iconAt('06:00'), 'clear-night');
  assert.equal(iconAt('07:00'), 'clear');
  assert.equal(iconAt('18:00'), 'clear');
  assert.equal(iconAt('19:00'), 'clear-night');
  assert.equal(hours.filter((r) => r.night).length, 12);
});

test('hourly forecasts retain elevation-specific blends, rain, snow, wind and clouds', () => {
  const series = (v) => time.map(() => v);
  const air = { time, wind_speed_10m: series(4), cloud_cover: series(70) };
  const forecast = (role, t) => {
    const snow = blend({
      time, temperature_2m_a: series(t), temperature_2m_b: series(t),
      precipitation_a: series(1), precipitation_b: series(3),
      relative_humidity_2m: series(100),
    }, ['a', 'b']);
    const rows = buildRows({ snow, air, role, baseElev: 500, baseTemps: series(6) });
    const hours = next24Hours(rows, now);
    assert.equal(hours.reduce((sum, r) => sum + r.snow, 0), sumWindow(rows, now, time[24]).value);
    assert.equal(hours[0].ws, 4);
    assert.equal(hours[0].cloud, 70);
    assert.equal(hours[0].n, 2);
    assert.equal(hours[0].t, t);
    return hours[0];
  };
  const top = forecast('top', -10);
  const mid = forecast('mid', -2);
  const base = forecast('base', 6);
  assert.ok(top.snow > mid.snow && mid.snow > 0);
  assert.equal(top.rain, 0);
  assert.equal(base.rain, 2);
  assert.equal(base.snow, 0);
  assert.equal(base.icon, 'rain');
});

test('night summary never combines two nights and starts at the current hour after dark', () => {
  for (const [hour, count] of [['00', 6], ['05', 1], ['06', 12], ['17', 12], ['18', 12], ['22', 8]]) {
    const night = nextNight(next24Hours([], `2026-12-31T${hour}:00`));
    assert.equal(night.length, count);
    assert.equal(night.at(-1).time.slice(11), '06:00');
    assert.ok(night.every((r) => r.night));
  }
});
