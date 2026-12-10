import {
  MODELS, mainPlan, comparisonModels, fetchForecast, fetchComparison, fetchRunTimes, COMPARE_DAYS,
} from './api.js';
import {
  SLR_MODES, SLOTS, buildRows, aggregatePeriods, dailyTotals, sumWindow, modelDaily, localNow,
  addHours, addDays,
} from './snow.js';
import {
  loadResorts, findById, findByName, search, displayName, regionLabel, PRESETS,
} from './resorts.js';
import { stationsNear, stationSnow, stationLink } from './obs.js';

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
  renderCompare();
}

// ---------------------------------------------------------------- observed snow

const inJapan = (r) => r.cc === 'JP' || (!r.cc && r.lat > 24 && r.lat < 46 && r.lon > 122 && r.lon < 146);

async function loadObs({ quiet = false } = {}) {
  const r = state.resort;
  const sec = $('obs-sec');
  if (!inJapan(r)) {
    sec.hidden = true;
    return;
  }
  sec.hidden = false;
  const my = ++state.obsReq;
  if (!quiet) $('obs').innerHTML = '<p class="loading">載入觀測資料中…</p>';
  const { base } = elevs(r);
  try {
    const sts = await stationsNear(r, base, 2);
    if (my !== state.obsReq) return;
    if (!sts.length) {
      $('obs').innerHTML = '<p class="loading">40 km 內沒有測量積雪的氣象站。</p>';
      return;
    }
    const data = await Promise.all(sts.map((st) => stationSnow(st.code).then((d) => ({ st, d }), (err) => ({ st, err }))));
    if (my !== state.obsReq) return;
    $('obs').innerHTML = data.map((x) => obsCard(x, base)).join('');
  } catch (err) {
    if (my !== state.obsReq || quiet) return;
    $('obs').innerHTML = `<p class="fail">觀測資料暫時無法取得：${esc(err.message)}</p>`;
  }
}

function obsCard({ st, d, err }, base) {
  const diff = st.alt - base;
  const rel = Math.abs(diff) < 30 ? '和山腳差不多高' : `比山腳${diff > 0 ? '高' : '低'} ${Math.abs(diff)} m`;
  const head = `<header><h3>${esc(st.name)} <small>${esc(st.en)}</small></h3><p>標高 ${st.alt} m・距離 ${st.km.toFixed(1)} km・${rel}</p></header>`;
  if (err) return `<article class="ocard">${head}<p class="fail">讀取失敗：${esc(err.message)}</p></article>`;
  const n = (v) => (v == null ? '—' : String(Math.round(v)));
  const known = d.days.filter((x) => x.snow != null);
  const week = known.length ? known.reduce((a, x) => a + x.snow, 0) : null;
  const max = Math.max(10, ...known.map((x) => x.snow));
  const bars = d.days.map((x) => `<div class="ob" title="${dayLabel(x.date)}：降雪 ${n(x.snow)} cm，當天結束時積雪 ${n(x.depth)} cm"><span>${x.snow ? n(x.snow) : ''}</span><i style="height:calc((100% - 44px) * ${((x.snow ?? 0) / max).toFixed(3)})"></i><em>${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8, 10))}</em></div>`).join('');
  return `<article class="ocard">${head}
    <div class="onow">
      <div><b>${n(d.depth)}</b><small>cm</small><span>目前積雪深</span></div>
      <div><b>${n(d.s24)}</b><small>cm</small><span>過去 24 小時降雪</span></div>
      <div><b>${n(week)}</b><small>cm</small><span>前 7 天降雪合計</span></div>
    </div>
    <div class="obars">${bars}</div>
    <p class="osrc">${d.time ? `觀測時間 ${esc(d.time)}（日本時間）・` : ''}<a href="${stationLink(st.code)}" target="_blank" rel="noopener">在氣象廳網站查看</a></p>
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
  const link = (r) => `<a href="#r-${esc(r.id)}"${r.id === cur ? ' aria-current="true"' : ''}>${esc(displayName(r).main)}</a>`;
  const favs = state.favs.map(getResort).filter(Boolean);
  const presets = PRESETS.map(findById).filter((r) => r && !state.favs.includes(r.id));
  let html = '';
  if (favs.length) html += `<span class="lbl">收藏</span>${favs.map(link).join('')}`;
  html += `<span class="lbl">熱門</span>${presets.map(link).join('')}`;
  $('favs').innerHTML = html;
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

function renderDaily() {
  const { rows, now } = state.data;
  const top = dailyTotals(aggregatePeriods(rows.top, now));
  const base = new Map(dailyTotals(aggregatePeriods(rows.base, now)).map((d) => [d.date, d]));
  const max = Math.max(10, ...top.map((d) => d.snow), ...[...base.values()].map((d) => d.snow));
  const today = now.slice(0, 10);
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
}

async function init() {
  bind();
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
  const r = fromHash || getResort(store.get('last', '')) || findById(PRESETS[0]) || findByName('niseko');
  if (r) show(r);
}

init();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
