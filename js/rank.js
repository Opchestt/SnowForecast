// "Where has it snowed the most?" — model snowfall at the summits of many
// resorts, fetched from Open-Meteo per region; drives the snow map and the ranking.
import { getJSON } from './api.js';
import { splitPrecip, SLR_MODES } from './snow.js';

const EUROPE = ['AT', 'CH', 'FR', 'IT', 'DE', 'LI', 'AD', 'ES', 'NO', 'SE', 'FI', 'IS', 'SI', 'HR', 'SK', 'CZ', 'PL',
  'HU', 'RO', 'BG', 'RS', 'BA', 'ME', 'MK', 'AL', 'GR', 'GB', 'BE', 'NL', 'LU', 'PT', 'UA', 'EE', 'LV', 'LT'];

// model: Japan uses JMA's own models (MSM 5 km, then GSM) for the past week and
// next days; elsewhere Open-Meteo's best_match picks the regional model.
// view: the map's starting view, [[south, west], [north, east]].
const AUTO = 'Open-Meteo 自動選擇的模型';
export const REGIONS = {
  jp: { name: '日本', ccs: ['JP'], n: 250, model: 'jma_seamless', modelName: 'JMA MSM／GSM', view: [[33, 130.5], [45.5, 145.5]] },
  na: { name: '北美', ccs: ['US', 'CA'], n: 250, model: 'best_match', modelName: AUTO, view: [[34, -125], [53, -67]] },
  eu: { name: '歐洲', ccs: EUROPE, n: 250, model: 'best_match', modelName: AUTO, view: [[42, -2], [48.8, 16.5]] },
  ea: { name: '韓國・中國', ccs: ['KR', 'CN'], n: 100, model: 'best_match', modelName: AUTO, view: [[36, 114], [42.5, 129.5]] },
};

// Hours relative to now; each hourly value covers the hour ending at its time.
export const WINDOWS = {
  p168: { label: '過去 7 天', short: '7 天', from: -168, to: 0 },
  p72: { label: '過去 3 天', short: '3 天', from: -72, to: 0 },
  p24: { label: '過去 24 小時', short: '24 小時', from: -24, to: 0 },
  f24: { label: '未來 24 小時', short: '24 小時', from: 0, to: 24 },
  f72: { label: '未來 3 天', short: '3 天', from: 0, to: 72 },
  f168: { label: '未來 7 天', short: '7 天', from: 0, to: 168 },
};

export function regionOf(cc) {
  return Object.keys(REGIONS).find((k) => REGIONS[k].ccs.includes(cc)) || null;
}

/** The resorts ranked in a region: the biggest by lift count, then by vertical drop. */
export function candidates(list, key) {
  const reg = REGIONS[key];
  return list
    .filter((r) => reg.ccs.includes(r.cc) && r.top > r.base)
    .sort((a, b) => b.lifts - a.lifts || (b.top - b.base) - (a.top - a.base))
    .slice(0, reg.n);
}

/**
 * Snow (cm) in each window for every snow-to-liquid mode, from one location's
 * hourly data (time in Unix seconds). A window missing more than 3 hours is null.
 */
export function snowSums(hourly, now) {
  const wins = Object.entries(WINDOWS);
  const modes = Object.keys(SLR_MODES);
  const sum = Object.fromEntries(modes.map((m) => [m, Object.fromEntries(wins.map(([k]) => [k, 0]))]));
  const n = Object.fromEntries(wins.map(([k]) => [k, 0]));
  const P = hourly.precipitation;
  const T = hourly.temperature_2m;
  const RH = hourly.relative_humidity_2m;
  hourly.time.forEach((t, i) => {
    const h = (t - now) / 3600;
    const inside = wins.filter(([, w]) => h > w.from && h <= w.to).map(([k]) => k);
    if (!inside.length || typeof P[i] !== 'number') return;
    for (const k of inside) n[k]++;
    for (const m of modes) {
      const { snow } = splitPrecip(P[i], T[i], RH[i], m);
      for (const k of inside) sum[m][k] += snow;
    }
  });
  for (const m of modes) {
    for (const [k, w] of wins) {
      sum[m][k] = n[k] >= w.to - w.from - 3 ? Math.round(sum[m][k] * 10) / 10 : null;
    }
  }
  return sum;
}

/** Highest first; resorts without a value for this window are left out. */
export function ranked(items, win, mode, limit = 15) {
  return items
    .map((it) => ({ id: it.id, v: it.sums[mode]?.[win] ?? null }))
    .filter((x) => x.v != null)
    .sort((a, b) => b.v - a.v)
    .slice(0, limit);
}

const TTL = 60 * 60 * 1000;
const VERSION = 2; // bump when the cached shape changes
const CHUNK = 100; // locations per request, to keep URLs short
const memo = new Map();

function readCache(key) {
  const hit = memo.get(key);
  if (hit) return hit;
  try {
    const v = JSON.parse(localStorage.getItem(`pc.rank.${key}`));
    if (v?.v !== VERSION || !v.items) return null;
    memo.set(key, v);
    return v;
  } catch {
    return null;
  }
}

function writeCache(key, v) {
  memo.set(key, v);
  try {
    localStorage.setItem(`pc.rank.${key}`, JSON.stringify(v));
  } catch {
    // storage full or unavailable: the in-memory copy still works this visit
  }
}

/** Age of the cached ranking for a region in ms, or Infinity. */
export function rankingAge(key) {
  const c = readCache(key);
  return c ? Date.now() - c.t : Infinity;
}

/**
 * Snow totals for the region's resorts: { v, t, items: [{ id, sums }] }.
 * Served from a cache for an hour, since each resort costs one Open-Meteo call.
 * The 336 hours asked for (7 days back, 7 days ahead) stay within one call's two weeks.
 */
export async function fetchRanking(key, list, { nowMs = Date.now() } = {}) {
  const cached = readCache(key);
  if (cached && nowMs - cached.t < TTL) return cached;
  const reg = REGIONS[key];
  const rs = candidates(list, key);
  const chunks = [];
  for (let i = 0; i < rs.length; i += CHUNK) chunks.push(rs.slice(i, i + CHUNK));
  const parts = await Promise.all(chunks.map(async (c) => {
    const data = await getJSON({
      latitude: c.map((r) => r.lat).join(','),
      longitude: c.map((r) => r.lon).join(','),
      elevation: c.map((r) => r.top).join(','),
      hourly: 'temperature_2m,relative_humidity_2m,precipitation',
      models: reg.model,
      past_hours: 167, // with the current hour: now-167 h … now+168 h
      forecast_hours: 169,
      timeformat: 'unixtime',
    });
    return Array.isArray(data) ? data : [data];
  }));
  const locs = parts.flat();
  const now = Math.floor(nowMs / 3600000) * 3600;
  const out = { v: VERSION, t: nowMs, items: rs.map((r, i) => ({ id: r.id, sums: snowSums(locs[i].hourly, now) })) };
  writeCache(key, out);
  return out;
}
