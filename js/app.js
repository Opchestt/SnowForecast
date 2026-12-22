import {
  MODELS, mainPlan, comparisonModels, fetchForecast, fetchComparison, fetchRunTimes, COMPARE_DAYS,
} from './api.js';
import {
  SLR_MODES, SLOTS, buildRows, aggregatePeriods, dailyTotals, sumWindow, modelDaily, localNow,
  addHours, addDays, reliability,
} from './snow.js';
import {
  loadResorts, allResorts, findById, findByName, search, displayName, regionLabel, DEFAULT_ID,
} from './resorts.js';
import { observe, providerFor, SOURCES } from './obs.js';
import {
  REGIONS, WINDOWS, regionOf, fetchRanking, ranked, rankingAge,
} from './rank.js';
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
  plan: [],
  runs: {},
  mode: store.get('mode', 'auto'),
  tab: store.get('tab', 'top'),
  favs: store.get('favs', []),
  over: store.get('over', {}),
  custom: store.get('custom', []),
  fc: null,
  cmp: null,
  data: null,
  req: 0,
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
  store.set('last', r.id);
  const hash = `#r-${r.id}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  state.plan = mainPlan(r.cc);
  state.runs = {};
  document.title = `${displayName(r).main}｜粉雪預報`;
  renderHead();
  renderControls();
  renderFavs();
  // The ranking follows the resort's region unless a region was picked by hand.
  if (state.open.rank && state.rank && rankRegion() !== state.rank.key) loadRank();
  await load();
}

async function load({ quiet = false } = {}) {
  const r = state.resort;
  const my = ++state.req;
  const e = elevs(r);
  fetchRunTimes(state.plan.map((p) => p.id)).then((runs) => {
    if (my !== state.req) return;
    state.runs = runs;
    renderPlan();
  });
  if (!quiet) showLoading(e);
  loadObs({ quiet });
  // Settle now so a failure here is never an unhandled rejection while the main request runs.
  const cmpReq = fetchComparison(r, [e.top, e.base], comparisonModels(r.cc))
    .then((data) => ({ data }), (error) => ({ error }));
  try {
    const fc = await fetchForecast(r, [e.top, e.mid, e.base], state.plan);
    if (my !== state.req) return;
    state.fc = { ...fc, fetched: new Date() };
    compute();
    renderForecast();
  } catch (err) {
    if (my !== state.req) return;
    if (quiet && state.data) return; // keep showing the last good forecast
    renderFail(err);
  }
  const { data, error } = await cmpReq;
  if (my !== state.req) return;
  if (error) {
    if (!(quiet && state.cmp)) $('compare').innerHTML = `<p class="fail">模型比較載入失敗：${esc(error.message)}</p>`;
    return;
  }
  state.cmp = data;
  if (state.data) renderDaily(); // now the days can say how reliable they are
  renderCompare();
}

// ---------------------------------------------------------------- observed snow

async function loadObs({ quiet = false } = {}) {
  const r = state.resort;
  const sec = $('obs-sec');
  const src = SOURCES[providerFor(r)];
  if (!src) {
    sec.hidden = true;
    return;
  }
  sec.hidden = false;
  $('obs-title').textContent = `${src.title}・前 7 天`;
  $('obs-note').textContent = src.note;
  const my = ++state.obsReq;
  if (!quiet) $('obs').innerHTML = '<p class="loading">載入觀測資料中…</p>';
  const e = elevs(r);
  try {
    const cards = await observe(r, e);
    if (my !== state.obsReq) return;
    $('obs').innerHTML = cards?.length
      ? cards.map((c) => obsCard(c, e)).join('')
      : '<p class="loading">40 km 內沒有找到有積雪資料的觀測站。</p>';
  } catch (err) {
    if (my !== state.obsReq || quiet) return;
    $('obs').innerHTML = `<p class="fail">觀測資料暫時無法取得：${esc(err.message)}</p>`;
  }
}

function obsCard(c, e) {
  const { st } = c;
  let rel;
  if (st.alt < e.base - 30) rel = `比山腳低 ${e.base - st.alt} m`;
  else if (st.alt > e.top + 30) rel = `比山頂高 ${st.alt - e.top} m`;
  else rel = '在滑雪區的標高範圍內';
  const head = `<header><h3>${esc(st.name)}${st.en ? ` <small>${esc(st.en)}</small>` : ''}</h3><p>標高 ${st.alt} m・距離 ${st.km.toFixed(1)} km・${rel}</p></header>`;
  if (c.err) return `<article class="ocard">${head}<p class="fail">讀取失敗：${esc(c.err.message)}</p></article>`;
  const n = (v, signed) => (v == null ? '—' : `${signed && Math.round(v) > 0 ? '+' : ''}${Math.round(v)}`);
  const max = Math.max(10, ...c.days.map((x) => x.v ?? 0));
  const bars = c.days.map((x) => `<div class="ob" title="${dayLabel(x.date)}：${esc(c.barLabel)} ${n(x.v)} cm${x.depth != null ? `，當天結束時積雪 ${n(x.depth)} cm` : ''}"><span>${x.v != null && Math.round(x.v) > 0 ? n(x.v) : ''}</span><i style="height:calc((100% - 44px) * ${((x.v ?? 0) / max).toFixed(3)})"></i><em>${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8, 10))}</em></div>`).join('');
  return `<article class="ocard">${head}
    <div class="onow">${c.metrics.map((m) => `<div><b>${n(m.value, m.signed)}</b><small>cm</small><span>${esc(m.label)}</span></div>`).join('')}</div>
    <p class="olbl">${esc(c.barLabel)}</p>
    <div class="obars">${bars}</div>
    <p class="osrc">${c.time ? `${esc(c.time)}・` : ''}<a href="${esc(c.link)}" target="_blank" rel="noopener">查看原始資料</a></p>
  </article>`;
}

function showLoading(e) {
  state.fc = null;
  state.cmp = null;
  state.data = null;
  renderPlan();
  renderNote();
  $('board').innerHTML = ['top', 'base'].map((k) => `<article class="card skeleton"><h3>${ROLE[k]} <span>${e[k]} m</span></h3><div class="big"><b>–</b><small>cm</small></div><p class="big-lbl">載入預報中…</p></article>`).join('');
  $('powder').hidden = true;
  $('daily').innerHTML = '<p class="loading">載入中…</p>';
  $('detail').innerHTML = '<p class="loading" style="padding:20px">載入中…</p>';
  $('compare').innerHTML = '<p class="loading">載入各模型資料中…</p>';
}

function compute() {
  const { surf, upper } = state.fc;
  const e = elevs(state.resort);
  const roles = ['top', 'mid', 'base'];
  const baseTemps = surf[2].hourly.temperature_2m;
  const rows = {};
  roles.forEach((role, k) => {
    rows[role] = buildRows({
      surf: surf[k].hourly, upper: upper?.hourly || null, elev: e[role], role,
      mode: state.mode, baseElev: e.base, baseTemps,
    });
  });
  const now = localNow(surf[0].utc_offset_seconds);
  let end = null;
  for (let i = rows.top.length - 1; i >= 0; i--) {
    if (rows.top[i].p != null) {
      end = rows.top[i].time;
      break;
    }
  }
  state.data = { rows, now, end, fetched: state.fc.fetched, offset: surf[0].utc_offset_seconds };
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

/** A Unix time as "12/10 12時" in the resort's time zone. */
function runLabel(unix) {
  const off = state.data?.offset ?? -new Date().getTimezoneOffset() * 60;
  const t = new Date((unix + off) * 1000).toISOString();
  return `${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))} ${Number(t.slice(11, 13))}時`;
}

function renderPlan() {
  const d = state.data;
  $('plan').innerHTML = state.plan.map((p) => {
    const m = MODELS[p.id];
    const bits = [m.res];
    if (d) {
      const last = d.rows.top.filter((x) => x.src === p.id && x.time > d.now).pop();
      bits.push(last ? `至 ${timeLabel(last.time)}` : '這次沒有資料');
    }
    const run = state.runs[p.id];
    if (run?.init) bits.push(`${runLabel(run.init)} 起報`);
    return `<div class="step"><b>${esc(m.name)}</b><span>${bits.join('・')}</span></div>`;
  }).join('<span class="arr" aria-hidden="true">→</span>');
}

function renderNote() {
  const d = state.data;
  const parts = [];
  if (state.plan.length === 1) parts.push(MODELS[state.plan[0].id].note);
  else parts.push('MSM 每 3 小時、ECMWF 每 6 小時出新的一輪');
  if (d) parts.push(`資料取得於 ${d.fetched.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}，頁面開著時每 30 分鐘自動更新`);
  $('model-note').textContent = `${parts.join('；')}。`;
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
  $('rank-note').textContent = `${reg.name}纜車數最多的 ${rk.items.length} 個雪場，山頂標高的新雪量，用 ${reg.modelName} 的預報計算`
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
  $('daily').innerHTML = '';
  $('detail').innerHTML = '';
  $('retry').addEventListener('click', load);
}

function renderForecast() {
  renderPlan();
  renderNote();
  renderBoard();
  renderDaily();
  renderTabs();
  renderDetail();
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
  if (incomplete && end) html += `<p class="note" style="grid-column:1/-1;color:#fff;opacity:.8;margin:0">＊ 此模型只預報到 ${timeLabel(end)}，總量只算到那時。</p>`;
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

/**
 * How far to trust each day of the daily chart: Map of date → reliability().
 * Empty until the other models have loaded.
 */
function dayTrust(top, base) {
  const out = new Map();
  const cmp = state.cmp;
  if (!cmp || cmp.length < 2) return out;
  const { now } = state.data;
  const models = comparisonModels(state.resort.cc).map((m) => ({
    m, top: modelDaily(cmp[0].hourly, m, state.mode, now), base: modelDaily(cmp[1].hourly, m, state.mode, now),
  }));
  top.forEach((d, lead) => {
    const hours = Object.values(d.srcN).reduce((a, b) => a + b, 0);
    const others = models
      // A model that supplied half the day or more would only be agreeing with itself.
      .filter(({ m, top: t }) => t.get(d.date)?.n && !t.get(d.date).missing && !((d.srcN[m] || 0) >= hours / 2))
      .map((x) => ({ top: x.top.get(d.date).snow, base: x.base.get(d.date)?.snow ?? 0 }));
    const r = reliability({ top: d.snow, base: base.get(d.date)?.snow ?? 0 }, others, lead);
    if (r) out.set(d.date, r);
  });
  return out;
}

function trustTag(r) {
  if (!r) return '';
  const why = r.agree == null ? '一週以後的預報變動很大' : `其他 ${r.n} 個模型中，${r.agree} 個和這個數字接近`;
  return `<span class="${r.level}" title="${why}">可靠度${TRUST[r.level]}</span>`;
}

function renderDaily() {
  const { rows, now } = state.data;
  const top = dailyTotals(aggregatePeriods(rows.top, now));
  const base = new Map(dailyTotals(aggregatePeriods(rows.base, now)).map((d) => [d.date, d]));
  const max = Math.max(10, ...top.map((d) => d.snow), ...[...base.values()].map((d) => d.snow));
  const today = now.slice(0, 10);
  const trust = dayTrust(top, base);
  const bar = (cls, v) => `<div class="bar ${cls}"><span>${v >= 0.5 ? Math.round(v) : ''}</span><i style="height:calc((100% - 22px) * ${(v / max).toFixed(3)})"></i></div>`;
  $('daily').innerHTML = top.map((d, idx) => {
    const b = base.get(d.date) || { snow: 0, rain: 0 };
    const wd = weekday(d.date);
    const cls = ['day', wd === 0 || wd === 6 ? 'we' : '', d.missing ? 'partial' : '', idx >= 7 ? 'far' : ''].filter(Boolean).join(' ');
    const label = d.date === today ? '今天' : d.date === addDays(today, 1) ? '明天' : `週${WEEK[wd]}`;
    return `<div class="${cls}" title="${dayLabel(d.date)} 山頂 ${cm(d.snow)} cm、山腳 ${cm(b.snow)} cm${d.missing ? '（只有部分時段資料）' : ''}">
      <div class="bars">${bar('t', d.snow)}${bar('b', b.snow)}</div>
      <div class="d">${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}</div>
      <div class="w">${label}</div>
      <div class="trust">${trustTag(trust.get(d.date))}</div>
      <div class="wet">${b.rain >= 1 ? `雨 ${Math.round(b.rain)}` : ''}</div>
    </div>`;
  }).join('') || '<p class="loading">沒有資料。</p>';
}

function renderTabs() {
  const e = elevs(state.resort);
  $('tabs').innerHTML = ['top', 'mid', 'base'].map((k) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === state.tab}">${ROLE[k]} ${e[k]} m</button>`).join('');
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
      ${state.plan.length > 1 ? row('模型', (p, i) => td(p, i, 'src', esc(MODELS[p.src]?.short ?? ''))) : ''}
      ${row('天氣', (p, i) => td(p, i, 'ic', `<svg role="img" aria-label="${ICON_LABEL[p.icon]}"><use href="#i-${p.icon}"/></svg>`, ICON_LABEL[p.icon]))}
      ${row('新雪 cm', (p, i) => td(p, i, `sn ${snowLevel(p.snow)}`, snowCell(p.snow), p.missing ? `只有 ${p.n} 小時資料` : ''))}
      ${row('降雨 mm', (p, i) => td(p, i, 'rn', p.rain >= 0.3 ? (p.rain < 1 ? '<1' : Math.round(p.rain)) : ''))}
      ${row('最高 °C', (p, i) => td(p, i, '', temp(p.tMax)))}
      ${row('最低 °C', (p, i) => td(p, i, '', temp(p.tMin)))}
      ${row('風 m/s', (p, i) => td(p, i, '', p.wsMax == null ? '' : `<span class="wind${p.wsMax >= 15 ? ' hi' : ''}">${p.wd == null ? '' : `<svg style="transform:rotate(${Math.round(p.wd)}deg)" aria-hidden="true"><use href="#i-arrow"/></svg>`}${Math.round(p.wsMax)}</span>`,
    `${dirName(p.wd)}風 ${Math.round(p.wsMax)} m/s${p.gustMax ? `，陣風 ${Math.round(p.gustMax)} m/s` : ''}`))}
      ${row('凍結高度 m', (p, i) => td(p, i, 'fl', p.fl == null ? '' : String(Math.round(p.fl / 50) * 50)))}
      ${row('雲量 %', (p, i) => td(p, i, 'cc', p.cloud == null ? '' : String(Math.round(p.cloud))))}
    </tbody></table>`;
}

function renderCompare() {
  const cmp = state.cmp;
  if (!cmp || cmp.length < 2) return;
  const models = comparisonModels(state.resort.cc);
  const now = localNow(cmp[0].utc_offset_seconds);
  const today = now.slice(0, 10);
  const days = Array.from({ length: COMPARE_DAYS }, (_, i) => addDays(today, i));
  const table = models.map((m) => ({
    m,
    top: modelDaily(cmp[0].hourly, m, state.mode, now),
    base: modelDaily(cmp[1].hourly, m, state.mode, now),
  }));
  const cell = (t, b) => {
    if (!t || t.n === 0) return '<td class="na">—</td>';
    const part = t.missing > 0;
    return `<td${part ? ` title="只有 ${t.n} 小時資料" style="opacity:.6"` : ''}><b>${cm(t.snow)}</b> <span>/ ${cm(b?.snow ?? 0)}</span></td>`;
  };
  const totals = (tbl) => {
    let t = 0;
    let b = 0;
    let n = 0;
    for (const d of days) {
      const x = tbl.top.get(d);
      if (x && x.n) {
        t += x.snow;
        b += tbl.base.get(d)?.snow ?? 0;
        if (!x.missing) n++;
      }
    }
    return { t, b, n };
  };
  const rowsHtml = table.map((tbl) => {
    const info = MODELS[tbl.m];
    const tot = totals(tbl);
    const hl = state.plan.some((p) => p.id === tbl.m) ? ' class="hl"' : '';
    return `<tr${hl}><th class="m" scope="row">${esc(info.name)}<small>${info.res}</small></th>
      ${days.map((d) => cell(tbl.top.get(d), tbl.base.get(d))).join('')}
      <td class="tot"><b>${cm(tot.t)}</b> <span>/ ${cm(tot.b)}</span>${tot.n < days.length ? `<br><span>（約 ${Math.max(1, tot.n)} 天）</span>` : ''}</td></tr>`;
  }).join('');
  const avg = days.map((d) => {
    const ok = table.filter((tbl) => {
      const x = tbl.top.get(d);
      return x && x.n && !x.missing;
    });
    if (!ok.length) return '<td class="na">—</td>';
    const t = ok.reduce((s, tbl) => s + tbl.top.get(d).snow, 0) / ok.length;
    const b = ok.reduce((s, tbl) => s + (tbl.base.get(d)?.snow ?? 0), 0) / ok.length;
    return `<td><b>${cm(t)}</b> <span>/ ${cm(b)}</span></td>`;
  }).join('');
  $('compare').innerHTML = `<table class="cmp">
    <thead><tr><th class="m">模型</th>${days.map((d, i) => `<th>${i === 0 ? '今天' : dayLabel(d)}</th>`).join('')}<th>${days.length} 天合計</th></tr></thead>
    <tbody>${rowsHtml}<tr class="avg"><th class="m" scope="row">平均<small>資料完整的模型</small></th>${avg}<td class="tot"></td></tr></tbody>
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
    if (state.cmp) renderCompare();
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
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    state.tab = b.dataset.tab;
    store.set('tab', state.tab);
    renderTabs();
    if (state.data) renderDetail();
  });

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
