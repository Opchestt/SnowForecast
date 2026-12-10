// Resort list (from OpenSkiMap) and search that understands 中文 / 日本語 / English.

const JP_PREF = {
  Hokkaido: '北海道', Aomori: '青森', Iwate: '岩手', Miyagi: '宮城', Akita: '秋田', Yamagata: '山形',
  Fukushima: '福島', Ibaraki: '茨城', Tochigi: '栃木', Gunma: '群馬', Saitama: '埼玉', Chiba: '千葉',
  Tokyo: '東京', Kanagawa: '神奈川', Niigata: '新潟', Toyama: '富山', Ishikawa: '石川', Fukui: '福井',
  Yamanashi: '山梨', Nagano: '長野', Gifu: '岐阜', Shizuoka: '靜岡', Aichi: '愛知', Mie: '三重',
  Shiga: '滋賀', Kyoto: '京都', Osaka: '大阪', Hyogo: '兵庫', Nara: '奈良', Wakayama: '和歌山',
  Tottori: '鳥取', Shimane: '島根', Okayama: '岡山', Hiroshima: '廣島', Yamaguchi: '山口',
  Tokushima: '德島', Kagawa: '香川', Ehime: '愛媛', Kochi: '高知', Fukuoka: '福岡', Saga: '佐賀',
  Nagasaki: '長崎', Kumamoto: '熊本', Oita: '大分', Miyazaki: '宮崎', Kagoshima: '鹿兒島',
};

const COUNTRY = {
  JP: '日本', KR: '韓國', CN: '中國', TW: '台灣', US: '美國', CA: '加拿大', CH: '瑞士', AT: '奧地利',
  FR: '法國', IT: '義大利', DE: '德國', NO: '挪威', SE: '瑞典', FI: '芬蘭', NZ: '紐西蘭', AU: '澳洲',
  CZ: '捷克', PL: '波蘭', SK: '斯洛伐克', ES: '西班牙', AD: '安道爾', SI: '斯洛維尼亞', CL: '智利',
  AR: '阿根廷', GB: '英國', RU: '俄羅斯', GE: '喬治亞', TR: '土耳其', BG: '保加利亞', RO: '羅馬尼亞',
  KZ: '哈薩克', KG: '吉爾吉斯', IR: '伊朗', LB: '黎巴嫩', IS: '冰島', IN: '印度', GR: '希臘',
};

// Chinese names people type → text found in the OpenSkiMap names.
const ALIASES = [
  ['二世谷', 'niseko'], ['新雪谷', 'niseko'], ['留壽都', 'rusutsu'], ['留寿都', 'rusutsu'],
  ['喜樂樂', 'kiroro'], ['喜乐乐', 'kiroro'], ['星野', 'tomamu'], ['手稻', 'teine'], ['手稲', 'teine'],
  ['神樂', 'kagura'], ['神乐', 'kagura'], ['龍平', 'yongpyong'], ['龙平', 'yongpyong'],
  ['惠斯勒', 'whistler'], ['威斯勒', 'whistler'], ['采爾馬特', 'zermatt'], ['策馬特', 'zermatt'],
  ['霞慕尼', 'chamonix'], ['夏慕尼', 'chamonix'], ['崇禮', 'chongli'], ['崇礼', 'chongli'],
  ['萬龍', '万龙'], ['太舞', 'thaiwoo'], ['鳳凰', 'phoenix'], ['高鮮', 'high1'], ['high 1', 'high1'],
];

// Traditional / simplified Chinese → Japanese kanji forms used in resort names.
const CHARS = {
  澤: '沢', 泽: '沢', 藏: '蔵', 溫: '温', 國: '国', 际: '際', 嶽: '岳', 龍: '竜', 龙: '竜', 黑: '黒',
  廣: '広', 广: '広', 濱: '浜', 滨: '浜', 檜: '桧', 來: '来', 萬: '万', 榮: '栄', 荣: '栄', 鹽: '塩',
  盐: '塩', 氣: '気', 气: '気', 發: '発', 发: '発', 樂: '楽', 乐: '楽', 圓: '円', 圆: '円', 兩: '両',
  两: '両', 會: '会', 關: '関', 关: '関', 縣: '県', 县: '県', 豐: '豊', 丰: '豊', 櫻: '桜', 樱: '桜',
  鄉: '郷', 乡: '郷', 戶: '戸', 户: '戸', 稻: '稲', 輕: '軽', 轻: '軽', 鐵: '鉄', 铁: '鉄', 靜: '静',
  驛: '駅', 驿: '駅', 场: '場', 嶋: '島', 岛: '島', 繩: '縄', 邊: '辺', 边: '辺', 畫: '画', 鬥: '闘',
  齋: '斎', 莊: '荘', 寶: '宝', 學: '学', 峯: '峰', 狮: '獅', 叶: '葉', 鹫: '鷲', 驹: '駒', 桥: '橋',
  灣: '湾', 浊: '濁', 盘: '盤', 隱: '隠', 隐: '隠', 桦: '樺', 貓: '猫', 乘: '乗', 觀: '観', 观: '観',
  燒: '焼', 烧: '焼', 橫: '横', 奧: '奥', 瀨: '瀬', 濑: '瀬', 聯: '連', 联: '連', 壽: '寿',
};

const GENERIC = /(滑雪場|滑雪场|滑雪度假村|度假村|渡假村|雪場|雪场|スキー場|スキーリゾート|ski\s*resort|ski\s*area|resort)/gi;

export function norm(s) {
  let out = s.normalize('NFKC').toLowerCase();
  out = out.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)); // hiragana → katakana
  out = [...out].map((c) => CHARS[c] || c).join('');
  return out.replace(/[\s\-・·'’.,，、]+/g, '');
}

// 中文名稱 for well-known resorts, keyed by OpenSkiMap id (first 8 hex digits).
const ZH = {
  '7467b4b9': '二世谷聯合', '3121a78b': '二世谷 Moiwa', '24ee5141': '留壽都', dc149ee3: '喜樂樂',
  e1974296: '富良野', '081b92dc': '星野 Tomamu', '330b1f0a': '札幌手稻', '66f718e6': '札幌國際',
  '0e314e14': '神威 Kamui', a73e229e: '十勝 Sahoro', '071cfb85': '白馬八方尾根', c841118d: '白馬五龍',
  '9e9a84ef': '白馬乘鞍', '18cba912': '白馬岩岳', '6d8c8a9a': '白馬 47', b602362c: '白馬 Cortina',
  '0cbcc6a3': '栂池高原', e2843e4c: '野澤溫泉', f80221da: '妙高杉之原', b6c53829: '赤倉溫泉',
  b52fb4c5: '赤倉觀光', '70117d57': '池之平溫泉', '5426b573': '苗場', '9be8e301': '神樂 Kagura',
  '7a288434': 'GALA 湯澤', e0debe67: '湯澤高原', b9b1aa3f: '石打丸山', '0758851e': '舞子',
  '97d7791e': '上越國際', '95a6c105': '岩原', '7cfdd8cc': '藏王溫泉', a1014f93: '安比高原',
  '31b4287d': '雫石', e8cdffc4: '星野 貓魔', b2a727fb: 'Grandeco', '9e366605': '會津高原 Takatsue',
  '30e931ea': '志賀高原 橫手山', '302846b0': '奧志賀高原', '894ab14e': '志賀高原 燒額山',
  b7e060a1: '斑尾高原', '226326fa': '龍王 Ski Park', ddb30131: '戶隱', '3db580dd': '尾瀨岩鞍',
  a734ac0e: '丸沼高原', c0c5a365: '川場', cdc71ede: '萬座溫泉', '3c0111a3': '草津溫泉',
  '784197e3': '輕井澤王子', '4ee3f352': '高鷲 Snow Park', '37743c0e': 'Dynaland',
  a41ce043: '龍平度假村', '16ab0da9': 'High1', '06a4e252': '大明維瓦爾第', debb6bca: '鳳凰平昌',
  '8ab5beec': '阿爾卑西亞', d57ce3df: '昆池岩',
};

/** Name to show: 中文 first when known, then the original names. */
export function displayName(r) {
  const parts = r.name.split(/,\s*/);
  const zh = ZH[r.id];
  if (zh) return { main: zh, alt: parts.join(' · ') };
  return { main: parts[0], alt: parts.slice(1).join(' · ') };
}

export function regionLabel(r) {
  if (r.cc === 'JP') {
    const key = (r.region || '').replace(/ Prefecture$/, '');
    return `${JP_PREF[key] || key}・日本`;
  }
  const c = COUNTRY[r.cc] || r.cc;
  return r.region ? `${r.region}・${c}` : c;
}

let list = null;

export async function loadResorts() {
  if (list) return list;
  const res = await fetch('data/resorts.json');
  const rows = await res.json();
  list = rows.map(([id, name, cc, region, lat, lon, base, top, lifts]) => ({
    id, name, cc, region, lat, lon, base, top, lifts, key: norm(`${ZH[id] || ''}${name}`),
  }));
  return list;
}

export function findById(id) {
  return list?.find((r) => r.id === id) || null;
}

export function findByName(text) {
  const k = norm(text);
  return list?.find((r) => r.key.includes(k)) || null;
}

export function search(query, limit = 30) {
  if (!list) return [];
  let q = query.normalize('NFKC').toLowerCase();
  for (const [from, to] of ALIASES) q = q.split(from).join(` ${to} `);
  const stripped = q.replace(GENERIC, ' ');
  if (stripped.trim()) q = stripped;
  const tokens = q.split(/\s+/).map(norm).filter(Boolean);
  if (!tokens.length) return [];
  const hits = [];
  for (const r of list) {
    if (!tokens.every((t) => r.key.includes(t))) continue;
    const starts = r.key.startsWith(tokens[0]) ? 1 : 0;
    hits.push({ r, score: starts * 100 + Math.min(r.lifts, 40) + (r.cc === 'JP' ? 8 : 0) + (r.top - r.base) / 200 });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map((h) => h.r);
}

// Quick picks shown before anything is saved as a favourite.
export const PRESETS = ['7467b4b9', '24ee5141', 'dc149ee3', 'e1974296', '081b92dc', '071cfb85', 'c841118d',
  'e2843e4c', 'f80221da', '9be8e301', '7cfdd8cc', 'a1014f93'];
