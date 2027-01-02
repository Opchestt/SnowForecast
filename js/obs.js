// Observed snow from public station networks, all CORS-enabled:
//   Japan  – JMA AMeDAS snow-depth stations (hourly; JSON keeps ~10 days)
//   USA    – USDA NRCS SNOTEL (hourly snow depth, mostly mid-mountain in the West)
//   Canada – Environment and Climate Change Canada climate stations (daily, 1–2 days late)
// Every provider returns the same shape for the page to draw:
//   { st: {name, en, alt, km}, metrics: [{value, label, signed?}], barLabel,
//     days: [{date, v, depth}], dayStart, time, link }
// dayStart: when an observation day begins, in hours after 00:00 UTC of its date, so a
// forecast can be added up over the same 24 hours.
import { addDays } from './snow.js?v=18';

const IN_CM = 2.54;
const TTL = 15 * 60 * 1000;
const cache = new Map(); // url → { t, p }

function getJSON(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL) return hit.p;
  const p = fetch(url).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });
  p.catch(() => cache.delete(url));
  cache.set(url, { t: Date.now(), p });
  return p;
}

// ---------------------------------------------------------------- shared helpers

export function distanceKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Stations near a point, best first: distance, with 100 m of height difference counted like 2 km. */
export function nearestStations(list, { lat, lon, target }, n = 2, maxKm = 40) {
  return list
    .map((s) => ({ ...s, km: distanceKm(lat, lon, s.lat, s.lon) }))
    .filter((s) => s.km <= maxKm)
    .sort((a, b) => (a.km + Math.abs(a.alt - target) / 50) - (b.km + Math.abs(b.alt - target) / 50))
    .slice(0, n);
}

/** Median of each value and its neighbours: removes one-off sensor spikes. */
export function median3(xs) {
  return xs.map((x, i) => {
    const a = xs[i - 1];
    const b = xs[i + 1];
    if (x == null || a == null || b == null) return x; // ends and gaps stay as measured
    return [a, x, b].sort((p, q) => p - q)[1];
  });
}

/** Total of the rises in a depth series (cm): new snow, less what settled in between. */
export function sumGains(depths) {
  const s = median3(depths);
  let total = 0;
  let prev = null;
  for (const d of s) {
    if (d == null) continue;
    if (prev != null && d > prev) total += d - prev;
    prev = d;
  }
  return total;
}

/** 1 October that starts the snow season containing `date`. */
export function seasonStart(date) {
  const y = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= 8 ? `${y}-10-01` : `${y - 1}-10-01`;
}

const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
const md = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** Which network covers a resort (custom places are placed by coordinates). */
export function providerFor(r) {
  const inJapan = r.lat > 24 && r.lat < 46 && r.lon > 122 && r.lon < 146;
  if (r.cc === 'JP' || (!r.cc && inJapan)) return 'jma';
  if (r.cc === 'US') return 'snotel';
  if (r.cc === 'CA') return 'eccc';
  if (!r.cc && r.lon < -52 && r.lon > -170 && r.lat > 24) {
    if (r.lon < -141 || r.lat < 49) return 'snotel';
    return 'eccc';
  }
  return null;
}

export const SOURCES = {
  jma: {
    title: '附近的氣象廳 AMeDAS 觀測站',
    note: '觀測站多在山下的城鎮，數字比較接近山腳，山頂的雪通常更多。每日降雪是當天 0–24 時（日本時間）的累計；氣象廳只保留最近約 10 天的資料。',
    credit: '出典：気象庁ホームページ（AMeDAS）',
  },
  snotel: {
    title: '附近的 USDA SNOTEL 自動雪量站',
    note: 'SNOTEL 量的是積雪深度，不直接量降雪，所以「積雪增加」是從深度變化估出來的：下雪後積雪會被壓實，實際降雪通常比這個數字多一些，預報也常會比它高。每天是從太平洋標準時間 0 時算起。站點多在山腰的林間空地，很接近滑雪區的狀況。',
    credit: 'USDA NRCS SNOTEL',
  },
  eccc: {
    title: '附近的加拿大環境部觀測站',
    note: '加拿大環境部的每日資料通常晚 1–2 天才公布。有量降雪的站顯示每日降雪，只量積雪深的站則從深度變化估計。',
    credit: 'Environment and Climate Change Canada',
  },
};

/** Observed snow near a resort: [{ st, ...card }] or [{ st, err }]. */
export async function observe(r, e) {
  const p = providerFor(r);
  if (p === 'jma') return jma(r, e);
  if (p === 'snotel') return snotel(r, e);
  if (p === 'eccc') return eccc(r, e);
  return null;
}

const settle = (st, promise) => promise.then((card) => ({ st, ...card }), (err) => ({ st, err }));

// ---------------------------------------------------------------- Japan: JMA AMeDAS

const JMA = 'https://www.jma.go.jp/bosai/amedas';
const SNOW_DEPTH = 5; // position in `elems` that marks a snow-depth (積雪深) station
let jmaStations = null;

/** Parse JMA's station table into snow-depth stations with decimal coordinates. */
export function parseStations(table) {
  return Object.entries(table)
    .filter(([, s]) => s.elems?.[SNOW_DEPTH] === '1')
    .map(([code, s]) => ({
      code, name: s.kjName, en: s.enName, alt: s.alt,
      lat: s.lat[0] + s.lat[1] / 60, lon: s.lon[0] + s.lon[1] / 60,
    }));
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

const jmaBlock = (code, date, hh) => getJSON(`${JMA}/data/point/${code}/${date.replace(/-/g, '')}_${hh}.json`);

/** Depth and 24 h snowfall now, plus each of the last `days` full days (00–24 JST). */
export async function stationSnow(code, days = 7) {
  const latest = parseLatest(await (await fetch(`${JMA}/data/latest_time.txt`)).text());
  const hh = String(Math.floor(latest.hour / 3) * 3).padStart(2, '0');
  let now = null;
  try {
    now = latestHourly(await jmaBlock(code, latest.date, hh));
  } catch {
    // block not published yet
  }
  if (!now && hh !== '00') {
    const prev = String(Number(hh) - 3).padStart(2, '0');
    now = latestHourly(await jmaBlock(code, latest.date, prev).catch(() => ({})));
  }
  // snow24h at 00:00 of day D is the snowfall of day D-1.
  const list = await Promise.all(Array.from({ length: days }, async (_, i) => {
    const d = addDays(latest.date, -i);
    const day = addDays(d, -1);
    try {
      const rec = (await jmaBlock(code, d, '00'))[`${d.replace(/-/g, '')}000000`];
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

async function jma(r, e) {
  if (!jmaStations) jmaStations = parseStations(await getJSON(`${JMA}/const/amedastable.json`));
  // valley stations: rank them against the base
  const sts = nearestStations(jmaStations, { lat: r.lat, lon: r.lon, target: e.base });
  return Promise.all(sts.map((st) => settle(st, stationSnow(st.code).then((d) => {
    const known = d.days.filter((x) => x.snow != null);
    return {
      metrics: [
        { value: d.depth, label: '目前積雪深' },
        { value: d.s24, label: '過去 24 小時降雪' },
        { value: known.length ? known.reduce((a, x) => a + x.snow, 0) : null, label: '前 7 天降雪合計' },
      ],
      barLabel: '每日降雪',
      days: d.days.map((x) => ({ date: x.date, v: x.snow, depth: x.depth })),
      dayStart: -9, // 00–24 JST
      time: d.time ? `觀測時間 ${d.time}（日本時間）` : '',
      link: `${JMA}/#amdno=${st.code}`,
    };
  }))));
}

// ---------------------------------------------------------------- USA: NRCS SNOTEL

const AWDB = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1';
let snotelStations = null;

async function snotelSeries(triplets, duration, begin, end) {
  const q = new URLSearchParams({
    stationTriplets: triplets.join(','), elements: 'SNWD', duration, beginDate: begin, endDate: end,
  });
  const data = await getJSON(`${AWDB}/data?${q}`);
  const out = {};
  for (const s of data) {
    const vals = s.data?.find((x) => x.stationElement?.elementCode === 'SNWD')?.values || [];
    out[s.stationTriplet] = vals.map((v) => ({
      date: v.date, cm: typeof v.value === 'number' && v.value >= 0 ? v.value * IN_CM : null,
    }));
  }
  return out;
}

/**
 * From hourly depths (Pacific Standard Time, "YYYY-MM-DD HH:MM"): depth now, the
 * change over 24 h, and the snow gained on each of the `days` days before today.
 */
export function snotelSummary(hourly, days = 7) {
  const pts = hourly.filter((p) => p.cm != null);
  if (!pts.length) return null;
  const last = pts[pts.length - 1];
  const today = last.date.slice(0, 10);
  const byTime = new Map(pts.map((p) => [p.date, p.cm]));
  const ago = `${addDays(today, -1)} ${last.date.slice(11)}`;
  const smooth = median3(hourly.map((p) => p.cm));
  const list = [];
  for (let i = days; i >= 1; i--) {
    const d = addDays(today, -i);
    const next = addDays(d, 1);
    const win = hourly.map((p, j) => ({ ...p, s: smooth[j] }))
      .filter((p) => p.s != null && ((p.date >= `${d} 00:00` && p.date.slice(0, 10) === d) || p.date === `${next} 00:00`));
    if (win.length < 12) {
      list.push({ date: d, v: null, depth: null });
      continue;
    }
    const start = win[0].s;
    const peak = Math.max(...win.map((p) => p.s));
    list.push({ date: d, v: Math.max(0, peak - start), depth: win[win.length - 1].s });
  }
  return {
    time: last.date, depth: last.cm,
    change24: byTime.has(ago) ? last.cm - byTime.get(ago) : null,
    days: list,
  };
}

async function snotel(r, e) {
  if (!snotelStations) {
    const rows = await getJSON('data/snotel.json');
    snotelStations = rows.map(([code, name, lat, lon, alt]) => ({ code, name, en: '', lat, lon, alt }));
  }
  // SNOTEL sites sit on the mountain: rank them against the middle of the ski area
  const sts = nearestStations(snotelStations, { lat: r.lat, lon: r.lon, target: e.mid });
  if (!sts.length) return [];
  const today = new Date().toISOString().slice(0, 10);
  const codes = sts.map((s) => s.code);
  const hourlyReq = snotelSeries(codes, 'HOURLY', `${addDays(today, -9)} 00:00`, `${addDays(today, 1)} 00:00`);
  const dailyReq = snotelSeries(codes, 'DAILY', seasonStart(today), addDays(today, 1));
  return Promise.all(sts.map((st) => settle(st, Promise.all([hourlyReq, dailyReq]).then(([hourly, daily]) => {
    const sum = snotelSummary(hourly[st.code] || []);
    if (!sum) throw new Error('最近沒有資料');
    const season = daily[st.code] || [];
    return {
      metrics: [
        { value: sum.depth, label: '目前積雪深' },
        { value: sum.change24, label: '24 小時積雪變化', signed: true },
        { value: season.length ? sumGains(season.map((p) => p.cm)) : null, label: `本季累計積雪增加（${md(seasonStart(today))} 起）` },
      ],
      barLabel: '每日積雪增加（估計）',
      days: sum.days,
      dayStart: 8, // every SNOTEL site reports in PST, whatever its own time zone
      time: `觀測時間 ${md(sum.time)} ${sum.time.slice(11)}（太平洋標準時間）`,
      link: `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${st.code.split(':')[0]}`,
    };
  }))));
}

// ---------------------------------------------------------------- Canada: ECCC

const GEO = 'https://api.weather.gc.ca/collections';

/** Group ECCC daily records by station and turn them into a card. */
export function ecccSummary(records, days = 7) {
  const rows = records
    .map((p) => ({ date: p.LOCAL_DATE.slice(0, 10), sog: p.SNOW_ON_GROUND, snow: p.TOTAL_SNOW }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const has = rows.filter((x) => x.sog != null || x.snow != null);
  if (!has.length) return null;
  const lastDate = has[has.length - 1].date;
  const byDate = new Map(rows.map((x) => [x.date, x]));
  const measuresSnow = rows.some((x) => x.snow != null);
  const list = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(lastDate, -i);
    const x = byDate.get(d);
    const prev = byDate.get(addDays(d, -1));
    let v = null;
    if (x?.snow != null) v = x.snow;
    else if (!measuresSnow && x?.sog != null && prev?.sog != null) v = Math.max(0, x.sog - prev.sog);
    list.push({ date: d, v, depth: x?.sog ?? null });
  }
  const lastSog = [...rows].reverse().find((x) => x.sog != null);
  const season = measuresSnow
    ? rows.reduce((a, x) => a + (x.snow ?? 0), 0)
    : sumGains(rows.map((x) => x.sog));
  return { lastDate, lastSog, list, season, measuresSnow, lastDay: list[list.length - 1] };
}

/**
 * Canadian climate days run from about 8 am local time. Snowfall is what fell from that
 * morning on; a depth is read that morning, so its gain belongs to the 24 hours before.
 */
export function ecccDayStart(lon, measuresSnow) {
  return 8 - Math.round(lon / 15) - (measuresSnow ? 0 : 24);
}

async function eccc(r, e) {
  const today = new Date().toISOString().slice(0, 10);
  const bbox = [r.lon - 0.6, r.lat - 0.4, r.lon + 0.6, r.lat + 0.4].map((x) => x.toFixed(3)).join(',');
  const [stJson, dayJson] = await Promise.all([
    getJSON(`${GEO}/climate-stations/items?f=json&limit=500&bbox=${bbox}`),
    getJSON(`${GEO}/climate-daily/items?f=json&limit=3000&bbox=${bbox}&datetime=${addDays(today, -12)}/${today}`
      + '&properties=CLIMATE_IDENTIFIER,LOCAL_DATE,SNOW_ON_GROUND,TOTAL_SNOW'),
  ]);
  // stations whose last snow report is recent enough to be useful
  const fresh = addDays(today, -5);
  const reporting = new Set(dayJson.features
    .filter((f) => (f.properties.SNOW_ON_GROUND != null || f.properties.TOTAL_SNOW != null)
      && f.properties.LOCAL_DATE.slice(0, 10) >= fresh)
    .map((f) => f.properties.CLIMATE_IDENTIFIER));
  const list = stJson.features
    .filter((f) => reporting.has(f.properties.CLIMATE_IDENTIFIER) && f.geometry)
    .map((f) => ({
      code: f.properties.CLIMATE_IDENTIFIER, stnId: f.properties.STN_ID,
      name: titleCase(f.properties.STATION_NAME), en: '', alt: Math.round(Number(f.properties.ELEVATION) || 0),
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
    }));
  const sts = nearestStations(list, { lat: r.lat, lon: r.lon, target: e.mid });
  const start = seasonStart(today);
  return Promise.all(sts.map((st) => settle(st, getJSON(`${GEO}/climate-daily/items?f=json&limit=400`
    + `&CLIMATE_IDENTIFIER=${encodeURIComponent(st.code)}&datetime=${start}/${today}&sortby=LOCAL_DATE`
    + '&properties=LOCAL_DATE,SNOW_ON_GROUND,TOTAL_SNOW').then((json) => {
    const s = ecccSummary(json.features.map((f) => f.properties));
    if (!s) throw new Error('最近沒有積雪資料');
    return {
      metrics: [
        { value: s.lastSog?.sog ?? null, label: s.lastSog ? `積雪深（${md(s.lastSog.date)}）` : '積雪深' },
        { value: s.lastDay.v, label: `${md(s.lastDay.date)} ${s.measuresSnow ? '降雪' : '積雪增加'}` },
        { value: s.season, label: `本季累計${s.measuresSnow ? '降雪' : '積雪增加'}（${md(start)} 起）` },
      ],
      barLabel: s.measuresSnow ? '每日降雪' : '每日積雪增加（估計）',
      days: s.list,
      dayStart: ecccDayStart(st.lon, s.measuresSnow),
      time: `資料到 ${md(s.lastDate)}`,
      link: `https://climate.weather.gc.ca/climate_data/daily_data_e.html?timeframe=2&StationID=${st.stnId}`,
    };
  }))));
}
