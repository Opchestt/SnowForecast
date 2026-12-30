import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRunTimes, modelsFor, runSources } from '../js/api.js';

const globalRun = 'dwd_icon_global_native';
const euRun = 'dwd_icon_eu_native';
const d2Run = 'dwd_icon_d2_native';
const zugspitze = { lat: 47.4449, lon: 11.0205 };
const icon = 'icon_seamless';

test('ICON time sources follow coordinates, including custom resorts without country codes', () => {
  const ids = (lat, lon) => runSources(icon, { lat, lon }).map((s) => s.run);
  assert.deepEqual(ids(42.868, 140.6734), [globalRun]);
  assert.deepEqual(ids(50.0807, -122.9283), [globalRun]);
  assert.deepEqual(ids(42.5485, 1.6609), [globalRun, euRun]);
  assert.deepEqual(ids(zugspitze.lat, zugspitze.lon), [globalRun, euRun, d2Run]);
  assert.deepEqual(runSources(icon), [{ run: globalRun, label: '全球 13 km' }]);
  assert.deepEqual(modelsFor('DE').filter((m) => m.includes('icon')), [icon]);
});

test('ICON metadata is cached per dataset and regional failures stay isolated', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const id = new URL(url).pathname.split('/')[2];
    calls.push(id);
    if (id === euRun) return { ok: false, status: 404, json: async () => ({ error: true }) };
    const init = { [globalRun]: 1000, [d2Run]: 2000, ncep_gfs013: 3000 }[id];
    return { ok: true, json: async () => ({
      last_run_initialisation_time: init,
      last_run_availability_time: id === d2Run ? 'invalid' : init + 100,
    }) };
  });
  const japan = await fetchRunTimes([icon], { lat: 42.868, lon: 140.6734 });
  assert.deepEqual(japan, { [globalRun]: { init: 1000, ready: 1100 } });
  const europe = await fetchRunTimes([icon, 'gfs_seamless'], zugspitze);
  assert.deepEqual(europe, {
    [globalRun]: { init: 1000, ready: 1100 },
    [d2Run]: { init: 2000, ready: null },
    ncep_gfs013: { init: 3000, ready: 3100 },
  });
  assert.deepEqual(calls, [globalRun, euRun, d2Run, 'ncep_gfs013']);
});

test('retry fetches incomplete or failed timestamps without reloading valid metadata', async (t) => {
  // Isolate the module's 20-minute cache from the other tests.
  const { fetchRunTimes } = await import('../js/api.js?retry-test');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const id = new URL(url).pathname.split('/')[2];
    calls.push(id);
    assert.equal(options.cache, 'no-cache');
    const first = calls.indexOf(id) === calls.length - 1;
    if (first && id === euRun) throw new Error('offline');
    return { ok: true, json: async () => ({
      last_run_initialisation_time: 4000,
      last_run_availability_time: first && id === d2Run ? null : 4100,
    }) };
  });
  const first = await fetchRunTimes([icon], zugspitze);
  assert.equal(first[euRun], undefined);
  assert.equal(first[d2Run].ready, null);
  const retry = await fetchRunTimes([icon], zugspitze);
  assert.equal(retry[euRun].ready, 4100);
  assert.equal(retry[d2Run].ready, 4100);
  assert.deepEqual(retry[globalRun], first[globalRun]);
  assert.deepEqual(calls, [globalRun, euRun, d2Run, euRun, d2Run]);
});
