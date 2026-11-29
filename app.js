'use strict';

/* ============================================================
   家族時計(v3)
   ・時刻、昼夜マーク、気温・風速
   ・次の平日の祝日(日本・アメリカ)、イベントカウントダウン
   ・電話しやすい時間帯(平日 / 土日祝日別)
   ・表示モード(ブライト / ダーク)、都市の変更(日本・アメリカの都市のみ)
   ・予定データは扱いません
   ・気温と都市検索は Open-Meteo(無料・登録不要)から、あなたのスマホが直接取得します
   ============================================================ */

const KEYS = ['us', 'jp'];
const COUNTRY = {
  us: { label: 'アメリカ', side: 'アメリカ側', code: 'US' },
  jp: { label: '日本',     side: '日本側',     code: 'JP' }
};

// 初期の都市(設定で変更できます)
const DEFAULT_PLACES = {
  us: { name: 'ピッツバーグ', admin: 'ペンシルベニア州', tz: 'America/New_York', lat: 40.4406, lon: -79.9959 },
  jp: { name: '姫路',         admin: '兵庫県',           tz: 'Asia/Tokyo',       lat: 34.8151, lon: 134.6853 }
};

// 現在の都市(設定で変わるので、書き換え可能にしてある)
const PLACES = {
  us: Object.assign({}, DEFAULT_PLACES.us),
  jp: Object.assign({}, DEFAULT_PLACES.jp)
};
function setPlace(key, place) { PLACES[key] = Object.assign({}, place); }

// Work = 平日、Off = 土日祝日。時間は「時」(開始は0〜23、終了は1〜24)
const DEFAULT_SETTINGS = {
  usWorkStart: 7, usWorkEnd: 22, usOffStart: 7, usOffEnd: 22,
  jpWorkStart: 7, jpWorkEnd: 22, jpOffStart: 7, jpOffEnd: 22
};
const STEP_MS = 15 * 60 * 1000;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/* ---------- 時刻まわりの計算(画面に依存しない部分) ---------- */

const formatterCache = new Map();
function getFormatter(tz) {
  if (!formatterCache.has(tz)) {
    formatterCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }));
  }
  return formatterCache.get(tz);
}

// 指定の地域での 年・月・日・時・分・秒 を返す
function getParts(date, tz) {
  const o = {};
  for (const p of getFormatter(tz).formatToParts(date)) {
    if (p.type !== 'literal') o[p.type] = parseInt(p.value, 10);
  }
  o.hour = o.hour % 24;
  return o;
}

// UTC からのずれ(分)。夏時間・冬時間も自動で反映される
function tzOffsetMin(date, tz) {
  const p = getParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

// start〜end の範囲に h が入るか(例: 22〜6 のように日をまたぐ指定にも対応)
function inRange(h, start, end) {
  return start <= end ? (h >= start && h < end) : (h >= start || h < end);
}

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => y + '-' + pad2(m) + '-' + pad2(d);
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/* ---------- 祝日の計算 ---------- */

// 月の第 n 回目の曜日(weekday: 0=日〜6=土)の「日」を返す
function nthWeekday(y, m, weekday, n) {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

// 月の最終の曜日の「日」を返す
function lastWeekday(y, m, weekday) {
  const last = new Date(Date.UTC(y, m, 0));
  return last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7);
}

// 復活祭(イースター)の日曜日(グレゴリオ暦)
function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

// 日付(UTC基準)に n 日足して、年・月・日を返す
function addDays(y, m, d, n) {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

// アメリカ: 次の9日のみを休日として扱う(振替の日は設けない)
function usHolidays(y) {
  const map = new Map();
  const add = (m, d, name) => map.set(ymd(y, m, d), name);
  add(1, 1, 'ニューイヤーズデー');
  const e = easterSunday(y);
  const gf = addDays(y, e.month, e.day, -2);
  add(gf.month, gf.day, '聖金曜日(グッドフライデー)');
  add(5, lastWeekday(y, 5, 1), 'メモリアルデー');
  add(7, 4, '独立記念日');
  add(9, nthWeekday(y, 9, 1, 1), 'レイバーデー');
  const tg = nthWeekday(y, 11, 4, 4);
  add(11, tg, '感謝祭');
  add(11, tg + 1, '感謝祭の翌日');
  add(12, 24, 'クリスマスイブ');
  add(12, 25, 'クリスマス');
  return map;
}

// 日本: 国民の祝日(2022年以降の制度で計算。春分・秋分は1980〜2099年の近似式)
function japanHolidays(y) {
  const map = new Map();
  const add = (m, d, name) => map.set(ymd(y, m, d), name);
  const k = y - 1980;
  const spring = Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4));
  const autumn = Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4));

  add(1, 1, '元日');
  add(1, nthWeekday(y, 1, 1, 2), '成人の日');
  add(2, 11, '建国記念の日');
  add(2, 23, '天皇誕生日');
  add(3, spring, '春分の日');
  add(4, 29, '昭和の日');
  add(5, 3, '憲法記念日');
  add(5, 4, 'みどりの日');
  add(5, 5, 'こどもの日');
  add(7, nthWeekday(y, 7, 1, 3), '海の日');
  add(8, 11, '山の日');
  add(9, nthWeekday(y, 9, 1, 3), '敬老の日');
  add(9, autumn, '秋分の日');
  add(10, nthWeekday(y, 10, 1, 2), 'スポーツの日');
  add(11, 3, '文化の日');
  add(11, 23, '勤労感謝の日');

  const base = new Map(map);
  const dow = (yy, mm, dd) => new Date(Date.UTC(yy, mm - 1, dd)).getUTCDay();

  // 国民の休日: 前日と翌日が祝日で、日曜でも祝日でもない日
  for (let t = Date.UTC(y, 0, 1); t <= Date.UTC(y, 11, 31); t += 86400000) {
    const c = new Date(t);
    const cy = c.getUTCFullYear(), cm = c.getUTCMonth() + 1, cd = c.getUTCDate();
    const key = ymd(cy, cm, cd);
    if (map.has(key) || c.getUTCDay() === 0) continue;
    const p = addDays(cy, cm, cd, -1);
    const n = addDays(cy, cm, cd, 1);
    if (base.has(ymd(p.year, p.month, p.day)) && base.has(ymd(n.year, n.month, n.day))) {
      map.set(key, '国民の休日');
    }
  }

  // 振替休日: 祝日が日曜なら、その後の最初の「祝日でない日」
  const sundays = [...base.keys()].sort().filter((key) => {
    const [yy, mm, dd] = key.split('-').map(Number);
    return dow(yy, mm, dd) === 0;
  });
  for (const key of sundays) {
    const [yy, mm, dd] = key.split('-').map(Number);
    let n = 1;
    let t = addDays(yy, mm, dd, n);
    while (map.has(ymd(t.year, t.month, t.day))) { n++; t = addDays(yy, mm, dd, n); }
    map.set(ymd(t.year, t.month, t.day), '振替休日');
  }
  return map;
}

const holidayCache = { us: new Map(), jp: new Map() };
function getHolidays(key, year) {
  const cache = holidayCache[key];
  if (!cache.has(year)) cache.set(year, key === 'us' ? usHolidays(year) : japanHolidays(year));
  return cache.get(year);
}

// その地域のカレンダー上での、その日の種別(平日 / 土日祝日)
function dayInfoFromParts(key, p) {
  const name = getHolidays(key, p.year).get(ymd(p.year, p.month, p.day));
  const wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  if (name) return { off: true, short: '休日', text: '祝日: ' + name };
  if (wd === 0) return { off: true, short: '休日', text: '休日(日曜)' };
  if (wd === 6) return { off: true, short: '休日', text: '休日(土曜)' };
  return { off: false, short: '平日', text: '平日' };
}

function dayInfo(key, date) {
  return dayInfoFromParts(key, getParts(date, PLACES[key].tz));
}

// 今日以降で、最初に来る「平日(月〜金)にあたる祝日」
function nextWeekdayHoliday(key, now) {
  const p = getParts(now, PLACES[key].tz);
  const startUtc = Date.UTC(p.year, p.month - 1, p.day);
  for (let i = 0; i <= 800; i++) {
    const t = new Date(startUtc + i * 86400000);
    const wd = t.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate();
    const name = getHolidays(key, y).get(ymd(y, m, d));
    if (name) return { year: y, month: m, day: d, wd, name, daysLeft: i };
  }
  return null;
}

function hoursFor(key, info, s) {
  const kind = info.off ? 'Off' : 'Work';
  return { start: s[key + kind + 'Start'], end: s[key + kind + 'End'] };
}

function regionOk(key, date, s) {
  const p = getParts(date, PLACES[key].tz);
  const r = hoursFor(key, dayInfoFromParts(key, p), s);
  return inRange(p.hour + p.minute / 60, r.start, r.end);
}

function isGoodTime(date, s) {
  return regionOk('us', date, s) && regionOk('jp', date, s);
}

// 今が電話しやすいか、その時間帯の開始・終了(または次の開始・終了)を探す
function findWindow(now, s) {
  const t0 = Math.floor(now.getTime() / STEP_MS) * STEP_MS;
  const LIMIT = 192; // 15分 x 192 = 48時間先まで探す
  const result = { nowGood: isGoodTime(now, s), start: null, end: null };

  if (result.nowGood) {
    for (let i = 1, t = t0 + STEP_MS; i <= LIMIT; i++, t += STEP_MS) {
      if (!isGoodTime(new Date(t), s)) { result.end = new Date(t); break; }
    }
    for (let i = 0, t = t0; i <= LIMIT; i++, t -= STEP_MS) {
      if (!isGoodTime(new Date(t - STEP_MS), s)) { result.start = new Date(t); break; }
    }
  } else {
    for (let i = 1, t = t0 + STEP_MS; i <= LIMIT; i++, t += STEP_MS) {
      if (isGoodTime(new Date(t), s)) {
        result.start = new Date(t);
        for (let j = 1, e = t + STEP_MS; j <= LIMIT; j++, e += STEP_MS) {
          if (!isGoodTime(new Date(e), s)) { result.end = new Date(e); break; }
        }
        break;
      }
    }
  }
  return result;
}

function fmtHM(date, tz) {
  const p = getParts(date, tz);
  return pad2(p.hour) + ':' + pad2(p.minute);
}

// now を基準に、その地域で何日ずれているか(0=今日, 1=明日, -1=昨日)
function dayDiff(date, now, tz) {
  const a = getParts(date, tz);
  const b = getParts(now, tz);
  return Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86400000);
}

function dayWord(d) {
  if (d === 0) return '';
  if (d === 1) return '明日 ';
  if (d === -1) return '昨日 ';
  return (d > 0 ? d + '日後 ' : Math.abs(d) + '日前 ');
}

function fmtWithDay(date, now, tz) {
  return dayWord(dayDiff(date, now, tz)) + fmtHM(date, tz);
}

/* ---------- 昼夜(太陽の高さから計算。通信不要) ---------- */

function solarPosition(date, lat, lon) {
  const rad = Math.PI / 180;
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0; // J2000 からの日数
  const L = ((280.460 + 0.9856474 * n) % 360 + 360) % 360;
  const g = (((357.528 + 0.9856003 * n) % 360 + 360) % 360) * rad;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const gmstDeg = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24 * 15;
  let ha = (gmstDeg + lon) * rad - ra;
  ha = Math.atan2(Math.sin(ha), Math.cos(ha)); // -π〜π にそろえる(負=正午前)
  const la = lat * rad;
  const elev = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)) / rad;
  return { elev, ha };
}

function sunState(date, lat, lon) {
  const s = solarPosition(date, lat, lon);
  if (s.elev > -0.833) return { kind: 'day',   short: '昼', label: '昼' };
  if (s.elev > -6)     return s.ha < 0
    ? { kind: 'dawn', short: '朝', label: '明け方' }
    : { kind: 'dusk', short: '夕', label: '夕方' };
  return { kind: 'night', short: '夜', label: '夜' };
}

/* ---------- イベント(カウントダウン) ---------- */

const makeId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function isRealDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : '');
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

function sanitizeEvents(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue;
    const name = typeof e.name === 'string' ? e.name.trim().slice(0, 20) : '';
    if (!name || !isRealDate(e.date)) continue;
    out.push({ id: (typeof e.id === 'string' && e.id) ? e.id : makeId(), name, date: e.date, yearly: !!e.yearly });
    if (out.length >= 20) break;
  }
  return out;
}

// today = { y, m, d }(その人の端末の今日)。次にその日が来るのは何日後か
function nextOccurrence(ev, today) {
  const [y, m, d] = ev.date.split('-').map(Number);
  const base = Date.UTC(today.y, today.m - 1, today.d);
  const make = (yy, mm, dd) => {
    const t = new Date(Date.UTC(yy, mm - 1, dd));
    return { year: yy, month: mm, day: dd, wd: t.getUTCDay(), daysLeft: Math.round((t.getTime() - base) / 86400000) };
  };
  if (!ev.yearly) {
    const o = make(y, m, d);
    return o.daysLeft >= 0 ? o : null;
  }
  for (let yy = today.y; yy <= today.y + 1; yy++) {
    const dd = (m === 2 && d === 29 && !isLeap(yy)) ? 28 : d; // 2/29 は平年では2/28とする
    const o = make(yy, m, dd);
    if (o.daysLeft >= 0) return o;
  }
  return null;
}

function upcomingEvents(events, today) {
  const list = [];
  for (const ev of events) {
    const o = nextOccurrence(ev, today);
    if (o) list.push(Object.assign({ ev }, o));
  }
  list.sort((a, b) => a.daysLeft - b.daysLeft || a.ev.name.localeCompare(b.ev.name));
  return list;
}

/* ---------- 設定・都市の整形(保存データを安全な形にする) ---------- */

function sanitizeSettings(raw) {
  const out = Object.assign({}, DEFAULT_SETTINGS);
  if (!raw || typeof raw !== 'object') return out;
  const src = Object.assign({}, raw);
  const OLD = { us: 'pitt', jp: 'himeji' }; // 旧バージョンの項目名
  for (const k of KEYS) {
    const o = OLD[k];
    for (const suf of ['WorkStart', 'WorkEnd', 'OffStart', 'OffEnd']) {
      if (src[o + suf] !== undefined && src[k + suf] === undefined) src[k + suf] = src[o + suf];
    }
    // 最初のバージョン(平日・休日の区別なし)からの引き継ぎ
    if (src[o + 'Start'] !== undefined && src[k + 'WorkStart'] === undefined) {
      src[k + 'WorkStart'] = src[k + 'OffStart'] = src[o + 'Start'];
      src[k + 'WorkEnd'] = src[k + 'OffEnd'] = src[o + 'End'];
    }
  }
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const v = src[key];
    const isStart = /Start$/.test(key);
    const min = isStart ? 0 : 1;
    const max = isStart ? 23 : 24;
    if (Number.isInteger(v) && v >= min && v <= max) out[key] = v;
  }
  return out;
}

function isValidTz(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

function sanitizePlace(raw, fallback) {
  const fb = fallback ? Object.assign({}, fallback) : null;
  if (!raw || typeof raw !== 'object') return fb;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
  const admin = typeof raw.admin === 'string' ? raw.admin.trim().slice(0, 40) : '';
  const ok = name &&
    Number.isFinite(raw.lat) && raw.lat >= -90 && raw.lat <= 90 &&
    Number.isFinite(raw.lon) && raw.lon >= -180 && raw.lon <= 180 &&
    isValidTz(raw.tz);
  return ok ? { name, admin, tz: raw.tz, lat: raw.lat, lon: raw.lon } : fb;
}

function sanitizePlaces(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  return {
    us: sanitizePlace(r.us, DEFAULT_PLACES.us),
    jp: sanitizePlace(r.jp, DEFAULT_PLACES.jp)
  };
}

// 都市検索APIの結果から、指定した国(US または JP)の都市だけを取り出す
function parseGeocoding(json, countryCode) {
  const arr = (json && Array.isArray(json.results)) ? json.results : [];
  const out = [];
  for (const r of arr) {
    if (!r || r.country_code !== countryCode) continue;
    const p = sanitizePlace({ name: r.name, admin: r.admin1 || '', tz: r.timezone, lat: r.latitude, lon: r.longitude }, null);
    if (p) out.push(p);
  }
  return out;
}

/* ---------- 天気コード(WMO)→ 日本語 ---------- */

function weatherInfo(code) {
  if (code === 0) return { label: '快晴', icon: '☀️' };
  if (code === 1) return { label: '晴れ', icon: '🌤️' };
  if (code === 2) return { label: '薄曇り', icon: '⛅' };
  if (code === 3) return { label: '曇り', icon: '☁️' };
  if (code === 45 || code === 48) return { label: '霧', icon: '🌫️' };
  if (code >= 51 && code <= 57) return { label: '霧雨', icon: '🌦️' };
  if (code >= 61 && code <= 67) return { label: '雨', icon: '🌧️' };
  if (code >= 71 && code <= 77) return { label: '雪', icon: '🌨️' };
  if (code >= 80 && code <= 82) return { label: 'にわか雨', icon: '🌦️' };
  if (code === 85 || code === 86) return { label: 'にわか雪', icon: '🌨️' };
  if (code >= 95) return { label: '雷雨', icon: '⛈️' };
  return { label: '不明', icon: '❔' };
}

/* ============================================================
   ここから下は画面の処理(ブラウザでのみ動く)
   ============================================================ */
if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const HOUR_KEYS = Object.keys(DEFAULT_SETTINGS);

  function mk(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /* ---------- 保存データの読み書き ---------- */
  function readJson(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 保存できなくても動作は続く */ }
  }

  let settings = sanitizeSettings(readJson('settings'));
  let events = sanitizeEvents(readJson('events'));
  {
    const saved = sanitizePlaces(readJson('places'));
    setPlace('us', saved.us);
    setPlace('jp', saved.jp);
  }

  /* ---------- 表示モード(ブライト / ダーク) ---------- */
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }
  function applyTheme(theme, persist) {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0f1722' : '#f3f6fa');
    if (persist) {
      try { localStorage.setItem('theme', theme); } catch (e) { /* 保存できなくても表示は切り替わる */ }
    }
  }

  /* ---------- 時計・昼夜 ---------- */
  function renderClocks(now) {
    for (const key of KEYS) {
      const pl = PLACES[key];
      $('name-' + key).textContent = pl.name;
      $('time-' + key).textContent = fmtHM(now, pl.tz);
      $('date-' + key).textContent = now.toLocaleDateString('ja-JP', {
        timeZone: pl.tz, month: 'long', day: 'numeric', weekday: 'short'
      });
      const info = dayInfo(key, now);
      const el = $('daytype-' + key);
      el.textContent = info.text;
      el.className = 'daytype' + (info.off ? ' off' : '');

      const sun = sunState(now, pl.lat, pl.lon);
      const sunEl = $('sun-' + key);
      sunEl.textContent = sun.short;
      sunEl.className = 'sun ' + sun.kind;
      sunEl.setAttribute('aria-label', sun.label);
      sunEl.setAttribute('title', sun.label);
    }
    const diffH = (tzOffsetMin(now, PLACES.jp.tz) - tzOffsetMin(now, PLACES.us.tz)) / 60;
    $('diff').textContent = PLACES.jp.name + 'は' + PLACES.us.name + 'より ' + diffH + ' 時間進んでいます';
  }

  /* ---------- 次の平日の祝日・イベント ---------- */
  function fmtMD(o) {
    return o.month + '月' + o.day + '日(' + WEEKDAYS[o.wd] + ')';
  }
  function daysWord(n) {
    return n === 0 ? '今日' : (n === 1 ? '明日' : 'あと ' + n + '日');
  }

  function renderHolidays(now) {
    for (const key of KEYS) {
      const li = $('hol-' + key);
      li.replaceChildren();
      li.appendChild(mk('span', 'lead', COUNTRY[key].label));
      const h = nextWeekdayHoliday(key, now);
      if (!h) {
        li.appendChild(mk('span', 'what empty', '見つかりません'));
        continue;
      }
      li.appendChild(mk('span', 'what', fmtMD(h) + ' ' + h.name));
      li.appendChild(mk('span', 'days', daysWord(h.daysLeft)));
    }
  }

  function localToday() {
    const t = new Date();
    return { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() };
  }

  function renderEvents() {
    const ul = $('eventCountdown');
    ul.replaceChildren();
    const today = localToday();
    const list = upcomingEvents(events, today).slice(0, 3);
    if (!list.length) {
      const li = mk('li');
      li.appendChild(mk('span', 'what empty', events.length
        ? '今後のイベントはありません'
        : 'イベントは未登録です(設定の「イベント」から追加できます)'));
      ul.appendChild(li);
      return;
    }
    for (const o of list) {
      const li = mk('li');
      li.appendChild(mk('span', 'lead', o.ev.name));
      const datePart = (o.year !== today.y ? o.year + '年' : '') + fmtMD(o);
      li.appendChild(mk('span', 'what', datePart + (o.ev.yearly ? ' 毎年' : '')));
      li.appendChild(mk('span', 'days', daysWord(o.daysLeft)));
      ul.appendChild(li);
    }
  }

  function renderInfo(now) {
    renderHolidays(now);
    renderEvents();
  }

  /* ---------- 電話しやすい時間帯 ---------- */
  function fmtRemain(ms) {
    const totalMin = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? h + '時間' + (m ? m + '分' : '') : m + '分';
  }

  function renderCall(now) {
    const w = findWindow(now, settings);
    const status = $('callStatus');
    const next = $('callNext');
    // 電話しやすい時間帯の表示は、都市名ではなく「アメリカ側」「日本側」で表す
    const us = { name: COUNTRY.us.side, tz: PLACES.us.tz };
    const jp = { name: COUNTRY.jp.side, tz: PLACES.jp.tz };

    if (!w.start) {
      status.textContent = '重なる時間帯がありません';
      status.className = 'status';
      next.textContent = '設定(右上)で、電話してよい時間を広げてみてください。';
    } else if (w.nowGood) {
      status.textContent = '今は電話しやすい時間です';
      status.className = 'status good';
      next.innerHTML =
        'あと ' + fmtRemain(w.end - now) + ' ほど(この時間帯の終わり)<br>' +
        us.name + ' ' + fmtHM(w.start, us.tz) + '〜' + fmtWithDay(w.end, now, us.tz) + ' / ' +
        jp.name + ' ' + fmtHM(w.start, jp.tz) + '〜' + fmtWithDay(w.end, now, jp.tz);
    } else {
      status.textContent = '今は電話しにくい時間です';
      status.className = 'status';
      next.innerHTML =
        '次の目安(あと ' + fmtRemain(w.start - now) + ')<br>' +
        us.name + ' ' + fmtWithDay(w.start, now, us.tz) + '〜' + (w.end ? fmtWithDay(w.end, now, us.tz) : '') + ' / ' +
        jp.name + ' ' + fmtWithDay(w.start, now, jp.tz) + '〜' + (w.end ? fmtWithDay(w.end, now, jp.tz) : '');
    }

    renderTimeline(now);

    const iu = dayInfo('us', now);
    const ij = dayInfo('jp', now);
    const ru = hoursFor('us', iu, settings);
    const rj = hoursFor('jp', ij, settings);
    $('rangeHint').textContent =
      '今日の判定条件: ' + us.name + '(' + iu.short + ') ' + ru.start + '〜' + ru.end + '時、' +
      jp.name + '(' + ij.short + ') ' + rj.start + '〜' + rj.end + '時(両方に入る時間)';
  }

  // 横軸=アメリカ側の今日 0:00〜24:00。色付きの部分が電話しやすい時間
  function renderTimeline(now) {
    const p = getParts(now, PLACES.us.tz);
    const secOfDay = (p.hour * 60 + p.minute) * 60 + p.second;
    const midnight = now.getTime() - secOfDay * 1000;

    const tl = $('timeline');
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 96; i++) {
      const cell = document.createElement('span');
      const t = new Date(midnight + i * STEP_MS + STEP_MS / 2);
      if (isGoodTime(t, settings)) cell.className = 'good';
      frag.appendChild(cell);
    }
    tl.replaceChildren(frag);

    $('marker').style.left = (secOfDay / 86400 * 100) + '%';

    for (const key of KEYS) {
      const axis = $(key === 'us' ? 'axisUs' : 'axisJp');
      const frag2 = document.createDocumentFragment();
      for (const h of [0, 6, 12, 18, 24]) {
        const t = new Date(midnight + h * 3600000);
        const lbl = document.createElement('div');
        lbl.className = 'lbl';
        lbl.style.left = (h / 24 * 100) + '%';
        lbl.style.transform = h === 0 ? 'none' : (h === 24 ? 'translateX(-100%)' : 'translateX(-50%)');
        lbl.textContent = fmtHM(t, PLACES[key].tz);
        if (h === 0 || h === 12) lbl.appendChild(mk('small', '', COUNTRY[key].side));
        frag2.appendChild(lbl);
      }
      axis.replaceChildren(frag2);
    }
  }

  /* ---------- 天気 ---------- */
  async function fetchWeather(key) {
    const pl = PLACES[key];
    const url = 'https://api.open-meteo.com/v1/forecast' +
      '?latitude=' + pl.lat + '&longitude=' + pl.lon +
      '&current=temperature_2m,weather_code,wind_speed_10m&wind_speed_unit=ms' +
      '&daily=temperature_2m_max,temperature_2m_min,weather_code' +
      '&timezone=auto&forecast_days=2';
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    return {
      t: j.current.temperature_2m,
      code: j.current.weather_code,
      wind: j.current.wind_speed_10m,
      max: j.daily.temperature_2m_max[0],
      min: j.daily.temperature_2m_min[0],
      tmrMax: j.daily.temperature_2m_max[1],
      tmrMin: j.daily.temperature_2m_min[1],
      tmrCode: j.daily.weather_code[1],
      lat: pl.lat,
      lon: pl.lon,
      fetchedAt: Date.now()
    };
  }

  const round = (n) => Math.round(n);

  function renderWeather(key, w, isCached) {
    const info = weatherInfo(w.code);
    const tmr = weatherInfo(w.tmrCode);
    $('temp-' + key).textContent = round(w.t) + '°C';
    $('wlabel-' + key).textContent = info.icon + ' ' + info.label + (isCached ? '(前回の取得分)' : '');
    $('range-' + key).textContent = '最高 ' + round(w.max) + '°C / 最低 ' + round(w.min) + '°C';
    $('wind-' + key).textContent = (typeof w.wind === 'number')
      ? '風速 ' + (Math.round(w.wind * 10) / 10).toFixed(1) + ' m/s'
      : '';
    $('tomorrow-' + key).textContent = '明日 ' + tmr.icon + ' ' + tmr.label + ' ' + round(w.tmrMax) + '° / ' + round(w.tmrMin) + '°';
  }

  function clearWeather(key) {
    $('temp-' + key).textContent = '--°C';
    $('wlabel-' + key).textContent = '取得中';
    $('range-' + key).textContent = '';
    $('wind-' + key).textContent = '';
    $('tomorrow-' + key).textContent = '';
  }

  // 前回の天気は、同じ場所のものだけ使う
  function loadCachedWeather(key) {
    const c = readJson('weather-' + key);
    if (c && c.lat === PLACES[key].lat && c.lon === PLACES[key].lon && typeof c.t === 'number') return c;
    return null;
  }

  let lastWeatherOk = null;

  async function refreshWeather() {
    let anyOk = false;
    await Promise.all(KEYS.map(async (key) => {
      try {
        const w = await fetchWeather(key);
        // 取得中に都市が変わっていたら、古い結果は使わない
        if (w.lat !== PLACES[key].lat || w.lon !== PLACES[key].lon) return;
        writeJson('weather-' + key, w);
        renderWeather(key, w, false);
        anyOk = true;
      } catch (e) {
        const cached = loadCachedWeather(key);
        if (cached) renderWeather(key, cached, true);
        else $('wlabel-' + key).textContent = '取得できませんでした';
      }
    }));
    if (anyOk) lastWeatherOk = new Date();
    renderUpdated();
  }

  function renderUpdated() {
    $('updated').textContent = lastWeatherOk
      ? '天気の更新: ' + fmtHM(lastWeatherOk, PLACES.jp.tz) + '(日本時間)/ 30分ごとに自動更新'
      : '天気は通信できたときに更新されます';
  }

  /* ---------- 設定画面: 共通 ---------- */
  function placeLabel(p) { return p.name + (p.admin ? '(' + p.admin + ')' : ''); }

  function fillSettingsForm() {
    for (const key of HOUR_KEYS) $(key).value = settings[key];
    $('themeLight').checked = currentTheme() === 'light';
    $('themeDark').checked = currentTheme() === 'dark';
    for (const key of KEYS) {
      $('cityName-' + key).textContent = placeLabel(PLACES[key]);
    }
    $('settingsError').textContent = '';
    $('evError').textContent = '';
    renderEventList();
  }
  function openSettings() {
    fillSettingsForm();
    closeCitySearch();
    $('settingsPanel').hidden = false;
  }
  function closeSettings() { $('settingsPanel').hidden = true; }

  /* ---------- 設定画面: 電話してよい時間 ---------- */
  function validInt(v, min, max) {
    return /^\d+$/.test(String(v).trim()) && Number(v) >= min && Number(v) <= max;
  }

  function onSave() {
    const next = {};
    for (const key of HOUR_KEYS) {
      const isStart = /Start$/.test(key);
      const v = $(key).value;
      if (!validInt(v, isStart ? 0 : 1, isStart ? 23 : 24)) {
        $('settingsError').textContent = '開始は 0〜23、終了は 1〜24 の整数で入力してください。';
        return;
      }
      next[key] = Number(v);
    }
    settings = next;
    writeJson('settings', settings);
    closeSettings();
    tick(true);
  }

  function onReset() {
    settings = Object.assign({}, DEFAULT_SETTINGS);
    writeJson('settings', settings);
    fillSettingsForm();
    tick(true);
  }

  /* ---------- 設定画面: 都市(日本・アメリカのみ) ---------- */
  let searchCountry = null;

  function openCitySearch(key) {
    searchCountry = key;
    $('citySearch').hidden = false;
    $('citySearchTitle').textContent = COUNTRY[key].label + '側の都市を検索します(' +
      (key === 'us' ? '英語で入力してください。例: Pittsburgh' : '日本語でも英語でも検索できます。例: 姫路') + ')';
    $('cityQuery').value = '';
    $('cityResults').replaceChildren();
    $('cityMsg').textContent = '';
    $('cityQuery').focus();
  }
  function closeCitySearch() {
    searchCountry = null;
    $('citySearch').hidden = true;
  }

  async function runCitySearch() {
    const key = searchCountry;
    if (!key) return;
    const q = $('cityQuery').value.trim();
    const msg = $('cityMsg');
    const list = $('cityResults');
    list.replaceChildren();
    if (!q) { msg.textContent = '都市名を入力してください。'; return; }
    msg.textContent = '検索中…';
    try {
      const url = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(q) +
        '&count=10&language=ja&format=json&countryCode=' + COUNTRY[key].code;
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const places = parseGeocoding(await res.json(), COUNTRY[key].code);
      if (key !== searchCountry) return; // 検索中に対象が切り替わった
      if (!places.length) {
        msg.textContent = key === 'us'
          ? '見つかりませんでした。英語の都市名で試してください。'
          : '見つかりませんでした。漢字・ひらがな・ローマ字など、別の表記で試してください。';
        return;
      }
      msg.textContent = '';
      for (const p of places) {
        const li = mk('li');
        const b = mk('button', '', placeLabel(p));
        b.type = 'button';
        b.addEventListener('click', () => choosePlace(key, p));
        li.appendChild(b);
        list.appendChild(li);
      }
    } catch (e) {
      msg.textContent = '通信できませんでした。電波の良い場所で、もう一度お試しください。';
    }
  }

  function choosePlace(key, place) {
    setPlace(key, place);
    writeJson('places', { us: PLACES.us, jp: PLACES.jp });
    try { localStorage.removeItem('weather-' + key); } catch (e) { /* 無視 */ }
    closeCitySearch();
    fillSettingsForm();
    clearWeather(key);
    tick(true);
    refreshWeather();
  }

  /* ---------- 設定画面: イベント ---------- */
  function renderEventList() {
    const ul = $('eventList');
    ul.replaceChildren();
    if (!events.length) {
      ul.appendChild(mk('li', 'hint', 'まだ登録がありません。'));
      return;
    }
    const today = localToday();
    const sorted = events.slice().sort((a, b) => a.date.localeCompare(b.date));
    for (const ev of sorted) {
      const li = mk('li');
      const box = mk('div', 'evn', ev.name);
      const expired = !ev.yearly && !nextOccurrence(ev, today);
      box.appendChild(mk('small', '', ev.date.replace(/-/g, '/') + (ev.yearly ? '(毎年)' : '') + (expired ? '(終了)' : '')));
      li.appendChild(box);
      const del = mk('button', '', '削除');
      del.type = 'button';
      del.addEventListener('click', () => {
        events = events.filter((e) => e.id !== ev.id);
        writeJson('events', events);
        renderEventList();
        renderEvents();
      });
      li.appendChild(del);
      ul.appendChild(li);
    }
  }

  function onAddEvent() {
    const name = $('evName').value.trim();
    const date = $('evDate').value;
    const err = $('evError');
    if (!name) { err.textContent = '名前を入力してください。'; return; }
    if (!isRealDate(date)) { err.textContent = '日付を選んでください。'; return; }
    if (events.length >= 20) { err.textContent = '登録できるのは20件までです。不要なものを削除してください。'; return; }
    events.push({ id: makeId(), name: name.slice(0, 20), date, yearly: $('evYearly').checked });
    writeJson('events', events);
    $('evName').value = '';
    $('evDate').value = '';
    $('evYearly').checked = false;
    err.textContent = '';
    renderEventList();
    renderEvents();
  }

  /* ---------- 定期更新 ---------- */
  let lastMinute = -1;
  function tick(force) {
    const now = new Date();
    renderClocks(now);
    const minute = Math.floor(now.getTime() / 60000);
    if (force || minute !== lastMinute) {
      lastMinute = minute;
      renderCall(now);
      renderInfo(now);
    }
  }

  /* ---------- 起動 ---------- */
  applyTheme(currentTheme(), false);

  $('settingsBtn').addEventListener('click', openSettings);
  $('closeBtn').addEventListener('click', closeSettings);
  $('saveBtn').addEventListener('click', onSave);
  $('resetBtn').addEventListener('click', onReset);
  for (const id of ['themeLight', 'themeDark']) {
    $(id).addEventListener('change', (e) => { if (e.target.checked) applyTheme(e.target.value, true); });
  }
  for (const btn of document.querySelectorAll('.cityBtn')) {
    btn.addEventListener('click', () => openCitySearch(btn.getAttribute('data-country')));
  }
  $('citySearchBtn').addEventListener('click', runCitySearch);
  $('cityQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runCitySearch(); } });
  $('cityCancel').addEventListener('click', closeCitySearch);
  $('evAdd').addEventListener('click', onAddEvent);

  // 前回の天気があれば、通信を待たずに先に表示
  for (const key of KEYS) {
    const cached = loadCachedWeather(key);
    if (cached) renderWeather(key, cached, true);
  }

  tick(true);
  setInterval(() => tick(false), 1000);

  refreshWeather();
  setInterval(refreshWeather, 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { tick(true); refreshWeather(); }
  });

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* 登録できなくても動作に支障なし */ });
  }
}

if (typeof module !== 'undefined') {
  module.exports = {
    PLACES, DEFAULT_PLACES, DEFAULT_SETTINGS, setPlace, getParts, tzOffsetMin, inRange, isGoodTime, findWindow, fmtHM,
    weatherInfo, usHolidays, japanHolidays, dayInfo, nextWeekdayHoliday, sanitizeSettings, easterSunday,
    solarPosition, sunState, isRealDate, sanitizeEvents, nextOccurrence, upcomingEvents,
    sanitizePlace, sanitizePlaces, parseGeocoding
  };
}
