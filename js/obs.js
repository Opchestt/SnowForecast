// Observed snow from JMA AMeDAS stations (Japan only). The JSON behind
// https://www.jma.go.jp/bosai/amedas/ is CORS-enabled and keeps about 10 days.
// Source: 気象庁 (Japan Meteorological Agency).
import { addDays } from './snow.js';

const BASE = 'https://www.jma.go.jp/bosai/amedas';
const SNOW_DEPTH = 5; // position in `elems` that marks a snow-depth (積雪深) station

let stations = null;
const blocks = new Map(); // url key → { t, p }; the newest blocks change, so entries expire
const TTL = 15 * 60 * 1000;

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function distanceKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Parse JMA's station table into snow-depth stations with decimal coordinates. */
export function parseStations(table) {
  return Object.entries(table)
    .filter(([, s]) => s.elems?.[SNOW_DEPTH] === '1')
    .map(([code, s]) => ({
      code, name: s.kjName, en: s.enName, alt: s.alt,
      lat: s.lat[0] + s.lat[1] / 60, lon: s.lon[0] + s.lon[1] / 60,
    }));
}

/**
 * Snow stations near a point, best first: distance, with 100 m of height
 * difference from the base counted like 2 km.
 */
export function nearestStations(list, { lat, lon, base }, n = 2, maxKm = 40) {
  return list
    .map((s) => ({ ...s, km: distanceKm(lat, lon, s.lat, s.lon) }))
    .filter((s) => s.km <= maxKm)
    .sort((a, b) => (a.km + Math.abs(a.alt - base) / 50) - (b.km + Math.abs(b.alt - base) / 50))
    .slice(0, n);
}

export async function stationsNear(resort, base, n = 2) {
  if (!stations) stations = parseStations(await getJSON(`${BASE}/const/amedastable.json`));
  return nearestStations(stations, { lat: resort.lat, lon: resort.lon, base }, n);
}

async function block(code, date, hh) {
  const key = `${code}/${date.replace(/-/g, '')}_${hh}`;
  const hit = blocks.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.p;
  const p = getJSON(`${BASE}/data/point/${key}.json`).catch((e) => {
    blocks.delete(key);
    throw e;
  });
  blocks.set(key, { t: Date.now(), p });
  return p;
}

const val = (rec, k) => (rec && Array.isArray(rec[k]) && typeof rec[k][0] === 'number' ? rec[k][0] : null);

/** "2026-12-10T20:50:00+09:00" → { date: '2026-12-10', hour: 20 } in JST. */
export function parseLatest(text) {
  const m = text.trim().match(/^(\d{4}-\d{2}-\d{2})T(\d{2})/);
  if (!m) throw new Error('unexpected latest_time');
  return { date: m[1], hour: Number(m[2]) };
}

/** Latest hourly record that carries snow data, from a 3-hour block. */
export function latestHourly(data) {
  const keys = Object.keys(data).filter((k) => k.endsWith('0000') && 'snow24h' in data[k]).sort();
  const k = keys[keys.length - 1];
  return k ? { key: k, rec: data[k] } : null;
}

/**
 * Observed snow at one station: depth and 24 h snowfall now, plus each of the
 * last `days` full days (snowfall 00–24 JST, depth at the end of the day).
 */
export async function stationSnow(code, days = 7) {
  const latest = parseLatest(await (await fetch(`${BASE}/data/latest_time.txt`)).text());
  const hh = String(Math.floor(latest.hour / 3) * 3).padStart(2, '0');
  let now = null;
  try {
    now = latestHourly(await block(code, latest.date, hh));
  } catch {
    // block not published yet
  }
  if (!now && hh !== '00') {
    const prev = String(Number(hh) - 3).padStart(2, '0');
    now = latestHourly(await block(code, latest.date, prev).catch(() => ({})));
  }

  // snow24h at 00:00 of day D is the snowfall of day D-1.
  const list = await Promise.all(Array.from({ length: days }, async (_, i) => {
    const d = addDays(latest.date, -i);
    const day = addDays(d, -1);
    try {
      const rec = (await block(code, d, '00'))[`${d.replace(/-/g, '')}000000`];
      return { date: day, snow: val(rec, 'snow24h'), depth: val(rec, 'snow') };
    } catch {
      return { date: day, snow: null, depth: null };
    }
  }));

  const k = now?.key;
  return {
    time: k ? `${k.slice(4, 6)}/${k.slice(6, 8)} ${k.slice(8, 10)}:00` : null,
    depth: val(now?.rec, 'snow'),
    s24: val(now?.rec, 'snow24h'),
    days: list.reverse(),
  };
}

export const stationLink = (code) => `https://www.jma.go.jp/bosai/amedas/#amdno=${code}`;
