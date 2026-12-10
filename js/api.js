// Open-Meteo client: free, no API key, CORS enabled. https://open-meteo.com
import { LEVELS } from './snow.js';

const BASE = 'https://api.open-meteo.com/v1/forecast';

// id: model sent for surface data; upper: model used for pressure levels
// (freezing level, summit wind) when the surface model has none.
export const MODELS = {
  jma_seamless: { name: 'JMA 無縫 (MSM→GSM)', short: 'JMA', res: '5 km → 20 km', days: 11, region: 'JP',
    note: '前約 3–4 天用 MSM 5 km，之後接 GSM 20 km' },
  jma_msm: { name: 'JMA MSM', short: 'MSM', res: '5 km', days: 4, region: 'JP',
    note: '日本氣象廳區域模式，只涵蓋日本附近，約 78 小時' },
  jma_gsm: { name: 'JMA GSM', short: 'GSM', res: '20 km', days: 11, region: 'JP', note: '日本氣象廳全球模式' },
  ecmwf_ifs: { name: 'ECMWF IFS', short: 'ECMWF', res: '9 km', days: 15, upper: 'ecmwf_ifs025',
    note: '歐洲中期天氣預報中心，公認最準的全球模式' },
  gfs_seamless: { name: 'NOAA GFS', short: 'GFS', res: '13 km', days: 16, note: '美國全球模式' },
  icon_seamless: { name: 'DWD ICON', short: 'ICON', res: '13 km', days: 7.5, note: '德國氣象局全球模式' },
  ukmo_seamless: { name: 'UK Met Office', short: 'UKMO', res: '10 km', days: 7, note: '英國氣象局全球模式' },
  gem_seamless: { name: 'Canada GEM', short: 'GEM', res: '15 km', days: 10, note: '加拿大全球模式' },
  meteofrance_seamless: { name: 'Météo-France', short: 'MF', res: '1.3–25 km', days: 4, note: '法國 AROME / ARPEGE' },
  best_match: { name: 'Open-Meteo 自動', short: '自動', res: '依地區', days: 16, note: '由 Open-Meteo 依地區挑選模式' },
};

export function defaultModel(cc) {
  return cc === 'JP' ? 'jma_seamless' : 'best_match';
}

export function mainModelChoices(cc) {
  const all = Object.keys(MODELS);
  return cc === 'JP' ? all : all.filter((m) => MODELS[m].region !== 'JP');
}

export function comparisonModels(cc) {
  const global = ['ecmwf_ifs', 'gfs_seamless', 'icon_seamless', 'ukmo_seamless'];
  if (cc === 'JP') return ['jma_msm', 'jma_gsm', ...global];
  if (cc === 'CA' || cc === 'US') return [...global, 'gem_seamless'];
  return [...global, 'meteofrance_seamless'];
}

const SURFACE = ['temperature_2m', 'relative_humidity_2m', 'precipitation', 'cloud_cover',
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'];
const UPPER = LEVELS.flatMap((l) => [`temperature_${l}hPa`, `geopotential_height_${l}hPa`])
  .concat([925, 850, 700].flatMap((l) => [`wind_speed_${l}hPa`, `wind_direction_${l}hPa`]));

const cache = new Map();
const TTL = 20 * 60 * 1000;

async function getJSON(params) {
  const url = `${BASE}?${new URLSearchParams(params)}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL) return hit.data;
  const res = await fetch(url);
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

/**
 * Main forecast: surface data at each elevation (one location per elevation),
 * plus pressure-level data once for the place.
 */
export async function fetchForecast({ lat, lon }, elevs, modelId) {
  const m = MODELS[modelId] || MODELS.best_match;
  const surfReq = getJSON({
    latitude: elevs.map(() => lat).join(','),
    longitude: elevs.map(() => lon).join(','),
    elevation: elevs.join(','),
    hourly: SURFACE.join(','),
    models: modelId,
    past_days: 2,
    ...common(10),
  });
  const upperModel = m.upper || modelId;
  const upperReq = getJSON({
    latitude: lat, longitude: lon, hourly: UPPER.join(','), models: upperModel, past_days: 2, ...common(10),
  }).catch(() => null); // freezing level and summit wind fall back to surface values
  const [surf, upper] = await Promise.all([surfReq, upperReq]);
  return { surf: Array.isArray(surf) ? surf : [surf], upper, model: modelId, upperModel };
}

/** Several models at the summit and base, for the comparison table. */
export async function fetchComparison({ lat, lon }, elevs, models) {
  const data = await getJSON({
    latitude: elevs.map(() => lat).join(','),
    longitude: elevs.map(() => lon).join(','),
    elevation: elevs.join(','),
    hourly: 'temperature_2m,relative_humidity_2m,precipitation',
    models: models.join(','),
    ...common(7),
  });
  return Array.isArray(data) ? data : [data];
}
