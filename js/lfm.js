// JMA LFM valid times are hours after the UTC run, not hours after opening the site.
const JST = 9 * 3600;
const HOUR = 3600;
export const LFM = 'jma_lfm';

export async function fetchLfm(resort) {
  if (resort.cc !== 'JP') return null;
  try {
    const res = await fetch('data/lfm.json', { cache: 'no-cache', signal: AbortSignal.timeout?.(4000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export function lfmBand(lead) {
  if (!Number.isInteger(lead) || lead < 1 || lead > 18) return null;
  return lead <= 6 ? '0–6' : lead <= 10 ? '6–10' : '10–18';
}

function validPoint(v) {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(Number.isFinite)) return false;
  const [t, rh, p, z] = v;
  return t >= -90 && t <= 62 && rh >= 0 && rh <= 100 && p >= 0 && p <= 500 && z >= -500 && z <= 5000;
}

// Keep the base forecast immutable so changing the snow ratio, elevation or file is reversible.
export function addLfm(fc, resort, models, elevations, now, feed) {
  const base = { snow: fc.snow, models, used: new Set(), init: null };
  if (resort.cc !== 'JP' || fc.offset !== JST || feed?.version !== 1) return base;
  const { init } = feed;
  const point = feed.points?.[resort.id];
  const current = Date.parse(now + ':00+09:00') / 1000;
  if (!point || !Number.isSafeInteger(init) || init % HOUR !== 0
      || init > current || current - init >= 4 * HOUR) return base;
  const last = init % (3 * HOUR) === 0 ? 18 : 10;
  const used = new Set();
  const snow = fc.snow.map(({ hourly }, i) => {
    const temp = [], humidity = [], precip = [];
    for (const time of hourly.time) {
      const valid = Date.parse(time + ':00+09:00') / 1000;
      const hour = (valid - init) / HOUR;
      const lead = (valid - current) / HOUR;
      const v = lfmBand(lead) && hour <= last ? point[hour] : null;
      if (validPoint(v)) {
        const [t, rh, p, gridHeight] = v;
        temp.push(t - 0.0065 * (elevations[i] - gridHeight));
        humidity.push(rh);
        precip.push(p);
        used.add(time);
      } else {
        temp.push(null);
        humidity.push(null);
        precip.push(null);
      }
    }
    return { hourly: { ...hourly, temperature_2m_jma_lfm: temp,
      relative_humidity_2m_jma_lfm: humidity, precipitation_jma_lfm: precip } };
  });
  return used.size ? { snow, models: [...models, LFM], init, used } : base;
}
