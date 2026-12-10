// "Where has it snowed the most?" — model snowfall at the summits of many
// resorts, fetched in one Open-Meteo request per region and ranked here.
import { getJSON } from './api.js';
import { splitPrecip, SLR_MODES } from './snow.js';

const EUROPE = ['AT', 'CH', 'FR', 'IT', 'DE', 'LI', 'AD', 'ES', 'NO', 'SE', 'FI', 'IS', 'SI', 'HR', 'SK', 'CZ', 'PL',
  'HU', 'RO', 'BG', 'RS', 'BA', 'ME', 'MK', 'AL', 'GR', 'GB', 'BE', 'NL', 'LU', 'PT', 'UA', 'EE', 'LV', 'LT'];

// model: Japan uses JMA's own models (MSM 5 km, then GSM) for the past week and
// next days; elsewhere Open-Meteo's best_match picks the regional model.
export const REGIONS = {
  jp: { name: '日本', ccs: ['JP'], n: 100, model: 'jma_seamless', modelName: 'JMA MSM／GSM' },
  na: { name: '北美', ccs: ['US', 'CA'], n: 100, model: 'best_match', modelName: 'Open-Meteo 自動選擇的模型' },
  eu: { name: '歐洲', ccs: EUROPE, n: 100, model: 'best_match', modelName: 'Open-Meteo 自動選擇的模型' },
  ea: { name: '韓國・中國', ccs: ['KR', 'CN'], n: 60, model: 'best_match', modelName: 'Open-Meteo 自動選擇的模型' },
};

// Hours relative to now; each hourly value covers the hour ending at its time.
export const WINDOWS = {
  p24: { label: '過去 24 小時', from: -24, to: 0 },
  p72: { label: '過去 3 天', from: -72, to: 0 },
  p168: { label: '過去 7 天', from: -168, to: 0 },
  f72: { label: '未來 3 天', from: 0, to: 72 },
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
const memo = new Map();

function readCache(key) {
  const hit = memo.get(key);
  if (hit) return hit;
  try {
    const v = JSON.parse(localStorage.getItem(`pc.rank.${key}`));
    if (v?.items) memo.set(key, v);
    return v?.items ? v : null;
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
 * Snow totals for the region's resorts: { t, items: [{ id, sums }] }.
 * Served from a cache for an hour, since each call costs one Open-Meteo call per resort.
 */
export async function fetchRanking(key, list, { nowMs = Date.now() } = {}) {
  const cached = readCache(key);
  if (cached && nowMs - cached.t < TTL) return cached;
  const reg = REGIONS[key];
  const rs = candidates(list, key);
  const data = await getJSON({
    latitude: rs.map((r) => r.lat).join(','),
    longitude: rs.map((r) => r.lon).join(','),
    elevation: rs.map((r) => r.top).join(','),
    hourly: 'temperature_2m,relative_humidity_2m,precipitation',
    models: reg.model,
    past_hours: 168,
    forecast_hours: 73,
    timeformat: 'unixtime',
  });
  const locs = Array.isArray(data) ? data : [data];
  const now = Math.floor(nowMs / 3600000) * 3600;
  const out = { t: nowMs, items: rs.map((r, i) => ({ id: r.id, sums: snowSums(locs[i].hourly, now) })) };
  writeCache(key, out);
  return out;
}
