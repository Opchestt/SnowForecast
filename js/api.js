// Open-Meteo client: free, no API key, CORS enabled. https://open-meteo.com
import { LEVELS, stitch } from './snow.js';

const BASE = 'https://api.open-meteo.com/v1/forecast';
const PAST = 'https://previous-runs-api.open-meteo.com/v1/forecast'; // what earlier runs said

// run: the name under which Open-Meteo publishes the model's latest run time, if it does.
export const MODELS = {
  jma_msm: { name: 'JMA MSM', short: 'MSM', res: '5 km', run: 'jma_msm' },
  jma_gsm: { name: 'JMA GSM', short: 'GSM', res: '20 km', run: 'jma_gsm' },
  ecmwf_ifs: { name: 'ECMWF IFS', short: 'ECMWF', res: '9 km', run: 'ecmwf_ifs' },
  gfs_seamless: { name: 'NOAA GFS', short: 'GFS', res: '13 km', run: 'ncep_gfs013' },
  icon_seamless: { name: 'DWD ICON', short: 'ICON', res: '13 km', run: 'dwd_icon_global_native' },
  ukmo_seamless: { name: 'UK Met Office', short: 'UKMO', res: '10 km', run: 'ukmo_global_deterministic_10km' },
  gem_seamless: { name: 'Canada GEM', short: 'GEM', res: '15 km' },
  meteofrance_seamless: { name: 'Météo-France', short: 'Météo-France', res: '1.3–25 km', run: 'meteofrance_arpege_europe' },
};

/**
 * The models for a place: the forecast is their average, and the comparison table
 * lists them one by one. Against a winter of station snowfall in Japan, the US, Canada
 * and Austria the average did better overall than one model at a time (see README).
 */
export function modelsFor(cc) {
  const global = ['ecmwf_ifs', 'gfs_seamless', 'icon_seamless', 'ukmo_seamless'];
  if (cc === 'JP') return ['jma_msm', 'jma_gsm', ...global];
  if (cc === 'CA' || cc === 'US') return [...global, 'gem_seamless'];
  return [...global, 'meteofrance_seamless'];
}

/** Wind, cloud and the freezing level come from one model at a time, best first. */
const airPlan = (cc) => (cc === 'JP'
  ? [{ id: 'jma_msm', upper: 'jma_msm' }, { id: 'ecmwf_ifs', upper: 'ecmwf_ifs025' }]
  : [{ id: 'best_match', upper: 'best_match' }]);

const SNOW = ['temperature_2m', 'relative_humidity_2m', 'precipitation'];
const AIR = ['cloud_cover', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'];
const UPPER = LEVELS.flatMap((l) => [`temperature_${l}hPa`, `geopotential_height_${l}hPa`])
  .concat([925, 850, 700].flatMap((l) => [`wind_speed_${l}hPa`, `wind_direction_${l}hPa`]));

const cache = new Map();
const TTL = 20 * 60 * 1000;

export async function getJSON(params, base = BASE, options) {
  const url = params ? `${base}?${new URLSearchParams(params)}` : base;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL) return hit.data;
  const res = await fetch(url, options);
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  if (!res.ok || !data || data.error) {
    const reason = data?.reason || `HTTP ${res.status}`;
    const err = new Error(res.status === 429 ? `Open-Meteo 免費額度已達上限（${reason}）` : reason);
    err.status = res.status;
    throw err;
  }
  cache.set(url, { t: Date.now(), data });
  return data;
}

const common = (days) => ({ timezone: 'auto', forecast_days: days, wind_speed_unit: 'ms' });

export const FORECAST_DAYS = 16; // ECMWF IFS runs to 15 days, GFS to 16
export const COMPARE_DAYS = 10;

/**
 * Everything the forecast needs, in three requests: each model's temperature, humidity
 * and precipitation at every elevation; wind and cloud once for the place; and upper-air
 * data once. The last two are extras: the forecast works without them.
 */
export async function fetchForecast({ lat, lon, cc }, elevs) {
  const air = airPlan(cc);
  const once = { latitude: lat, longitude: lon, past_days: 2, ...common(FORECAST_DAYS) };
  const chain = (ids, vars, keyVar) => getJSON({ ...once, hourly: vars.join(','), models: ids.join(',') })
    .then((d) => stitch(d.hourly, ids, vars, keyVar))
    .catch(() => null);
  const [snow, wind, upper] = await Promise.all([
    getJSON({
      ...once,
      latitude: elevs.map(() => lat).join(','),
      longitude: elevs.map(() => lon).join(','),
      elevation: elevs.join(','),
      hourly: SNOW.join(','),
      models: modelsFor(cc).join(','),
    }),
    chain(air.map((p) => p.id), AIR, 'wind_speed_10m'),
    chain([...new Set(air.map((p) => p.upper))], UPPER, 'temperature_850hPa'),
  ]);
  return { snow, air: wind, upper, offset: snow[0].utc_offset_seconds };
}

/**
 * What the models forecast about a day ahead, at each of `points` ({ lat, lon, alt }), for
 * the UTC dates from..to: one hourly block per point, times in Unix seconds.
 */
export async function fetchPastForecast(points, models, from, to) {
  const data = await getJSON({
    latitude: points.map((p) => p.lat.toFixed(4)).join(','),
    longitude: points.map((p) => p.lon.toFixed(4)).join(','),
    elevation: points.map((p) => p.alt).join(','),
    hourly: SNOW.map((v) => `${v}_previous_day1`).join(','),
    models: models.join(','),
    start_date: from,
    end_date: to,
    timeformat: 'unixtime',
  }, PAST);
  return [data].flat().map((loc) => Object.fromEntries(
    Object.entries(loc.hourly).map(([k, v]) => [k.replace('_previous_day1', ''), v]),
  ));
}

// Reference areas from Open-Meteo Sources/App/Icon/Icon.swift (regular grids).
// The seamless forecast does not expose which grid supplied each hour.
export function runSources(model, { lat, lon } = {}) {
  const { run, res } = MODELS[model];
  if (!run) return [];
  if (model !== 'icon_seamless') return [{ run, label: res }];
  const sources = [{ run, label: `全球 ${res}` }];
  if (lat >= 29.5 && lat <= 70.5 && lon >= -23.5 && lon <= 62.5) {
    sources.push({ run: 'dwd_icon_eu_native', label: '歐洲 EU 7 km' });
  }
  if (lat >= 43.18 && lat <= 58.08 && lon >= -3.94 && lon <= 20.34) {
    sources.push({ run: 'dwd_icon_d2_native', label: '中歐 D2 2 km' });
  }
  return sources;
}

function unixTime(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8640000000000 ? value : null;
}

/** Latest initialisation and availability in Unix seconds, keyed by dataset. */
export async function fetchRunTimes(models, resort) {
  const out = {};
  const sources = models.flatMap((m) => runSources(m, resort));
  await Promise.all(sources.map(async ({ run }) => {
    const url = `https://api.open-meteo.com/data/${run}/static/meta.json`;
    try {
      const meta = await getJSON(null, url, {
        cache: 'no-cache', signal: AbortSignal.timeout?.(8000),
      });
      out[run] = {
        init: unixTime(meta.last_run_initialisation_time),
        ready: unixTime(meta.last_run_availability_time),
      };
      // Let a manual retry bypass incomplete metadata even within the cache TTL.
      if (!out[run].init || !out[run].ready) cache.delete(url);
    } catch {
      // A missing timestamp must not hide other datasets or affect forecasts.
    }
  }));
  return out;
}
