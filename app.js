'use strict';

/* ============================================================
   家族時計(v2): 時刻・気温・電話しやすい時間帯(平日/土日祝日別)・表示モード
   ・予定データは扱いません(段階2で検討)
   ・気温は Open-Meteo(無料・登録不要)から、あなたのスマホが直接取得します
   ============================================================ */

const PLACES = {
  pitt:   { name: 'ピッツバーグ', tz: 'America/New_York', lat: 40.4406, lon: -79.9959 },
  himeji: { name: '姫路',         tz: 'Asia/Tokyo',       lat: 34.8151, lon: 134.6853 }
};

// Work = 平日、Off = 土日祝日。時間は「時」(開始は0〜23、終了は1〜24)
const DEFAULT_SETTINGS = {
  pittWorkStart: 7,   pittWorkEnd: 22,   pittOffStart: 7,   pittOffEnd: 22,
  himejiWorkStart: 7, himejiWorkEnd: 22, himejiOffStart: 7, himejiOffEnd: 22
};
const STEP_MS = 15 * 60 * 1000;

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
    const key = ymd(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate());
    if (map.has(key) || c.getUTCDay() === 0) continue;
    const p = addDays(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate(), -1);
    const n = addDays(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate(), 1);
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

const holidayCache = { pitt: new Map(), himeji: new Map() };
function getHolidays(key, year) {
  const cache = holidayCache[key];
  if (!cache.has(year)) cache.set(year, key === 'pitt' ? usHolidays(year) : japanHolidays(year));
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
  return regionOk('pitt', date, s) && regionOk('himeji', date, s);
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

// 保存データを安全な形に整える(古い形式からの引き継ぎ、不正な値の除去)
function sanitizeSettings(raw) {
  const out = Object.assign({}, DEFAULT_SETTINGS);
  if (!raw || typeof raw !== 'object') return out;
  const src = Object.assign({}, raw);
  // 旧形式(平日・休日の区別なし)からの引き継ぎ
  for (const r of ['pitt', 'himeji']) {
    if (src[r + 'Start'] !== undefined && src[r + 'WorkStart'] === undefined) {
      src[r + 'WorkStart'] = src[r + 'OffStart'] = src[r + 'Start'];
      src[r + 'WorkEnd'] = src[r + 'OffEnd'] = src[r + 'End'];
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

  /* ---------- 設定の保存・読み込み ---------- */
  function loadSettings() {
    try {
      const raw = localStorage.getItem('settings');
      if (raw) return sanitizeSettings(JSON.parse(raw));
    } catch (e) { /* 保存できない環境ではそのまま初期値を使う */ }
    return Object.assign({}, DEFAULT_SETTINGS);
  }
  function saveSettings(s) {
    try { localStorage.setItem('settings', JSON.stringify(s)); } catch (e) { /* 無視 */ }
  }
  let settings = loadSettings();

  /* ---------- 時計 ---------- */
  function renderClocks(now) {
    for (const key of Object.keys(PLACES)) {
      const tz = PLACES[key].tz;
      $('time-' + key).textContent = fmtHM(now, tz);
      $('date-' + key).textContent = now.toLocaleDateString('ja-JP', {
        timeZone: tz, month: 'long', day: 'numeric', weekday: 'short'
      });
      const info = dayInfo(key, now);
      const el = $('daytype-' + key);
      el.textContent = info.text;
      el.className = 'daytype' + (info.off ? ' off' : '');
    }
    const diffH = (tzOffsetMin(now, PLACES.himeji.tz) - tzOffsetMin(now, PLACES.pitt.tz)) / 60;
    $('diff').textContent = '姫路はピッツバーグより ' + diffH + ' 時間進んでいます';
  }

  /* ---------- 電話しやすい時間帯 ---------- */
  function renderCall(now) {
    const w = findWindow(now, settings);
    const status = $('callStatus');
    const next = $('callNext');

    if (!w.start) {
      status.textContent = '重なる時間帯がありません';
      status.className = 'status';
      next.textContent = '設定(右上)で、電話してよい時間を広げてみてください。';
    } else if (w.nowGood) {
      status.textContent = '今は電話しやすい時間です';
      status.className = 'status good';
      next.innerHTML =
        'あと ' + fmtRemain(w.end - now) + ' ほど(この時間帯の終わり)<br>' +
        'ピッツバーグ ' + fmtHM(w.start, PLACES.pitt.tz) + '〜' + fmtWithDay(w.end, now, PLACES.pitt.tz) + ' / ' +
        '姫路 ' + fmtHM(w.start, PLACES.himeji.tz) + '〜' + fmtWithDay(w.end, now, PLACES.himeji.tz);
    } else {
      status.textContent = '今は電話しにくい時間です';
      status.className = 'status';
      next.innerHTML =
        '次の目安(あと ' + fmtRemain(w.start - now) + ')<br>' +
        'ピッツバーグ ' + fmtWithDay(w.start, now, PLACES.pitt.tz) + '〜' + (w.end ? fmtWithDay(w.end, now, PLACES.pitt.tz) : '') + ' / ' +
        '姫路 ' + fmtWithDay(w.start, now, PLACES.himeji.tz) + '〜' + (w.end ? fmtWithDay(w.end, now, PLACES.himeji.tz) : '');
    }

    renderTimeline(now);

    const ip = dayInfo('pitt', now);
    const ih = dayInfo('himeji', now);
    const rp = hoursFor('pitt', ip, settings);
    const rh = hoursFor('himeji', ih, settings);
    $('rangeHint').textContent =
      '今日の判定条件: ピッツバーグ(' + ip.short + ') ' + rp.start + '〜' + rp.end + '時、' +
      '姫路(' + ih.short + ') ' + rh.start + '〜' + rh.end + '時(両方に入る時間)';
  }

  function fmtRemain(ms) {
    const totalMin = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? h + '時間' + (m ? m + '分' : '') : m + '分';
  }

  // 横軸=ピッツバーグ時間の今日 0:00〜24:00。色付きの部分が電話しやすい時間
  function renderTimeline(now) {
    const p = getParts(now, PLACES.pitt.tz);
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

    for (const key of ['pitt', 'himeji']) {
      const axis = $(key === 'pitt' ? 'axisPitt' : 'axisHimeji');
      const frag2 = document.createDocumentFragment();
      for (const h of [0, 6, 12, 18, 24]) {
        const t = new Date(midnight + h * 3600000);
        const lbl = document.createElement('div');
        lbl.className = 'lbl';
        lbl.style.left = (h / 24 * 100) + '%';
        lbl.style.transform = h === 0 ? 'none' : (h === 24 ? 'translateX(-100%)' : 'translateX(-50%)');
        lbl.textContent = fmtHM(t, PLACES[key].tz);
        if (h === 0 || h === 12) {
          const small = document.createElement('small');
          small.textContent = PLACES[key].name;
          lbl.appendChild(small);
        }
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
      '&current=temperature_2m,weather_code' +
      '&daily=temperature_2m_max,temperature_2m_min,weather_code' +
      '&timezone=auto&forecast_days=2';
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    return {
      t: j.current.temperature_2m,
      code: j.current.weather_code,
      max: j.daily.temperature_2m_max[0],
      min: j.daily.temperature_2m_min[0],
      tmrMax: j.daily.temperature_2m_max[1],
      tmrMin: j.daily.temperature_2m_min[1],
      tmrCode: j.daily.weather_code[1],
      fetchedAt: Date.now()
    };
  }

  const round = (n) => Math.round(n);

  function renderWeather(key, w, isCached) {
    const info = weatherInfo(w.code);
    const tmr = weatherInfo(w.tmrCode);
    $('temp-' + key).textContent = round(w.t) + '°C';
    $('wlabel-' + key).textContent = info.icon + ' ' + info.label + (isCached ? '(前回の取得分)' : '');
    $('range-' + key).textContent = '今日 最高 ' + round(w.max) + '°C / 最低 ' + round(w.min) + '°C';
    $('tomorrow-' + key).textContent = '明日 ' + tmr.icon + ' ' + tmr.label + ' ' + round(w.tmrMax) + '° / ' + round(w.tmrMin) + '°';
  }

  function loadCachedWeather(key) {
    try {
      const raw = localStorage.getItem('weather-' + key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  let lastWeatherOk = null;

  async function refreshWeather() {
    let anyOk = false;
    await Promise.all(Object.keys(PLACES).map(async (key) => {
      try {
        const w = await fetchWeather(key);
        try { localStorage.setItem('weather-' + key, JSON.stringify(w)); } catch (e) { /* 無視 */ }
        renderWeather(key, w, false);
        anyOk = true;
      } catch (e) {
        const cached = loadCachedWeather(key);
        if (cached) {
          renderWeather(key, cached, true);
        } else {
          $('wlabel-' + key).textContent = '取得できませんでした';
        }
      }
    }));
    if (anyOk) lastWeatherOk = new Date();
    renderUpdated();
  }

  function renderUpdated() {
    $('updated').textContent = lastWeatherOk
      ? '天気の更新: ' + fmtHM(lastWeatherOk, PLACES.himeji.tz) + '(日本時間)/ 30分ごとに自動更新'
      : '天気は通信できたときに更新されます';
  }

  /* ---------- 設定画面 ---------- */
  function fillSettingsForm() {
    for (const key of HOUR_KEYS) $(key).value = settings[key];
    $('themeLight').checked = currentTheme() === 'light';
    $('themeDark').checked = currentTheme() === 'dark';
    $('settingsError').textContent = '';
  }
  function openSettings() {
    fillSettingsForm();
    $('settingsPanel').hidden = false;
  }
  function closeSettings() { $('settingsPanel').hidden = true; }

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
    saveSettings(settings);
    closeSettings();
    tick(true);
  }

  function onReset() {
    settings = Object.assign({}, DEFAULT_SETTINGS);
    saveSettings(settings);
    fillSettingsForm();
    tick(true);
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

  // 前回の天気があれば、通信を待たずに先に表示
  for (const key of Object.keys(PLACES)) {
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
    PLACES, DEFAULT_SETTINGS, getParts, tzOffsetMin, inRange, isGoodTime, findWindow, fmtHM,
    weatherInfo, usHolidays, japanHolidays, dayInfo, sanitizeSettings, easterSunday
  };
}
