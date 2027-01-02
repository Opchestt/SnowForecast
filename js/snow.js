// Pure forecast maths: no DOM, no network. Shared by the app and the tests.
//
// Why compute snow ourselves? Open-Meteo's `snowfall` is the same at every
// elevation (it is not re-computed after the temperature is downscaled), so a
// summit and a base would always show identical snow. Here each elevation gets
// its own rain/snow split from its own temperature and humidity, and its own
// snow-to-liquid ratio.

export const LEVELS = [1000, 925, 850, 700, 600]; // hPa, available for most models

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Wet-bulb temperature (°C), Stull (2011). Good to ~0.3 °C for -20..50 °C. */
export function wetBulb(t, rh) {
  if (num(t) == null) return null;
  const r = clamp(num(rh) ?? 90, 5, 100);
  return t * Math.atan(0.151977 * Math.sqrt(r + 8.313659)) + Math.atan(t + r)
    - Math.atan(r - 1.676331) + 0.00391838 * r ** 1.5 * Math.atan(0.023101 * r) - 4.686035;
}

/** Share of precipitation falling as snow (0..1), from air temp and humidity. */
export function snowFraction(t, rh) {
  if (num(t) == null) return 0;
  if (t <= 0) return 1;      // the wet bulb is never above the air temperature
  if (t >= 6) return 0;
  const tw = wetBulb(t, rh);
  return clamp(1 - tw / 1.5, 0, 1); // all snow at Tw ≤ 0 °C, all rain at Tw ≥ 1.5 °C
}

// Snow-to-liquid ratio by air temperature: wet, dense snow near 0 °C,
// light powder around -10 to -16 °C, smaller crystals again when very cold.
const SLR_TABLE = [[2, 6], [0, 8], [-2, 10], [-4, 12], [-6, 14], [-9, 16], [-12, 18], [-16, 19], [-22, 16]];

export const SLR_MODES = {
  auto: '依氣溫自動 (6–19:1)',
  r10: '固定 10:1',
  r7: '固定 7:1（保守）',
};

export function slr(t, mode = 'auto') {
  if (mode === 'r10') return 10;
  if (mode === 'r7') return 7;
  if (num(t) == null) return 10;
  if (t >= SLR_TABLE[0][0]) return SLR_TABLE[0][1];
  for (let i = 1; i < SLR_TABLE.length; i++) {
    const [t1, s1] = SLR_TABLE[i - 1];
    const [t2, s2] = SLR_TABLE[i];
    if (t >= t2) return s1 + (s2 - s1) * (t1 - t) / (t1 - t2);
  }
  return SLR_TABLE[SLR_TABLE.length - 1][1];
}

/** Split one hour of precipitation (mm) into snow (cm) and rain (mm). */
export function splitPrecip(p, t, rh, mode = 'auto') {
  if (num(p) == null) return { snow: null, rain: null };
  if (p <= 0) return { snow: 0, rain: 0 };
  const water = p * snowFraction(t, rh);
  return { snow: water * slr(t, mode) / 10, rain: p - water };
}

/** Freezing level (m) from a profile of {z, t}; 0 when it is freezing at the lowest point. */
export function freezingLevel(profile) {
  const pts = profile.filter((p) => num(p.z) != null && num(p.t) != null).sort((a, b) => a.z - b.z);
  if (pts.length < 2) return null;
  if (pts[0].t <= 0) return 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].t <= 0) {
      const a = pts[i - 1];
      const b = pts[i];
      return Math.max(0, a.z + (b.z - a.z) * a.t / (a.t - b.t));
    }
  }
  return pts[pts.length - 1].z; // warmer than 0 °C up to the top of the profile
}

/** Freezing level estimated from one surface temperature and a standard lapse rate. */
export function freezingLevelFromSurface(t, z) {
  if (num(t) == null || num(z) == null) return null;
  return Math.max(0, z + t / 0.0065);
}

/** Wind at height z (m), interpolated in u/v between pressure levels {z, ws, wd}. */
export function windAt(z, levels) {
  const pts = levels.filter((l) => num(l.z) != null && num(l.ws) != null && num(l.wd) != null)
    .sort((a, b) => a.z - b.z);
  if (!pts.length || num(z) == null) return null;
  const uv = (l) => {
    const r = l.wd * Math.PI / 180;
    return [-l.ws * Math.sin(r), -l.ws * Math.cos(r)];
  };
  let u;
  let v;
  if (z <= pts[0].z) [u, v] = uv(pts[0]);
  else if (z >= pts[pts.length - 1].z) [u, v] = uv(pts[pts.length - 1]);
  else {
    let i = 1;
    while (pts[i].z < z) i++;
    const a = pts[i - 1];
    const b = pts[i];
    const w = (z - a.z) / (b.z - a.z);
    const [ua, va] = uv(a);
    const [ub, vb] = uv(b);
    u = ua + (ub - ua) * w;
    v = va + (vb - va) * w;
  }
  return { ws: Math.hypot(u, v), wd: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360 };
}

// ---- time helpers: times are local "YYYY-MM-DDTHH:MM" strings (timezone=auto)

export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addHours(time, n) {
  const d = new Date(`${time}:00Z`);
  d.setUTCHours(d.getUTCHours() + n);
  return d.toISOString().slice(0, 16);
}

/** The local time at a place with this UTC offset, rounded down to the hour. */
export function localNow(utcOffsetSeconds, nowMs = Date.now()) {
  return `${new Date(nowMs + utcOffsetSeconds * 1000).toISOString().slice(0, 13)}:00`;
}

export const SLOTS = ['上午', '下午', '夜間'];

/**
 * Hourly values are totals for the hour that ends at `time`. Each hour goes to a
 * period of its ski day: 上午 06–12, 下午 12–18, 夜間 18–06 (next morning).
 */
export function periodOf(time) {
  let date = time.slice(0, 10);
  let h = Number(time.slice(11, 13)) - 1;
  if (h < 0) {
    date = addDays(date, -1);
    h = 23;
  }
  if (h < 6) return { date: addDays(date, -1), slot: 2 };
  if (h < 12) return { date, slot: 0 };
  if (h < 18) return { date, slot: 1 };
  return { date, slot: 2 };
}

/** Pick an hourly variable, whether or not Open-Meteo suffixed it with the model name. */
export function pick(hourly, name, model) {
  return (model && hourly[`${name}_${model}`]) || hourly[name] || [];
}

/**
 * Average of several models, hour by hour. Snow and rain are worked out for each model
 * from its own temperature and humidity, then averaged, so a model that is just warm
 * enough for rain doesn't turn everyone's snow into rain. `n` counts the models behind
 * each hour; an hour with only one of several models left has no value.
 */
export function blend(hourly, models, mode = 'auto') {
  const cols = models.map((m) => ({
    T: pick(hourly, 'temperature_2m', m), RH: pick(hourly, 'relative_humidity_2m', m), P: pick(hourly, 'precipitation', m),
  }));
  const need = Math.min(2, models.length);
  const out = { time: hourly.time, t: [], p: [], snow: [], rain: [], n: [] };
  hourly.time.forEach((_, i) => {
    const s = { t: 0, p: 0, snow: 0, rain: 0 };
    let n = 0;
    for (const { T, RH, P } of cols) {
      const t = num(T[i]);
      const p = num(P[i]);
      if (t == null || p == null) continue;
      const { snow, rain } = splitPrecip(p, t, num(RH[i]), mode);
      n++;
      s.t += t;
      s.p += p;
      s.snow += snow;
      s.rain += rain;
    }
    for (const k of ['t', 'p', 'snow', 'rain']) out[k].push(n >= need ? s[k] / n : null);
    out.n.push(n >= need ? n : 0);
  });
  return out;
}

/**
 * Merge several models into one hourly block: each hour comes whole from the first
 * model in `models` that has a value for `keyVar` then.
 */
export function stitch(hourly, models, vars, keyVar) {
  const out = { time: hourly.time };
  for (const v of vars) out[v] = [];
  hourly.time.forEach((_, i) => {
    const m = models.find((mm) => num(pick(hourly, keyVar, mm)[i]) != null) ?? null;
    for (const v of vars) out[v].push(m ? num(pick(hourly, v, m)[i]) ?? null : null);
  });
  return out;
}

/**
 * Hourly rows for one elevation.
 * snow: blend() for this elevation; air: hourly wind and cloud (or null); upper: hourly
 * pressure-level data (or null); role: 'top' | 'mid' | 'base'; baseTemps: the base's
 * blended temperatures, for the freezing level.
 */
export function buildRows({ snow: mix, air, upper, elev, role, baseElev, baseTemps }) {
  const index = (block) => new Map((block?.time || []).map((t, i) => [t, i]));
  const airIdx = index(air);
  const upIdx = index(upper);
  const at = (block, name, i) => (i == null ? null : num(block[name]?.[i]));

  return mix.time.map((tm, i) => {
    const a = airIdx.get(tm);
    const j = upIdx.get(tm);
    const lv = (name, p) => at(upper, `${name}_${p}hPa`, j);
    let fl = null;
    let free = null;
    const tb = baseTemps ? num(baseTemps[i]) : null;
    if (j != null) {
      const levels = LEVELS.map((lvl) => ({ z: lv('geopotential_height', lvl), t: lv('temperature', lvl) }));
      if (tb != null && num(baseElev) != null) {
        // Levels below the base are extrapolated under the terrain: use the base's own
        // temperature there instead, and only real air above it.
        fl = tb <= 0
          ? freezingLevelFromSurface(tb, baseElev)
          : freezingLevel([{ z: baseElev, t: tb }, ...levels.filter((l) => l.z != null && l.z > baseElev)]);
      } else fl = freezingLevel(levels);
      free = windAt(elev, [925, 850, 700].map((lvl) => ({
        z: lv('geopotential_height', lvl), ws: lv('wind_speed', lvl), wd: lv('wind_direction', lvl),
      })));
    }
    if (fl == null && tb != null) fl = freezingLevelFromSurface(tb, baseElev);
    let ws = at(air, 'wind_speed_10m', a);
    let wd = at(air, 'wind_direction_10m', a);
    if (free && role === 'top') ({ ws, wd } = free);
    else if (free && role === 'mid' && ws != null) {
      ws = (ws + free.ws) / 2;
      wd = free.wd;
    }
    return {
      time: tm, t: mix.t[i], p: mix.p[i], snow: mix.snow[i], rain: mix.rain[i], n: mix.n[i],
      ws, wd, gust: at(air, 'wind_gusts_10m', a), cloud: at(air, 'cloud_cover', a), fl,
    };
  });
}

/** Keep all 24 local hour endings, including gaps, aligned with the board's window. */
export function next24Hours(rows, now) {
  const byTime = new Map(rows.map((r) => [r.time, r]));
  return Array.from({ length: 24 }, (_, i) => {
    const time = addHours(now, i + 1);
    const r = byTime.get(time) ?? { time, snow: null, rain: null, t: null };
    const night = periodOf(time).slot === 2;
    const icon = r.snow == null || r.rain == null ? null
      : weatherIcon(r.snow, r.rain, r.cloud, night);
    return { ...r, night, icon };
  });
}

/** Only the current or upcoming night, ending at 06:00 local time. */
export function nextNight(hours) {
  const start = hours.findIndex((r) => r.night);
  if (start < 0) return [];
  const end = hours.findIndex((r, i) => i > start && !r.night);
  return hours.slice(start, end < 0 ? hours.length : end);
}

function emptyPeriod(date, slot) {
  return {
    date, slot, n: 0, missing: 0, snow: 0, rain: 0, precip: 0, tMin: null, tMax: null,
    wsMax: null, wd: null, gustMax: null, cloudSum: 0, cloudN: 0, flSum: 0, flN: 0, modelSum: 0,
  };
}

/** Aggregate hourly rows into ski-day periods; rows at or before `after` are skipped. */
export function aggregatePeriods(rows, after = null) {
  const map = new Map();
  for (const r of rows) {
    if (after && r.time <= after) continue;
    const { date, slot } = periodOf(r.time);
    const key = `${date}|${slot}`;
    if (!map.has(key)) map.set(key, emptyPeriod(date, slot));
    const a = map.get(key);
    if (r.p == null) {
      a.missing++;
      continue;
    }
    a.n++;
    a.modelSum += r.n;
    a.snow += r.snow;
    a.rain += r.rain;
    a.precip += r.p;
    if (r.t != null) {
      a.tMin = a.tMin == null ? r.t : Math.min(a.tMin, r.t);
      a.tMax = a.tMax == null ? r.t : Math.max(a.tMax, r.t);
    }
    if (r.ws != null && (a.wsMax == null || r.ws > a.wsMax)) {
      a.wsMax = r.ws;
      a.wd = r.wd;
    }
    if (r.gust != null) a.gustMax = Math.max(a.gustMax ?? 0, r.gust);
    if (r.cloud != null) {
      a.cloudSum += r.cloud;
      a.cloudN++;
    }
    if (r.fl != null) {
      a.flSum += r.fl;
      a.flN++;
    }
  }
  return [...map.values()]
    .filter((a) => a.n > 0)
    .sort((x, y) => (x.date === y.date ? x.slot - y.slot : x.date < y.date ? -1 : 1))
    .map((a) => ({
      ...a,
      cloud: a.cloudN ? a.cloudSum / a.cloudN : null,
      fl: a.flN ? a.flSum / a.flN : null,
      models: Math.round(a.modelSum / a.n), // models behind the average
      icon: periodIcon(a),
    }));
}

export function periodIcon(a) {
  const cloud = a.cloudN ? a.cloudSum / a.cloudN : 50;
  return weatherIcon(a.snow, a.rain, cloud, a.slot === 2);
}

function weatherIcon(snow, rain, cloud, night) {
  if (snow >= 0.3 && rain >= 0.3) return 'sleet';
  if (snow >= 5) return 'snow-heavy';
  if (snow >= 0.3) return 'snow';
  if (rain >= 5) return 'rain-heavy';
  if (rain >= 0.3) return 'rain';
  if (cloud == null) return null;
  if (cloud < 25) return night ? 'clear-night' : 'clear';
  if (cloud < 70) return night ? 'partly-night' : 'partly';
  return 'cloud';
}

/** Daily totals (ski day 06–06) built from periods. */
export function dailyTotals(periods) {
  const days = new Map();
  for (const p of periods) {
    if (!days.has(p.date)) days.set(p.date, { date: p.date, snow: 0, rain: 0, slots: 0, missing: 0 });
    const d = days.get(p.date);
    d.snow += p.snow;
    d.rain += p.rain;
    d.slots++;
    d.missing += p.missing;
  }
  return [...days.values()];
}

/** Sum of `key` over rows with from < time ≤ to. `complete` is false if any hour was missing. */
export function sumWindow(rows, from, to, key = 'snow') {
  let value = 0;
  let n = 0;
  let missing = 0;
  for (const r of rows) {
    if (r.time <= from || r.time > to) continue;
    if (r[key] == null) missing++;
    else {
      value += r[key];
      n++;
    }
  }
  return { value, n, complete: n > 0 && missing === 0 };
}

/** One model uses the same temperature and precipitation checks as the blend. */
export function modelDaily(hourly, model, mode, after) {
  const { time, snow } = blend(hourly, [model], mode);
  return comparisonSnow(time.map((time, i) => ({ time, snow: snow[i] })), after);
}

/** Group by ski day, retaining the actual last hour even when it falls after midnight. */
export function comparisonSnow(rows, after) {
  const days = new Map();
  for (const { time, snow } of rows) {
    if (after && time <= after) continue;
    const { date } = periodOf(time);
    if (!days.has(date)) days.set(date, { date, snow: 0, n: 0, missing: 0, end: null });
    const d = days.get(date);
    if (snow == null) {
      d.missing++;
      continue;
    }
    d.snow += snow;
    d.n++;
    d.end = time;
  }
  return days;
}

export function forecastExtent(days) {
  let end = null;
  let total = 0;
  for (const day of days.values()) {
    if (!day.n) continue;
    if (!end || day.end > end) end = day.end;
    total += day.snow;
  }
  return { end, total: end ? total : null };
}

/** Keep gaps in the timeline but drop trailing dates with no model data. */
export function comparisonDays(table, now) {
  let last = '';
  for (const { top, base } of table) {
    for (const daily of [top, base]) {
      for (const [date, day] of daily) if (day.n && date > last) last = date;
    }
  }
  const days = [];
  for (let d = periodOf(addHours(now, 1)).date; d <= last; d = addDays(d, 1)) days.push(d);
  return days;
}

/**
 * Forecast snow (cm) on each of `dates`, for days that start `start` hours after 00:00 UTC
 * (hourly times in Unix seconds). A day with any hour missing is null.
 */
export function snowByDay(hourly, models, mode, dates, start) {
  const { snow } = blend(hourly, models, mode);
  const at = new Map(hourly.time.map((t, i) => [t, snow[i]]));
  return dates.map((date) => {
    const t0 = Date.parse(`${date}T00:00Z`) / 1000 + start * 3600;
    let sum = 0;
    for (let h = 1; h <= 24; h++) {
      const v = at.get(t0 + h * 3600);
      if (v == null) return null;
      sum += v;
    }
    return sum;
  });
}

/** Forecast minus observation. Only paired days count toward either mean. */
export function scoreDays(observed, forecast) {
  let n = 0, obs = 0, fc = 0, absolute = 0;
  const errors = observed.map((o, i) => {
    const f = forecast[i];
    if (num(o) == null || num(f) == null) return null;
    n++;
    obs += o;
    fc += f;
    absolute += Math.abs(f - o);
    return f - o;
  });
  return { n, obs, fc, errors, bias: n ? (fc - obs) / n : null, mae: n ? absolute / n : null };
}

// ---- how far to trust one day's snowfall

const SNOW_DAY = 3; // cm: from here on a day counts as a snow day

/**
 * Do two amounts (cm) tell the same story? Either they are within 1.5 cm, or both are
 * snow days (3 cm or more) or neither is, and they differ by no more than 3 cm or a
 * factor of two. Checked against a winter of station snowfall: see README.
 */
export function sameStory(a, b) {
  const gap = Math.abs(a - b);
  return gap <= 1.5 || ((a >= SNOW_DAY) === (b >= SNOW_DAY) && gap <= Math.max(3, 0.5 * Math.max(a, b)));
}

/**
 * Reliability of one day: { level: 'high' | 'mid' | 'low', agree, n }, or null when
 * there are too few models to tell. It is the share of the models telling the same
 * story as their average, at both the summit and the base.
 * From the 8th day on, models agreeing on snow say little about how much will fall, but
 * models agreeing on (almost) none are usually right: those days are 'mid', the rest
 * 'low', and `agree` is null. Checked against stations too: see README.
 * ours: { top, base } cm; models: [{ top, base }] cm; lead: days ahead (0 = today).
 */
export function reliability(ours, models, lead) {
  const n = models.length;
  if (lead >= 7) {
    const dry = n >= 2 && models.every((m) => m.top < SNOW_DAY && m.base < SNOW_DAY);
    return { level: dry ? 'mid' : 'low', agree: null, n };
  }
  if (n < 3) return null;
  const agree = models.filter((m) => sameStory(ours.top, m.top) && sameStory(ours.base, m.base)).length;
  const share = agree / n;
  return { level: share >= 0.75 ? 'high' : share >= 0.5 ? 'mid' : 'low', agree, n };
}
