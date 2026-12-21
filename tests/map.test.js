import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SNOW_SCALE, snowBand, snowColor, snowField } from '../js/map.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} ≉ ${b}`);

test('colour bands: nothing under 1 cm, then by lower bound', () => {
  assert.equal(snowBand(null), -1);
  assert.equal(snowBand(0.9), -1);
  assert.equal(snowBand(1), 0);
  assert.equal(snowBand(9.9), 1);
  assert.equal(snowBand(10), 2);
  assert.equal(snowBand(500), SNOW_SCALE.length - 1);
  assert.equal(snowColor(0), null);
  assert.equal(snowColor(25), SNOW_SCALE[3][1]);
});

// a 1-row strip of pixels going east from a point at 45°N
const strip = (lonFrom, lonTo, n) => Array.from({ length: n }, (_, i) => lonFrom + (lonTo - lonFrom) * i / (n - 1));

test('snow field: full weight at a lone resort, fading with distance', () => {
  const kmPerDeg = 111.32 * Math.cos(Math.PI / 4);
  const cols = [0, 20 / kmPerDeg, 40 / kmPerDeg, 100 / kmPerDeg];
  const { v, w } = snowField([{ lat: 45, lon: 0, v: 30 }], [45], cols, 20);
  near(w[0], 1, 1e-6);
  near(v[0], 30, 1e-4);
  near(w[1], Math.exp(-0.5), 0.01, '1 sigma');
  near(w[2], Math.exp(-2), 0.01, '2 sigma');
  assert.equal(w[3], 0, 'beyond 3 sigma: no colour');
  near(v[1], 30, 1e-4, 'a lone resort colours its surroundings with its own value');
});

test('snow field: weighted mean between resorts, missing values ignored', () => {
  const kmPerDeg = 111.32 * Math.cos(Math.PI / 4);
  const pts = [{ lat: 45, lon: 0, v: 40 }, { lat: 45, lon: 30 / kmPerDeg, v: 0 }, { lat: 45, lon: 15 / kmPerDeg, v: null }];
  const cols = strip(0, 30 / kmPerDeg, 3);
  const { v } = snowField(pts, [45], cols, 15);
  near(v[1], 20, 0.01, 'halfway');
  assert.ok(v[0] > 30 && v[2] < 10);
});

test('snow field: no points, nothing drawn', () => {
  const { v, w } = snowField([], [45, 46], [0, 1, 2], 20);
  assert.equal(v.length, 6);
  assert.ok(w.every((x) => x === 0));
});
