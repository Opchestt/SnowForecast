import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wetBulb, snowFraction, slr, splitPrecip, freezingLevel, freezingLevelFromSurface, windAt,
  periodOf, addHours, addDays, localNow, blend, buildRows, aggregatePeriods, dailyTotals, sumWindow, modelDaily, stitch,
  sameStory, reliability, snowByDay, scoreDays,
} from '../js/snow.js';
import { norm, search, loadResorts } from '../js/resorts.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} ≉ ${b}`);

test('wet bulb: equals air temp when saturated, lower when dry', () => {
  near(wetBulb(10, 100), 10, 0.3);
  near(wetBulb(20, 50), 13.7, 0.3); // Stull's worked example
  assert.ok(wetBulb(2, 60) < 0.5);
});

test('snow fraction: all snow below freezing, all rain when warm, mixed near 1 °C', () => {
  assert.equal(snowFraction(-5, 90), 1);
  assert.equal(snowFraction(0, 100), 1);
  assert.equal(snowFraction(8, 90), 0);
  const f = snowFraction(1, 95);
  assert.ok(f > 0.2 && f < 0.8, `mixed ${f}`);
  assert.ok(snowFraction(2, 50) > snowFraction(2, 95), 'dry air keeps snow falling at higher temps');
});

test('snow-to-liquid ratio rises as it gets colder, with fixed modes', () => {
  assert.equal(slr(0), 8);
  assert.equal(slr(-12), 18);
  assert.ok(slr(-3) > slr(-1));
  assert.equal(slr(-12, 'r10'), 10);
  assert.equal(slr(-12, 'r7'), 7);
});

test('split precipitation into snow cm and rain mm', () => {
  assert.deepEqual(splitPrecip(0, -5, 90), { snow: 0, rain: 0 });
  assert.deepEqual(splitPrecip(null, -5, 90), { snow: null, rain: null });
  const cold = splitPrecip(10, -12, 90);
  near(cold.snow, 18, 1e-9); // 10 mm × 18 / 10
  assert.equal(cold.rain, 0);
  const warm = splitPrecip(10, 7, 90);
  assert.equal(warm.snow, 0);
  assert.equal(warm.rain, 10);
});

test('summit gets more snow than base from the same precipitation', () => {
  const top = splitPrecip(5, -6, 90).snow;
  const base = splitPrecip(5, 1.5, 90).snow;
  assert.ok(top > base * 2, `${top} vs ${base}`);
});

test('freezing level from a profile', () => {
  const prof = [{ z: 100, t: 6 }, { z: 800, t: 2 }, { z: 1500, t: -2 }, { z: 3000, t: -12 }];
  near(freezingLevel(prof), 1150, 1);
  assert.equal(freezingLevel([{ z: 100, t: -1 }, { z: 800, t: -5 }]), 0);
  assert.equal(freezingLevel([{ z: 100, t: 3 }]), null);
  near(freezingLevelFromSurface(3.25, 500), 1000, 1);
});

test('wind interpolation between levels keeps direction', () => {
  const lv = [{ z: 800, ws: 10, wd: 270 }, { z: 1500, ws: 20, wd: 270 }, { z: 3000, ws: 30, wd: 270 }];
  const w = windAt(1150, lv);
  near(w.ws, 15, 1e-6);
  near(w.wd, 270, 1e-6);
  near(windAt(5000, lv).ws, 30, 1e-6);
  const wrap = windAt(1150, [{ z: 800, ws: 10, wd: 350 }, { z: 1500, ws: 10, wd: 10 }]);
  assert.ok(wrap.wd > 355 || wrap.wd < 5, `wraps through north: ${wrap.wd}`);
});

test('time helpers', () => {
  assert.equal(addHours('2026-12-31T23:00', 2), '2027-01-01T01:00');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(localNow(9 * 3600, Date.UTC(2026, 11, 10, 15, 42)), '2026-12-11T00:00');
});

test('hours go to the right ski-day period', () => {
  assert.deepEqual(periodOf('2026-12-10T07:00'), { date: '2026-12-10', slot: 0 });
  assert.deepEqual(periodOf('2026-12-10T12:00'), { date: '2026-12-10', slot: 0 });
  assert.deepEqual(periodOf('2026-12-10T13:00'), { date: '2026-12-10', slot: 1 });
  assert.deepEqual(periodOf('2026-12-10T19:00'), { date: '2026-12-10', slot: 2 });
  assert.deepEqual(periodOf('2026-12-11T00:00'), { date: '2026-12-10', slot: 2 });
  assert.deepEqual(periodOf('2026-12-11T06:00'), { date: '2026-12-10', slot: 2 });
  assert.deepEqual(periodOf('2026-12-11T07:00'), { date: '2026-12-11', slot: 0 });
});

function fakeHourly(hours, f) {
  const time = [];
  const cols = {};
  for (let i = 0; i < hours; i++) {
    const t = addHours('2026-12-10T00:00', i);
    time.push(t);
    const v = f(i, t);
    for (const [k, x] of Object.entries(v)) (cols[k] ||= []).push(x);
  }
  return { time, ...cols };
}

test('rows, periods, daily totals and windows add up', () => {
  // 1 mm/h for 48 h at -12 °C → 1.8 cm/h, then 24 h beyond the model horizon
  const surf = fakeHourly(72, (i) => ({
    temperature_2m: -12, relative_humidity_2m: 90, precipitation: i < 48 ? 1 : null,
    cloud_cover: 100, wind_speed_10m: 3, wind_direction_10m: 315, wind_gusts_10m: 6,
  }));
  const rows = buildRows({ snow: blend(surf, [null]), air: surf, upper: null, elev: 1200, role: 'top', baseElev: 300, baseTemps: surf.temperature_2m });
  assert.equal(rows.length, 72);
  near(rows[0].snow, 1.8, 1e-9);
  assert.equal(rows[0].fl, 0); // -12 °C at the base: freezing everywhere
  const ps = aggregatePeriods(rows);
  const total = ps.reduce((s, p) => s + p.snow, 0);
  near(total, 48 * 1.8, 1e-6);
  assert.equal(ps[1].icon, 'snow-heavy');
  const days = dailyTotals(ps);
  near(days.reduce((s, d) => s + d.snow, 0), 48 * 1.8, 1e-6);
  const w = sumWindow(rows, '2026-12-10T00:00', '2026-12-11T00:00');
  near(w.value, 24 * 1.8, 1e-6);
  assert.equal(w.complete, true);
  const beyond = sumWindow(rows, '2026-12-11T12:00', '2026-12-12T12:00');
  assert.equal(beyond.complete, false);
  const after = aggregatePeriods(rows, '2026-12-10T12:00');
  assert.equal(after[0].slot, 1);
});

test('freezing level ignores levels extrapolated below the base', () => {
  const surf = fakeHourly(2, () => ({ temperature_2m: 4, relative_humidity_2m: 80, precipitation: 0 }));
  const upper = fakeHourly(2, () => ({
    // 1000 hPa sits under the valley floor and is cold there: must not give a 100 m freezing level
    temperature_1000hPa: -1, geopotential_height_1000hPa: 100,
    temperature_925hPa: 2, geopotential_height_925hPa: 1000,
    temperature_850hPa: -4, geopotential_height_850hPa: 1600,
    temperature_700hPa: -14, geopotential_height_700hPa: 3100,
    temperature_600hPa: -22, geopotential_height_600hPa: 4300,
  }));
  const rows = buildRows({ snow: blend(surf, [null]), air: surf, upper, elev: 750, role: 'base', baseElev: 750, baseTemps: surf.temperature_2m });
  near(rows[0].fl, 1200, 1); // 2 °C at 1000 m, -4 °C at 1600 m → 0 °C at 1200 m
  const cold = buildRows({ snow: blend({ ...surf, temperature_2m: [-1.3, -1.3] }, [null]), air: surf, upper, elev: 750, role: 'base', baseElev: 750, baseTemps: [-1.3, -1.3] });
  near(cold.at(0).fl, 550, 1); // below the base: lapse rate from the base temperature
});

test('stitching uses MSM while it lasts, then ECMWF', () => {
  const h = fakeHourly(6, (i) => ({
    precipitation_jma_msm: i < 3 ? 1 : null, temperature_2m_jma_msm: i < 3 ? -5 : null,
    precipitation_ecmwf_ifs: 2, temperature_2m_ecmwf_ifs: -8,
  }));
  const out = stitch(h, ['jma_msm', 'ecmwf_ifs'], ['precipitation', 'temperature_2m'], 'precipitation');
  assert.deepEqual(out.precipitation, [1, 1, 1, 2, 2, 2]);
  assert.deepEqual(out.temperature_2m, [-5, -5, -5, -8, -8, -8]);
  // one model, unsuffixed keys (what Open-Meteo returns for a single model)
  const single = stitch({ time: ['a'], precipitation: [0.5] }, ['best_match'], ['precipitation'], 'precipitation');
  assert.deepEqual(single, { time: ['a'], precipitation: [0.5] });
});

test('the forecast is the average of the models, each with its own rain or snow', () => {
  const h = fakeHourly(4, (i) => ({
    // cold model: all snow at 10:1 · warm model: all rain · third model ends after 2 h
    temperature_2m_a: -2, relative_humidity_2m_a: 90, precipitation_a: 3,
    temperature_2m_b: 8, relative_humidity_2m_b: 90, precipitation_b: i < 3 ? 1 : null,
    temperature_2m_c: -2, relative_humidity_2m_c: 90, precipitation_c: i < 2 ? 0 : null,
  }));
  const mix = blend(h, ['a', 'b', 'c'], 'r10');
  assert.deepEqual(mix.n, [3, 3, 2, 0]); // a single model left is no average
  near(mix.snow[0], 1, 1e-9); // (3 + 0 + 0) / 3
  near(mix.rain[0], 1 / 3, 1e-9);
  near(mix.t[0], 4 / 3, 1e-9);
  near(mix.snow[2], 1.5, 1e-9); // (3 + 0) / 2
  assert.equal(mix.snow[3], null);
  assert.equal(mix.p[3], null);
  const rows = buildRows({ snow: mix, air: null, upper: null, elev: 1000, role: 'top' });
  assert.equal(rows[0].ws, null); // no wind data: the snow is still there
  near(rows[0].snow, 1, 1e-9);
  const [p] = aggregatePeriods(rows.slice(1));
  assert.equal(p.models, 3); // 3 and 2 models → 2.5, shown rounded
  assert.equal(p.missing, 1);
});

test('model comparison reads suffixed variables', () => {
  const h = fakeHourly(24, () => ({
    temperature_2m_jma_msm: -4, relative_humidity_2m_jma_msm: 90, precipitation_jma_msm: 1,
    temperature_2m_gfs_seamless: 3, relative_humidity_2m_gfs_seamless: 90, precipitation_gfs_seamless: 1,
  }));
  const msm = modelDaily(h, 'jma_msm', 'auto', null);
  const gfs = modelDaily(h, 'gfs_seamless', 'auto', null);
  const sum = (m) => [...m.values()].reduce((s, d) => s + d.snow, 0);
  near(sum(msm), 24 * 1.2, 1e-6);
  assert.ok(sum(gfs) < 1);
});

test('two amounts tell the same story when close, or on the same side of 3 cm and within a factor of two', () => {
  assert.ok(sameStory(0, 0));
  assert.ok(sameStory(0.2, 2.5));
  assert.ok(!sameStory(1, 4)); // no snow day against a snow day
  assert.ok(sameStory(2.4, 3.6)); // straddles 3 cm, but only just
  assert.ok(sameStory(4, 7));
  assert.ok(sameStory(12, 24));
  assert.ok(!sameStory(12, 25));
});

test('reliability follows the share of the models that agree with their average', () => {
  const day = (...v) => v.map((x) => ({ top: x, base: x }));
  const ours = { top: 10, base: 10 };
  assert.deepEqual(reliability(ours, day(8, 9, 12, 15, 0), 1), { level: 'high', agree: 4, n: 5 });
  assert.deepEqual(reliability(ours, day(8, 9, 0, 40), 1), { level: 'mid', agree: 2, n: 4 });
  assert.deepEqual(reliability(ours, day(8, 9, 0, 40, 0), 1), { level: 'low', agree: 2, n: 5 });
  // agreeing at the summit alone is not enough
  assert.equal(reliability(ours, Array(5).fill({ top: 10, base: 0 }), 1).level, 'low');
  // a dry day that every model calls dry
  assert.equal(reliability({ top: 0, base: 0 }, day(0, 0, 1, 0, 0), 2).level, 'high');
  assert.equal(reliability(ours, day(10, 10), 1), null); // too few models to tell
});

test('reliability beyond a week: only agreement on a dry day counts', () => {
  const day = (...v) => v.map((x) => ({ top: x, base: x }));
  const at = (models, lead = 7) => reliability({ top: 1, base: 1 }, models, lead).level;
  assert.equal(at(day(10, 10, 10, 10)), 'low');
  assert.deepEqual(reliability({ top: 1, base: 1 }, day(0, 2.9, 0), 7), { level: 'mid', agree: null, n: 3 });
  assert.equal(at(day(0, 1), 12), 'mid'); // two models are left by then
  assert.equal(at(day(0, 3, 0)), 'low'); // one of them brings snow
  assert.equal(at([{ top: 4, base: 0 }, { top: 0, base: 0 }]), 'low'); // even if only at the summit
  assert.equal(at(day(0), 14), 'low'); // one model is no agreement
  assert.equal(at([], 14), 'low');
  assert.equal(at(day(0, 0, 0), 6), 'high'); // within the week nothing changes
});

test('search understands Chinese, Japanese and English names', async () => {
  const fs = await import('node:fs/promises');
  const rows = JSON.parse(await fs.readFile(new URL('../data/resorts.json', import.meta.url), 'utf8'));
  globalThis.fetch = async () => ({ json: async () => rows });
  await loadResorts();
  const first = (q) => search(q)[0]?.name || '';
  assert.match(first('二世谷'), /Niseko/);
  assert.match(first('野澤溫泉'), /Nozawa/);
  assert.match(first('hakuba happo'), /Happo/);
  assert.match(first('白馬八方'), /Happo/);
  assert.match(first('藏王溫泉'), /Zao Onsen/);
  assert.match(first('留壽都滑雪場'), /Rusutsu/);
  assert.match(first('whistler'), /Whistler/);
  assert.equal(norm('ニセコ・ユナイテッド'), norm('にせこユナイテッド'));
});

test('snowByDay: adds up the 24 hours of each observation day, null when any is missing', () => {
  const t0 = Date.parse('2026-12-09T00:00Z') / 1000;
  const time = Array.from({ length: 72 }, (_, i) => t0 + i * 3600);
  // 1 mm of cold snow in the hour ending 15:00 UTC on the 9th and in each of the next 24
  const p = time.map((t) => (t >= t0 + 15 * 3600 && t <= t0 + 39 * 3600 ? 1 : 0));
  const h = { time, temperature_2m: time.map(() => -5), relative_humidity_2m: time.map(() => 95), precipitation: p };
  // JST days: the 10th runs from 15:00 UTC on the 9th, so the first of those hours is the 9th's
  const s = snowByDay(h, [null], 'r10', ['2026-12-09', '2026-12-10', '2026-12-11'], -9);
  assert.equal(s[0], null); // starts before the data does
  near(s[1], 24, 1e-9);
  near(s[2], 0, 1e-9);
  h.precipitation[30] = null;
  assert.equal(snowByDay(h, [null], 'r10', ['2026-12-10'], -9)[0], null);
});

test('scoreDays: totals and mean error over the days with both numbers', () => {
  const s = scoreDays([10, null, 0, 4], [6, 5, 1, null]);
  assert.deepEqual(s, { n: 2, obs: 10, fc: 7, mae: 2.5, bias: -1.5, errors: [-4, null, 1, null] });
  assert.equal(scoreDays([null], [3]).mae, null);
  assert.equal(scoreDays([1, 2], []).n, 0);
});

test('scoreDays: overestimates are positive, underestimates negative and exact forecasts zero', () => {
  const s = scoreDays([1, 3, 0], [2.5, 1.5, 0]);
  assert.deepEqual(s.errors, [1.5, -1.5, 0]);
  assert.equal(s.bias, 0);
  assert.equal(s.mae, 1);
  assert.equal(scoreDays([0, 4], [1, 8]).bias, 2.5);
});

test('scoreDays: missing values stay separate from zero snowfall', () => {
  const s = scoreDays([null, 0, 5], [3, null]);
  assert.deepEqual(s.errors, [null, null, null]);
  assert.equal(s.bias, null);
  assert.equal(s.mae, null);
});
