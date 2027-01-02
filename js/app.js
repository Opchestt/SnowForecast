import { LFM, addLfm, fetchLfm, lfmBand } from './lfm.js?v=20';
import {
  MODELS, modelsFor, fetchForecast, fetchPastForecast, runSources, fetchRunTimes,
} from './api.js?v=20';
import {
  SLR_MODES, SLOTS, blend, buildRows, next24Hours, nextNight, aggregatePeriods, dailyTotals, sumWindow, modelDaily, localNow,
  comparisonDays, comparisonSnow, forecastExtent, addHours, addDays, reliability, snowByDay, scoreDays,
} from './snow.js?v=20';
import {
  loadResorts, allResorts, findById, findByName, search, displayName, regionLabel, DEFAULT_ID,
} from './resorts.js';
import { observe, providerFor, SOURCES } from './obs.js?v=20';
import {
  REGIONS, WINDOWS, regionOf, fetchRanking, ranked, rankingAge,
} from './rank.js?v=20';
import { SNOW_SCALE, loadMapLibre, SnowMap } from './map.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(`pc.${k}`);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(`pc.${k}`, JSON.stringify(v));
    } catch {
      // storage unavailable (private mode): settings just won't persist
    }
  },
};

const state = {
  resort: null,
  models: [], // the models averaged for this resort
  runs: {},
  runsLoading: false,
  mode: store.get('mode', 'auto'),
  tab: store.get('tab', 'top'),
  favs: store.get('favs', []),
  over: store.get('over', {}),
  custom: store.get('custom', []),
  fc: null,
  localLfm: null,
  data: null,
  req: 0,
  obs: null, // { cards, past }: observed days, and what was forecast for them a day ahead
  obsReq: 0,
  open: { favs: true, rank: false, ...store.get('open', {}) }, // which parts of the bar are expanded
  rankReg: store.get('rankReg', null),
  rankWin: store.get('rankWin', 'p24'),
  rank: null,
  rankReq: 0,
  rankRetry: 0,
};

const ROLE = { top: '山頂', mid: '山腰', base: '山腳' };
const DIRS = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const ICON_LABEL = {
  clear: '晴', 'clear-night': '晴', partly: '晴時多雲', 'partly-night': '多雲', cloud: '陰',
  snow: '雪', 'snow-heavy': '大雪', rain: '雨', 'rain-heavy': '大雨', sleet: '雨夾雪',
};

const dirName = (d) => (d == null ? '' : DIRS[Math.round(d / 45) % 8]);
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
const md = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
const dayLabel = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（${WEEK[weekday(date)]}）`;
const timeLabel = (t) => `${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))} ${t.slice(11, 16)}`;
const cm = (v) => (v == null ? '—' : v > 0 && v < 0.5 ? '<1' : String(Math.round(v)));
const snowCell = (v) => (v < 0.3 ? '' : v < 1 ? '<1' : String(Math.round(v)));
const snowLevel = (v) => (v < 0.3 ? '' : v < 2 ? 'l1' : v < 5 ? 'l2' : v < 10 ? 'l3' : v < 20 ? 'l4' : 'l5');

function getResort(id) {
  return state.custom.find((c) => c.id === id) || findById(id);
}

function elevs(r) {
  const o = state.over[r.id];
  const top = o ? o.top : r.top;
  const base = o ? o.base : r.base;
  return { top, base, mid: Math.round((top + base) / 2) };
}

const REFRESH_MS = 30 * 60 * 1000; // re-fetch when the data is older than this

// ---------------------------------------------------------------- selection

async function show(r) {
  state.resort = r;
  $('lfm-message').textContent = '';
  store.set('last', r.id);
  const hash = `#r-${r.id}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  state.models = modelsFor(r.cc);
  state.runs = {};
  document.title = `${displayName(r).main}｜粉雪預報`;
  renderHead();
  renderControls();
  renderFavs();
  // The ranking follows the resort's region unless a region was picked by hand.
  if (state.open.rank && state.rank && rankRegion() !== state.rank.key) loadRank();
  await load();
}

async function loadRunTimes() {
  const my = state.req;
  state.runsLoading = true;
  const runs = await fetchRunTimes(state.models, state.resort);
  if (my !== state.req) return;
  state.runs = runs;
  state.runsLoading = false;
  if (state.data) renderCompare();
}

async function load({ quiet = false } = {}) {
  const r = state.resort;
  const my = ++state.req;
  const e = elevs(r);
  loadRunTimes();
  if (!quiet) showLoading(e);
  loadObs({ quiet });
  try {
    const [fc, lfm] = await Promise.all([fetchForecast(r, [e.top, e.mid, e.base]), fetchLfm(r)]);
    if (my !== state.req) return;
    state.fc = { ...fc, lfm, fetched: new Date() };
    compute();
    renderForecast();
  } catch (err) {
    if (my !== state.req) return;
    if (quiet && state.data) return; // keep showing the last good forecast
    renderFail(err);
  }
}

// ---------------------------------------------------------------- observed snow

async function loadObs({ quiet = false } = {}) {
  const r = state.resort;
  const sec = $('obs-sec');
  const src = SOURCES[providerFor(r)];
  const my = ++state.obsReq;
  if (!src) {
    sec.hidden = true;
    state.obs = null;
    return;
  }
  sec.hidden = false;
  $('obs-title').textContent = `${src.title}・前 7 天`;
  $('obs-note').textContent = src.note;
  if (!quiet) {
    state.obs = null;
    $('obs').innerHTML = '<p class="loading">載入觀測資料中…</p>';
    $('obs-fc-note').hidden = true;
  }
  const e = elevs(r);
  try {
    const cards = await observe(r, e) ?? [];
    if (my !== state.obsReq) return;
    const obs = { cards, past: null };
    if (!quiet) {
      state.obs = obs;
      renderObs();
    }
    obs.past = await pastForecasts(cards).catch(() => null); // an extra: the observations stand without it
    if (my !== state.obsReq) return;
    state.obs = obs;
    renderObs();
  } catch (err) {
    if (my !== state.obsReq || quiet) return;
    $('obs').innerHTML = `<p class="fail">觀測資料暫時無法取得：${esc(err.message)}</p>`;
  }
}

/** For each card, the hourly forecast issued about a day ahead at that station (or null). */
async function pastForecasts(cards) {
  const ok = cards.filter((c) => c.days?.length);
  if (!ok.length) return null;
  const dates = ok.flatMap((c) => c.days.map((d) => d.date)).sort();
  const locs = await fetchPastForecast(ok.map((c) => c.st), state.models, addDays(dates[0], -1), addDays(dates[dates.length - 1], 1));
  return cards.map((c) => locs[ok.indexOf(c)] ?? null);
}

function renderObs() {
  if (!state.obs) return;
  const { cards, past } = state.obs;
  const e = elevs(state.resort);
  $('obs').innerHTML = cards.length
    ? cards.map((c, i) => obsCard(c, e, past?.[i])).join('')
    : '<p class="loading">40 km 內沒有找到有積雪資料的觀測站。</p>';
  $('obs-fc-note').hidden = !past;
}

const signedCm = new Intl.NumberFormat('en-US', {
  signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 1,
});

function obsCard(c, e, past) {
  const { st } = c;
  let rel;
  if (st.alt < e.base - 30) rel = `比山腳低 ${e.base - st.alt} m`;
  else if (st.alt > e.top + 30) rel = `比山頂高 ${st.alt - e.top} m`;
  else rel = '在滑雪區的標高範圍內';
  const head = `<header><h3>${esc(st.name)}${st.en ? ` <small>${esc(st.en)}</small>` : ''}</h3><p>標高 ${st.alt} m・距離 ${st.km.toFixed(1)} km・${rel}</p></header>`;
  if (c.err) return `<article class="ocard">${head}<p class="fail">讀取失敗：${esc(c.err.message)}</p></article>`;
  const n = (v, signed) => (v == null ? '—' : `${signed && Math.round(v) > 0 ? '+' : ''}${Math.round(v)}`);
  const fc = past ? snowByDay(past, state.models, state.mode, c.days.map((x) => x.date), c.dayStart) : [];
  const score = scoreDays(c.days.map((x) => x.v), fc);
  const max = Math.max(10, ...c.days.map((x) => x.v ?? 0), ...fc.map((v) => v ?? 0));
  // "–" marks a day without data, so it can't be read as 0 cm
  const bar = (v, cls) => `<div class="${cls}"><span>${v == null ? '–' : Math.round(v) > 0 ? n(v) : ''}</span>${v > 0.05 ? `<i style="height:calc((100% - 18px) * ${(v / max).toFixed(3)})"></i>` : ''}</div>`;
  const bars = c.days.map((x, i) => {
    const error = score.errors[i];
    const diff = error == null ? '—' : signedCm.format(error);
    const tip = [`${dayLabel(x.date)}：${c.barLabel} ${n(x.v)} cm`,
      past && `前一天的預報 ${n(fc[i])} cm`,
      error != null && `預報偏差 ${diff} cm`,
      x.depth != null && `當天結束時積雪 ${n(x.depth)} cm`].filter(Boolean).join('，');
    return `<div class="ob" title="${esc(tip)}"><div class="pair">${bar(x.v, 'got')}${past ? bar(fc[i], 'fc') : ''}</div><em>${md(x.date)}</em>${past ? `<span class="odiff">${diff}</span>` : ''}</div>`;
  }).join('');
  const verdict = score.n >= 3
    ? `<p class="oerr">${score.n} 天實測共 <b>${score.obs.toFixed(1)}</b> cm，預報共 <b>${score.fc.toFixed(1)}</b> cm。</p>
      <div class="oscore"><span>平均每日偏差 <b>${signedCm.format(score.bias)}</b> cm</span>
      <span>平均絕對誤差 <b>${score.mae.toFixed(1)}</b> cm</span></div>`
    : '';
  return `<article class="ocard">${head}
    <div class="onow">${c.metrics.map((m) => `<div><b>${n(m.value, m.signed)}</b><small>cm</small><span>${esc(m.label)}</span></div>`).join('')}</div>
    <p class="olbl">${esc(c.barLabel)}${past ? '<span class="key"><i class="got"></i>實測<i class="fc"></i>前一天的預報</span>' : ''}</p>
    <div class="obars${past ? ' paired' : ''}">${bars}</div>
    ${past ? '<p class="olbl">偏差（cm）＝預報 − 實測。＋高估，−低估。</p>' : ''}
    ${verdict}
    <p class="osrc">${c.time ? `${esc(c.time)}・` : ''}<a href="${esc(c.link)}" target="_blank" rel="noopener">查看原始資料</a></p>
  </article>`;
}

function showLoading(e) {
  state.fc = null;
  state.data = null;
  renderPlan();
  renderNote();
  $('board').innerHTML = ['top', 'base'].map((k) => `<article class="card skeleton"><h3>${ROLE[k]} <span>${e[k]} m</span></h3><div class="big"><b>–</b><small>cm</small></div><p class="big-lbl">載入預報中…</p></article>`).join('');
  $('powder').hidden = true;
  $('hourly-sec').hidden = true;
  $('hourly').scrollLeft = 0;
  $('daily').innerHTML = '<p class="loading">載入中…</p>';
  $('detail').innerHTML = '<p class="loading" style="padding:20px">載入中…</p>';
  $('compare').innerHTML = '<p class="loading">載入各模型資料中…</p>';
}

function compute() {
  const { air, upper, offset } = state.fc;
  const now = localNow(offset);
  const e = elevs(state.resort);
  const roles = ['top', 'mid', 'base'];
  const withLfm = (feed) => addLfm(state.fc, state.resort, state.models, roles.map((k) => e[k]), now, feed);
  const local = state.localLfm && withLfm(state.localLfm);
  const lfm = local?.init ? { ...local, local: true } : withLfm(state.fc.lfm);
  const { snow, models } = lfm;
  const mixes = snow.map((loc) => blend(loc.hourly, models, state.mode));
  const rows = {};
  roles.forEach((role, k) => {
    rows[role] = buildRows({
      snow: mixes[k], air, upper, elev: e[role], role, baseElev: e.base, baseTemps: mixes[2].t,
    });
  });
  let end = null;
  for (let i = rows.top.length - 1; i >= 0; i--) {
    if (rows.top[i].p != null) {
      end = rows.top[i].time;
      break;
    }
  }
  // Each model on its own, for the reliability of each day and the comparison table.
  const each = models.map((m) => ({
    m,
    top: modelDaily(snow[0].hourly, m, state.mode, now),
    base: modelDaily(snow[2].hourly, m, state.mode, now),
  }));
  state.data = { rows, each, now, end, lfm, fetched: state.fc.fetched, offset };
}

// ---------------------------------------------------------------- rendering

function renderHead() {
  const r = state.resort;
  const { main, alt } = displayName(r);
  const e = elevs(r);
  $('name').textContent = main;
  const sub = [alt, r.custom ? '自訂地點' : regionLabel(r)].filter(Boolean).map(esc).join('・');
  $('sub').innerHTML = `${sub}　<a href="https://www.google.com/maps?q=${r.lat},${r.lon}" rel="noopener" target="_blank">地圖</a>`;
  $('elev').innerHTML = `山頂 <b>${e.top}</b> m　山腳 <b>${e.base}</b> m　落差 <b>${e.top - e.base}</b> m${state.over[r.id] ? '（已自訂）' : ''}`;
  const fav = state.favs.includes(r.id);
  $('fav').setAttribute('aria-pressed', String(fav));
  $('fav').title = fav ? '取消收藏' : '加入收藏';
  $('elev-form').hidden = true;
}

function renderControls() {
  renderPlan();
  $('mode').innerHTML = Object.entries(SLR_MODES)
    .map(([k, v]) => `<option value="${k}"${k === state.mode ? ' selected' : ''}>${v}</option>`).join('');
  renderNote();
}

/** A Unix time as "12/10 09:05" in the resort's time zone. */
function clockLabel(unix) {
  const off = state.data?.offset ?? -new Date().getTimezoneOffset() * 60;
  const t = new Date((unix + off) * 1000).toISOString();
  return `${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))} ${t.slice(11, 16)}`;
}

function renderPlan() {
  const models = state.data?.lfm?.init && state.resort.cc === 'JP' ? state.data.lfm.models : state.models;
  $('plan').innerHTML = `<div class="step"><b>${models.includes(LFM) ? '短期最多 7' : models.length} 個模型的平均</b><span>${models.map((m) => esc(MODELS[m].short)).join('・')}</span></div>`;
}

function renderNote() {
  const d = state.data;
  $('model-note').textContent = `一般模型每 3–12 小時出新的一輪${d
    ? `；資料取得於 ${d.fetched.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}，頁面開著時每 30 分鐘自動更新` : ''}。`;
}

function renderFavs() {
  const cur = state.resort?.id;
  const favs = state.favs.map(getResort).filter(Boolean);
  $('fav-n').textContent = favs.length || '';
  $('favs').innerHTML = favs.length
    ? favs.map((r) => `<a href="#r-${esc(r.id)}"${r.id === cur ? ' aria-current="true"' : ''}>${esc(displayName(r).main)}</a>`).join('')
    : '<span class="hint">還沒有收藏：在雪場名稱右邊按「收藏」</span>';
  renderBar();
}

/** The favourites and ranking toggles: each shows or hides its own part. */
function renderBar() {
  $('tg-favs').setAttribute('aria-expanded', String(state.open.favs));
  $('tg-rank').setAttribute('aria-expanded', String(state.open.rank));
  $('favs').hidden = !state.open.favs;
  $('rank').hidden = !state.open.rank;
}

function toggle(part) {
  state.open[part] = !state.open[part];
  store.set('open', state.open);
  renderBar();
  if (part === 'rank' && state.open.rank) {
    snowMap?.resize(); // the map was hidden: let it measure itself again
    loadRank();
  }
}

// ---------------------------------------------------------------- snow map and ranking

let snowMap = null;
let mapReady = null;

/** Create the map the first time the panel opens. */
function ensureMap() {
  mapReady ??= loadMapLibre().then((gl) => {
    snowMap = new SnowMap(gl, $('map'), { popup: popupHtml, onPick: pickResort });
    renderRank();
    return snowMap;
  }).catch((err) => {
    mapReady = null;
    $('map').innerHTML = `<p class="msg fail">${esc(err.message)}（排行清單仍可使用）</p>`;
  });
  return mapReady;
}

function rankRegion() {
  if (REGIONS[state.rankReg]) return state.rankReg;
  return regionOf(state.resort?.cc) || 'jp';
}

async function loadRank({ quiet = false } = {}) {
  const key = rankRegion();
  const my = ++state.rankReq;
  ensureMap();
  if (!quiet || state.rank?.key !== key) {
    state.rank = null;
    $('rank-list').innerHTML = `<li class="msg">正在計算${esc(REGIONS[key].name)}各雪場的降雪…</li>`;
    $('rank-note').textContent = '';
    $('map-status').textContent = '載入中…';
    $('map-status').hidden = false;
  }
  renderRankControls();
  try {
    const data = await fetchRanking(key, allResorts());
    if (my !== state.rankReq) return;
    state.rank = { key, ...data };
    $('map-status').hidden = true;
    renderRank();
  } catch (err) {
    if (my !== state.rankReq || (quiet && state.rank)) return;
    // Open-Meteo also limits calls per minute (about 600). Switching regions quickly can hit it:
    // wait a minute and try again. Chunks that already arrived are cached, so only the rest is asked again.
    if (err.status === 429 && /minute/i.test(err.message)) {
      const msg = '短時間內查詢太多次（Open-Meteo 每分鐘上限），一分鐘後自動重試…';
      $('rank-list').innerHTML = `<li class="msg">${esc(msg)}</li>`;
      $('map-status').textContent = msg;
      $('map-status').hidden = false;
      clearTimeout(state.rankRetry);
      state.rankRetry = setTimeout(() => {
        if (my === state.rankReq && state.open.rank) loadRank();
      }, 65 * 1000);
      return;
    }
    const msg = err.status === 429
      ? `${err.message}。免費查詢每天有次數上限，請稍後再試。`
      : `降雪資料暫時無法取得：${err.message}`;
    $('rank-list').innerHTML = `<li class="msg fail">${esc(msg)}</li>`;
    $('map-status').textContent = msg;
  }
}

function renderRankControls() {
  const key = rankRegion();
  $('rank-reg').innerHTML = Object.entries(REGIONS)
    .map(([k, v]) => `<button type="button" data-reg="${k}" aria-pressed="${k === key}">${esc(v.name)}</button>`).join('');
  const btn = ([k, v]) => `<button type="button" data-win="${k}" aria-pressed="${k === rankWin()}" aria-label="${esc(v.label)}">${esc(v.short)}</button>`;
  const wins = Object.entries(WINDOWS);
  $('rank-win').innerHTML = `<span class="seg-l">過去</span>${wins.filter(([, v]) => v.to <= 0).map(btn).join('')}`
    + `<span class="seg-l">未來</span>${wins.filter(([, v]) => v.to > 0).map(btn).join('')}`;
}

const rankWin = () => (WINDOWS[state.rankWin] ? state.rankWin : 'p24');
const whereIn = (r, reg) => (reg.ccs.length === 1 ? (r.region || '').replace(/ Prefecture$/, '') : regionLabel(r)) || regionLabel(r);

function renderRank() {
  const rk = state.rank;
  if (!rk) return;
  const reg = REGIONS[rk.key];
  const win = rankWin();
  const top = ranked(rk.items, win, state.mode, 10)
    .map((x) => ({ ...x, r: findById(x.id) })).filter((x) => x.r);
  const max = Math.max(10, ...top.map((x) => x.v));
  const items = top.map((x, i) => `<li><a href="#r-${esc(x.id)}"${x.id === state.resort?.id ? ' aria-current="true"' : ''}>
      <span class="rk">${i + 1}</span>
      <span class="rn"><b>${esc(displayName(x.r).main)}</b><small>${esc(whereIn(x.r, reg))}・山頂 ${x.r.top} m</small></span>
      <span class="rv"><b>${cm(x.v)}</b><small>cm</small></span>
      <i class="rb" style="--w:${(x.v / max).toFixed(3)}"></i></a></li>`).join('');
  const dry = !top.length || top[0].v < 1;
  $('rank-list').innerHTML = dry
    ? `<li class="msg">${esc(WINDOWS[win].label)}${esc(reg.name)}的雪場都沒有明顯降雪。</li>`
    : items;
  $('rank-sub').textContent = `${WINDOWS[win].label}新雪最多`;
  $('legend-win').textContent = `${WINDOWS[win].label}新雪`;
  const at = new Date(rk.t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
  const past = WINDOWS[win].to <= 0;
  $('rank-note').textContent = `${reg.name}纜車數最多的 ${rk.items.length} 個雪場，山頂標高的新雪量，用 ${reg.modelName} 三個模型的平均計算`
    + `${past ? '（過去的量也是模型算的，不是實測）' : ''}。地圖上的顏色由附近雪場的數值平滑推估，離雪場越遠越淡。資料取得於 ${at}，每小時更新。`;
  if (snowMap) {
    const points = rk.items.map((it) => {
      const r = findById(it.id);
      return r && { id: r.id, lat: r.lat, lon: r.lon, v: it.sums[state.mode]?.[win] ?? null, name: displayName(r).main };
    }).filter(Boolean);
    snowMap.setData(points, { key: rk.key, bounds: reg.view }, state.resort?.id);
  }
}

/** Key under the map: what each colour means in cm. */
function renderLegend() {
  const bands = SNOW_SCALE.map(([t, c], i) => {
    const next = SNOW_SCALE[i + 1]?.[0];
    return `<li><i style="background:${c}"></i>${next ? `${t}–${next}` : `${t} 以上`}</li>`;
  });
  $('map-legend').innerHTML = `<p class="lt"><span id="legend-win">新雪</span>（cm）</p>
    <ul><li><i class="dry"></i>不到 1</li>${bands.join('')}</ul>`;
}

/** Popup for a resort on the map: past and future snow, and a way to open its forecast. */
function popupHtml(id) {
  const r = findById(id);
  const it = state.rank?.items.find((x) => x.id === id);
  if (!r || !it) return '';
  const s = it.sums[state.mode] || {};
  const win = rankWin();
  const cell = ([k, v]) => `<div${k === win ? ' class="on"' : ''}><b>${cm(s[k])}</b><span>${esc(v.short)}</span></div>`;
  const wins = Object.entries(WINDOWS);
  const { main, alt } = displayName(r);
  return `<div class="pp">
    <h3>${esc(main)}</h3>${alt ? `<p class="pp-alt">${esc(alt)}</p>` : ''}
    <p class="pp-meta">${esc(regionLabel(r))}・山頂 ${r.top} m</p>
    <p class="pp-now"><span>${esc(WINDOWS[win].label)}</span><b>${cm(s[win])}</b><small>cm</small></p>
    <div class="pp-row"><em>過去</em>${wins.filter(([, v]) => v.to <= 0).map(cell).join('')}</div>
    <div class="pp-row"><em>未來</em>${wins.filter(([, v]) => v.to > 0).map(cell).join('')}</div>
    <p class="pp-unit">各期間的山頂新雪 cm</p>
    <button type="button" data-pick="${esc(id)}">看這個雪場的預報</button>
  </div>`;
}

/** Open a resort from the map or the ranking: the panel stays open, the forecast comes into view. */
function pickResort(id) {
  const r = getResort(id);
  if (!r) return;
  if (r.id !== state.resort?.id) show(r);
  renderRank();
  document.querySelector('.hero').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFail(err) {
  const msg = err.status === 429 || /limit/i.test(err.message)
    ? '今天的免費查詢次數用完了（Open-Meteo 每個 IP 每日上限），請稍後或明天再試。'
    : `無法取得預報：${err.message}`;
  $('board').innerHTML = `<div class="fail" style="grid-column:1/-1">${esc(msg)}<br><button type="button" id="retry">重試</button></div>`;
  $('hourly-sec').hidden = true;
  $('daily').innerHTML = '';
  $('detail').innerHTML = '';
  $('compare').innerHTML = '';
  $('retry').addEventListener('click', load);
}

function renderForecast() {
  renderPlan();
  renderNote();
  renderBoard();
  renderDaily();
  renderTabs();
  renderHourly();
  renderDetail();
  renderCompare();
}

function renderBoard() {
  const { rows, now, end } = state.data;
  const e = elevs(state.resort);
  let incomplete = false;
  const win = (rr, from, to) => {
    const w = sumWindow(rr, from, to);
    if (!w.complete && to > now) incomplete = true;
    return `${cm(w.value)}${w.complete ? '' : '<sup>*</sup>'}`;
  };
  const card = (role) => {
    const rr = rows[role];
    const cur = rr.find((x) => x.time >= now) || rr[rr.length - 1];
    const temp = cur?.t != null ? `${Math.round(cur.t)}°C` : '';
    const wind = cur?.ws != null ? `${dirName(cur.wd)}風 ${Math.round(cur.ws)} m/s` : '';
    return `<article class="card">
      <h3>${ROLE[role]} <span>${e[role]} m</span></h3>
      <div class="big"><b>${win(rr, now, addHours(now, 24))}</b><small>cm</small></div>
      <p class="big-lbl">未來 24 小時新雪</p>
      <div class="mini">
        <div><b>${win(rr, now, addHours(now, 72))}<small>cm</small></b><span>未來 72 小時</span></div>
        <div><b>${win(rr, now, addHours(now, 168))}<small>cm</small></b><span>未來 7 天</span></div>
        <div><b>${win(rr, now, addHours(now, 336))}<small>cm</small></b><span>未來 14 天</span></div>
        <div><b>${win(rr, addHours(now, -48), now)}<small>cm</small></b><span>過去 48 小時</span></div>
      </div>
      <p class="now">現在 ${[temp, wind].filter(Boolean).join('・')}</p>
    </article>`;
  };
  let html = card('top') + card('base');
  if (incomplete && end) html += `<p class="note" style="grid-column:1/-1;color:#fff;opacity:.8;margin:0">＊ 預報只到 ${timeLabel(end)}，總量只算到那時。</p>`;
  $('board').innerHTML = html;

  const top = dailyTotals(aggregatePeriods(rows.top, now));
  const base = dailyTotals(aggregatePeriods(rows.base, now));
  const best = top.slice(0, 7).reduce((a, b) => (b.snow > (a?.snow ?? -1) ? b : a), null);
  const total = top.slice(0, 7).reduce((s, d) => s + d.snow, 0);
  const p = $('powder');
  if (best && best.snow >= 5) {
    const b = base.find((d) => d.date === best.date);
    p.innerHTML = `降雪最多：<b>${dayLabel(best.date)}</b>　山頂約 <b>${cm(best.snow)} cm</b>、山腳約 ${cm(b?.snow ?? 0)} cm`;
    p.hidden = false;
  } else if (top.length && total < 1) {
    p.textContent = '未來一週幾乎沒有降雪。';
    p.hidden = false;
  } else p.hidden = true;
}

const TRUST = { high: '高', mid: '中', low: '低' };

/** How far to trust each day of the daily chart: Map of date → reliability(). */
function dayTrust(top, base) {
  const out = new Map();
  top.forEach((d, lead) => {
    const models = state.data.each
      .filter((x) => x.top.get(d.date)?.n && !x.top.get(d.date).missing) // only models with the whole day
      .map((x) => ({ top: x.top.get(d.date).snow, base: x.base.get(d.date)?.snow ?? 0 }));
    const r = reliability({ top: d.snow, base: base.get(d.date)?.snow ?? 0 }, models, lead);
    if (r) out.set(d.date, r);
  });
  return out;
}

function trustTag(r) {
  if (!r) return '';
  let why = `${r.n} 個模型中，${r.agree} 個和這個平均值接近`;
  if (r.agree == null) { // beyond a week
    why = r.level === 'mid' ? `${r.n} 個模型都說不到 3 cm` : '一週以後的雪量變動很大，模型意見一致也常不準';
  }
  return `<span class="${r.level}" title="${why}">可靠度${TRUST[r.level]}</span>`;
}

function renderDaily() {
  const { rows, now, end } = state.data;
  const top = dailyTotals(aggregatePeriods(rows.top, now));
  if (top.length > 1 && top.at(-1).slots < SLOTS.length) top.pop(); // the forecast ends during that day
  const base = new Map(dailyTotals(aggregatePeriods(rows.base, now)).map((d) => [d.date, d]));
  const max = Math.max(10, ...top.map((d) => d.snow), ...[...base.values()].map((d) => d.snow));
  const today = now.slice(0, 10);
  const trust = dayTrust(top, base);
  const bar = (cls, v) => `<div class="bar ${cls}"><span>${v >= 0.5 ? Math.round(v) : ''}</span><i style="height:calc((100% - 22px) * ${(v / max).toFixed(3)})"></i></div>`;
  $('daily').innerHTML = top.map((d, idx) => {
    const b = base.get(d.date) || { snow: 0, rain: 0 };
    const wd = weekday(d.date);
    const cls = wd === 0 || wd === 6 ? 'day we' : 'day';
    // The last day can stop short: say so when enough of it is missing to matter.
    const cut = idx === top.length - 1 && d.missing > 3 ? `<div class="cut">只到 ${Number(end.slice(11, 13))}時</div>` : '';
    const label = d.date === today ? '今天' : d.date === addDays(today, 1) ? '明天' : `週${WEEK[wd]}`;
    return `<div class="${cls}" title="${dayLabel(d.date)} 山頂 ${cm(d.snow)} cm、山腳 ${cm(b.snow)} cm${d.missing ? '（只有部分時段資料）' : ''}">
      <div class="bars">${bar('t', d.snow)}${bar('b', b.snow)}</div>
      <div class="d">${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}</div>
      <div class="w">${label}</div>
      <div class="trust">${trustTag(trust.get(d.date))}</div>
      <div class="wet">${b.rain >= 1 ? `雨 ${Math.round(b.rain)}` : ''}</div>
      ${cut}
    </div>`;
  }).join('') || '<p class="loading">沒有資料。</p>';
}

function renderTabs() {
  const e = elevs(state.resort);
  const buttons = (hourly) => Object.keys(ROLE).map((k) => {
    const attrs = hourly ? 'aria-pressed' : 'role="tab" aria-selected';
    return `<button type="button" data-tab="${k}" ${attrs}="${k === state.tab}">${ROLE[k]} ${e[k]} m</button>`;
  }).join('');
  $('tabs').innerHTML = buttons(false);
  $('hourly-tabs').innerHTML = buttons(true);
}

const weatherSymbol = (icon) => icon
  ? `<svg role="img" aria-label="${ICON_LABEL[icon]}"><use href="#i-${icon}"/></svg>` : '—';

function windCell(ws, wd) {
  if (ws == null) return '—';
  const arrow = wd == null ? '' : `<svg style="transform:rotate(${Math.round(wd)}deg)" aria-hidden="true"><use href="#i-arrow"/></svg>`;
  return `<span class="wind${ws >= 15 ? ' hi' : ''}">${arrow}${Math.round(ws)}</span>`;
}

// Each cell draws half the segment to its neighbours. A gap breaks the line.
function temperaturePlot(hours) {
  const temps = hours.map((r) => r.t).filter(Number.isFinite);
  if (!temps.length) return () => '—';
  const high = Math.max(...temps);
  const low = Math.min(...temps);
  const y = (t) => 18 + 28 * ((high + low) / 2 - t) / Math.max(2, high - low);
  return ({ t }, i) => {
    if (t == null) return '—';
    const segment = (other, x) => other == null ? '' : `<line x1="26" y1="${y(t)}" x2="${x}" y2="${(y(t) + y(other)) / 2}"/>`;
    return `<svg viewBox="0 0 52 36" preserveAspectRatio="none" aria-hidden="true">
      ${segment(hours[i - 1]?.t, 0)}${segment(hours[i + 1]?.t, 52)}
      <circle cx="26" cy="${y(t)}" r="3"/></svg>
      <span class="tp ${t < 0 ? 'c' : t > 0 ? 'w' : ''}">${Math.round(t)}</span>`;
  };
}

function renderHourly() {
  const { rows, now } = state.data;
  const hours = next24Hours(rows[state.tab], now);
  const peak = Math.max(1, ...hours.map((r) => r.snow ?? 0));
  const amount = (v) => v == null ? '—' : v === 0 ? '0' : v < 0.1 ? '&lt;0.1' : v.toFixed(1);
  const total = (rr) => rr.some((r) => r.snow == null) ? '—' : amount(rr.reduce((s, r) => s + r.snow, 0));
  const night = nextNight(hours);
  const start = addHours(night[0].time, -1);
  $('hourly-summary').innerHTML = `<span>24 小時新雪 <b>${total(hours)} cm</b></span>
    <span>夜間 ${timeLabel(start)}–06:00 <b>${total(night)} cm</b></span>`;
  const row = (label, cls, cell) => `<tr><th class="rl" scope="row">${label}</th>${hours.map((r, i) =>
    `<td class="${cls}">${cell(r, i)}</td>`).join('')}</tr>`;
  const rounded = (v) => v == null ? '—' : Math.round(v);
  $('hourly').innerHTML = `<table class="det" aria-label="${ROLE[state.tab]}未來 24 小時">
    <thead><tr><th class="rl">當地時間</th>${hours.map((r) =>
      `<th scope="col" class="${r.night ? 'night' : ''}"><small>${md(r.time)}</small>${r.time.slice(11)}</th>`).join('')}</tr></thead>
    <tbody>
      ${row('天氣', 'ic', (r) => weatherSymbol(r.icon))}
      ${row('新雪 cm', 'sn', (r) => `${amount(r.snow)}<div class="snow-plot"><i style="height:${100 * (r.snow ?? 0) / peak}%"></i></div>`)}
      ${row('氣溫 °C', 'trend', temperaturePlot(hours))}
      ${row('降雨 mm', 'rn', (r) => amount(r.rain))}
      ${row('風 m/s', '', (r) => windCell(r.ws, r.wd))}
      ${row('雲量 %', 'cc', (r) => rounded(r.cloud))}
      ${row('凍結高度 m', 'fl', (r) => r.fl == null ? '—' : Math.round(r.fl / 50) * 50)}
      ${row('模型數', 'src', (r) => r.n || '—')}
      ${state.data.lfm.init ? row('JMA LFM', 'src', (r, i) =>
        state.data.lfm.used.has(r.time) ? `<b title="${lfmBand(i + 1)} 小時">納入</b>` : '—') : ''}
    </tbody></table>`;
  const { used, init } = state.data.lfm;
  $('lfm-info').hidden = state.resort.cc !== 'JP';
  $('lfm-reset').hidden = !state.localLfm;
  $('lfm-status').textContent = init
    ? `JMA LFM（${state.data.lfm.local ? '本機' : '實驗'}）・${clockLabel(init)} 起報，${used.size} 個時段納入平均`
    : 'JMA LFM（實驗）・無可用資料，沿用原有模型';
  $('hourly-sec').hidden = false;
}

function renderDetail() {
  const { rows, now } = state.data;
  const ps = aggregatePeriods(rows[state.tab], now);
  if (!ps.length) {
    $('detail').innerHTML = '<p class="loading" style="padding:20px">沒有資料。</p>';
    return;
  }
  const days = [];
  for (const p of ps) {
    if (!days.length || days[days.length - 1].date !== p.date) days.push({ date: p.date, n: 0 });
    days[days.length - 1].n++;
  }
  const first = (p, i) => i === 0 || ps[i - 1].date !== p.date;
  const td = (p, i, cls, html, title = '') => `<td class="${[cls, first(p, i) ? 'first' : ''].filter(Boolean).join(' ')}"${title ? ` title="${esc(title)}"` : ''}>${html}</td>`;
  const row = (label, fn) => `<tr><th class="rl" scope="row">${label}</th>${ps.map(fn).join('')}</tr>`;
  const temp = (v) => (v == null ? '' : `<span class="tp ${v < 0 ? 'c' : v > 0 ? 'w' : ''}">${Math.round(v)}</span>`);

  $('detail').innerHTML = `<table class="det">
    <thead>
      <tr><th class="rl"></th>${days.map((d) => `<th colspan="${d.n}" class="dh${[0, 6].includes(weekday(d.date)) ? ' we' : ''}">${dayLabel(d.date)}</th>`).join('')}</tr>
      <tr><th class="rl">時段</th>${ps.map((p, i) => `<th class="sl${first(p, i) ? ' first' : ''}">${SLOTS[p.slot]}</th>`).join('')}</tr>
    </thead>
    <tbody>
      ${row('模型數', (p, i) => td(p, i, 'src', String(p.models), `${p.models} 個模型的平均`))}
      ${row('天氣', (p, i) => td(p, i, 'ic', weatherSymbol(p.icon), ICON_LABEL[p.icon]))}
      ${row('新雪 cm', (p, i) => td(p, i, `sn ${snowLevel(p.snow)}`, snowCell(p.snow), p.missing ? `只有 ${p.n} 小時資料` : ''))}
      ${row('降雨 mm', (p, i) => td(p, i, 'rn', p.rain >= 0.3 ? (p.rain < 1 ? '<1' : Math.round(p.rain)) : ''))}
      ${row('最高 °C', (p, i) => td(p, i, '', temp(p.tMax)))}
      ${row('最低 °C', (p, i) => td(p, i, '', temp(p.tMin)))}
      ${row('風 m/s', (p, i) => td(p, i, '', p.wsMax == null ? '' : windCell(p.wsMax, p.wd),
    `${dirName(p.wd)}風 ${Math.round(p.wsMax)} m/s${p.gustMax ? `，陣風 ${Math.round(p.gustMax)} m/s` : ''}`))}
      ${row('凍結高度 m', (p, i) => td(p, i, 'fl', p.fl == null ? '' : String(Math.round(p.fl / 50) * 50)))}
      ${row('雲量 %', (p, i) => td(p, i, 'cc', p.cloud == null ? '' : String(Math.round(p.cloud))))}
    </tbody></table>`;
}

function renderCompare() {
  const { rows, each: table, now } = state.data;
  const today = now.slice(0, 10);
  const days = comparisonDays(table, now);
  if (!days.length) {
    $('compare').innerHTML = '<p class="loading">目前沒有可比較的預報。</p>';
    return;
  }
  const pair = (t, b) => `<b>${cm(t)}</b> <span>/ ${cm(b)}</span>`;
  const cell = (t, b) => {
    if (!t?.n && !b?.n) return '<td class="na">—</td>';
    const partial = t?.n !== 24 || b?.n !== 24;
    const hours = `山頂 ${t?.n ?? 0} 小時、山腳 ${b?.n ?? 0} 小時`;
    return `<td title="${hours}">${pair(t?.n ? t.snow : null, b?.n ? b.snow : null)}${partial ? '<sup>＊</sup>' : ''}</td>`;
  };
  const row = ({ top, base }, label, cls = '') => {
    const summit = forecastExtent(top);
    const foot = forecastExtent(base);
    const until = (end) => end ? timeLabel(end) : '—';
    const range = summit.end === foot.end
      ? `預報至 ${until(summit.end)}`
      : `山頂至 ${until(summit.end)}<br>山腳至 ${until(foot.end)}`;
    return `<tr class="${cls}"><th class="m" scope="row">${label}<small class="until">${range}</small></th>
      ${days.map((d) => cell(top.get(d), base.get(d))).join('')}
      <td class="tot">${pair(summit.total, foot.total)}</td></tr>`;
  };
  const rowsHtml = table.map((tbl) => {
    const info = MODELS[tbl.m];
    if (tbl.m === LFM) {
      return row(tbl, `JMA LFM<small>1 km・實驗<br>${clockLabel(state.data.lfm.init)} 起報</small>`);
    }
    const sources = runSources(tbl.m, state.resort);
    const details = sources.map(({ run, label }) => {
      const { init, ready } = state.runs[run] ?? {};
      const times = [[init, '起報'], [ready, '更新']].filter(([t]) => t)
        .map(([t, what]) => `<br>${clockLabel(t)} ${what}`).join('');
      const status = init && ready ? '' : state.runsLoading ? '<br>時間載入中…'
        : '<br>時間未完整取得 <button type="button" class="link" data-retry-runs>重試</button>';
      return `<small>${esc(label)}${times}${status}</small>`;
    }).join('') || `<small>${esc(info.res)}</small>`;
    return row(tbl, esc(info.name) + details);
  }).join('');
  // The main forecast needs at least two models for each hour.
  const avg = row({
    top: comparisonSnow(rows.top, now),
    base: comparisonSnow(rows.base, now),
  }, '平均<small>本站的預報</small>', 'avg hl');
  const headings = days.map((d) => `<th scope="col">${d === today ? '今天' : d < today ? '今晨至 06:00' : dayLabel(d)}</th>`).join('');
  $('compare').innerHTML = `<table class="cmp">
    <thead><tr><th class="m">模型</th>${headings}<th>可用時段合計</th></tr></thead>
    <tbody>${rowsHtml}${avg}</tbody>
  </table>`;
}

// ---------------------------------------------------------------- search

let hits = [];
let sel = -1;

function renderResults() {
  const q = $('q').value.trim();
  const box = $('results');
  hits = q ? search(q) : state.custom.slice().reverse();
  sel = hits.length ? 0 : -1;
  const items = hits.map((r, i) => {
    const { main, alt } = displayName(r);
    return `<button type="button" role="option" data-i="${i}" aria-selected="${i === sel}">
      <span><span class="r-name">${esc(main)}</span>${alt ? `<span class="r-alt">${esc(alt)}</span>` : ''}</span>
      <span class="r-meta">${esc(r.custom ? '自訂' : regionLabel(r))}<br>${r.base}–${r.top} m</span></button>`;
  }).join('');
  const empty = q && !hits.length ? '<p class="r-empty">找不到這個雪場。可以試試日文或英文名稱，或用座標自訂。</p>' : '';
  box.innerHTML = `${items}${empty}<button type="button" class="r-custom" data-custom="1">＋ 自訂地點（輸入座標）</button>`;
  box.hidden = false;
  $('q').setAttribute('aria-expanded', 'true');
}

function closeResults() {
  $('results').hidden = true;
  $('q').setAttribute('aria-expanded', 'false');
}

function moveSel(d) {
  const btns = [...$('results').querySelectorAll('button[data-i]')];
  if (!btns.length) return;
  sel = (sel + d + btns.length) % btns.length;
  btns.forEach((b, i) => b.setAttribute('aria-selected', String(i === sel)));
  btns[sel].scrollIntoView({ block: 'nearest' });
}

function pickResult(i) {
  const r = hits[i];
  if (!r) return;
  closeResults();
  $('q').value = '';
  $('q').blur();
  show(r);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openCustom() {
  closeResults();
  $('cf-err').hidden = true;
  const r = state.resort;
  if (r && !$('cf-ll').value) $('cf-ll').value = `${r.lat}, ${r.lon}`;
  $('custom').showModal();
  $('cf-name').focus();
}

// ---------------------------------------------------------------- events

function bind() {
  $('lfm-file').addEventListener('change', async (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    const my = state.req;
    if (!file || !state.data) return;
    try {
      if (file.size > 2000000) throw new Error();
      const feed = JSON.parse(await file.text());
      if (my !== state.req) return;
      const e = elevs(state.resort);
      if (!addLfm(state.fc, state.resort, state.models, [e.top, e.mid, e.base], localNow(state.fc.offset), feed).init) {
        throw new Error();
      }
      state.localLfm = feed;
    } catch {
      if (my === state.req) $('lfm-message').textContent = '無法使用此檔案，請確認格式、雪場及起報時間。預報未變更。';
      return;
    }
    $('lfm-message').textContent = '';
    compute();
    renderForecast();
  });
  $('lfm-reset').addEventListener('click', () => {
    state.localLfm = null;
    $('lfm-message').textContent = '';
    compute();
    renderForecast();
  });
  $('compare').addEventListener('click', (e) => {
    if (state.runsLoading || !state.data || !e.target.closest('[data-retry-runs]')) return;
    loadRunTimes();
    renderCompare();
  });

  const q = $('q');
  q.addEventListener('input', renderResults);
  q.addEventListener('focus', renderResults);
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSel(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSel(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (sel >= 0) pickResult(sel);
    } else if (e.key === 'Escape') {
      closeResults();
      q.blur();
    }
  });
  $('results').addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box
  $('results').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.custom) openCustom();
    else pickResult(Number(b.dataset.i));
  });
  q.addEventListener('blur', () => setTimeout(closeResults, 120));

  $('fav').addEventListener('click', () => {
    const id = state.resort.id;
    state.favs = state.favs.includes(id) ? state.favs.filter((x) => x !== id) : [...state.favs, id];
    store.set('favs', state.favs);
    renderHead();
    renderFavs();
  });

  $('mode').addEventListener('change', (e) => {
    state.mode = e.target.value;
    store.set('mode', state.mode);
    if (state.fc) {
      compute();
      renderForecast();
    }
    renderObs();
    renderRank();
  });

  $('tg-favs').addEventListener('click', () => toggle('favs'));
  $('tg-rank').addEventListener('click', () => toggle('rank'));
  $('rank-reg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-reg]');
    if (!b || b.dataset.reg === rankRegion()) return;
    state.rankReg = b.dataset.reg;
    store.set('rankReg', state.rankReg);
    loadRank();
  });
  $('rank-win').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-win]');
    if (!b) return;
    state.rankWin = b.dataset.win;
    store.set('rankWin', state.rankWin);
    renderRankControls();
    renderRank();
  });
  $('rank-list').addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#r-"]');
    if (!a) return;
    e.preventDefault();
    pickResort(a.getAttribute('href').slice(3));
  });
  for (const id of ['tabs', 'hourly-tabs']) {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (!b || !state.data) return;
      state.tab = b.dataset.tab;
      store.set('tab', state.tab);
      for (const btn of document.querySelectorAll('.tabs [data-tab]')) {
        btn.setAttribute(btn.hasAttribute('aria-pressed') ? 'aria-pressed' : 'aria-selected', String(btn.dataset.tab === state.tab));
      }
      renderHourly();
      renderDetail();
    });
  }

  $('edit-elev').addEventListener('click', () => {
    const f = $('elev-form');
    const e = elevs(state.resort);
    $('ef-top').value = e.top;
    $('ef-base').value = e.base;
    f.hidden = !f.hidden;
    if (!f.hidden) $('ef-top').focus();
  });
  $('elev-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const top = Math.round(Number($('ef-top').value));
    const base = Math.round(Number($('ef-base').value));
    if (!(top > base)) {
      $('ef-top').setCustomValidity('山頂要比山腳高');
      $('ef-top').reportValidity();
      return;
    }
    $('ef-top').setCustomValidity('');
    state.over[state.resort.id] = { top, base };
    store.set('over', state.over);
    renderHead();
    load();
  });
  $('ef-top').addEventListener('input', () => $('ef-top').setCustomValidity(''));
  $('ef-reset').addEventListener('click', () => {
    delete state.over[state.resort.id];
    store.set('over', state.over);
    renderHead();
    load();
  });

  $('cf-cancel').addEventListener('click', () => $('custom').close());
  $('custom-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const err = (m) => {
      $('cf-err').textContent = m;
      $('cf-err').hidden = false;
    };
    const ll = $('cf-ll').value.split(/[,\s，]+/).filter(Boolean).map(Number);
    const top = Math.round(Number($('cf-top').value));
    const base = Math.round(Number($('cf-base').value));
    const [lat, lon] = ll;
    if (ll.length !== 2 || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return err('座標格式像這樣：36.70, 137.82');
    if (!(top > base)) return err('山頂標高要比山腳高。');
    const r = {
      id: `x${Date.now().toString(36)}`, name: $('cf-name').value.trim().slice(0, 60), cc: '', region: '',
      lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4, top, base, lifts: 0, custom: true,
    };
    state.custom.push(r);
    store.set('custom', state.custom);
    state.favs.push(r.id);
    store.set('favs', state.favs);
    $('custom').close();
    $('custom-form').reset();
    show(r);
  });

  window.addEventListener('hashchange', () => {
    const id = location.hash.replace(/^#r-/, '');
    if (id && id !== state.resort?.id) {
      const r = getResort(id);
      if (r) {
        show(r);
        window.scrollTo({ top: 0 });
      }
    }
  });
}

// Forecasts refresh on their own: when the page comes back into view, and every
// few minutes while it stays open, once the data is older than REFRESH_MS.
function refreshIfStale() {
  if (document.visibilityState !== 'visible' || !state.data || !state.resort) return;
  if (Date.now() - state.data.fetched.getTime() > REFRESH_MS) load({ quiet: true });
  if (state.open.rank && rankingAge(rankRegion()) > 60 * 60 * 1000) loadRank({ quiet: true });
}

async function init() {
  bind();
  renderLegend();
  document.addEventListener('visibilitychange', refreshIfStale);
  setInterval(refreshIfStale, 5 * 60 * 1000);
  try {
    await loadResorts();
  } catch (err) {
    $('name').textContent = '雪場清單載入失敗';
    $('sub').textContent = err.message;
    return;
  }
  const fromHash = location.hash.startsWith('#r-') ? getResort(location.hash.slice(3)) : null;
  const r = fromHash || getResort(store.get('last', '')) || findById(DEFAULT_ID) || findByName('niseko');
  if (r) show(r);
  renderBar();
  if (state.open.rank) loadRank();
}

init();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
