// Спільне ядро сканера: працює і на сторінці (браузер), і на сервері (tools/worker.js у Node).
// Матчі, що пішли на перерву з рахунком 0:0, три незалежні фільтри і чотири види рекомендацій:
//   xG 1-го тайму > 0.79 хоча б в однієї команди → ТБ 0.5 матчу та ІТБ 0.5 команди (команд) з таким xG;
//   кутових за 1-й тайм ≤ 3                        → ТБ кутових (основна лінія VBET);
//   жовтих за 1-й тайм ≤ 1                         → ТБ жовтих карток (основна лінія VBET).
// Усі лінії — на весь матч (з урахуванням 1-го тайму), як у VBET.
var SC = (typeof SC !== 'undefined' && SC) || {};

SC.CFG = {
  // Зміна VERSION обнуляє серверний журнал (статистику).
  VERSION: '2026-11-30',
  XG_MIN: 0.79,          // xG має ПЕРЕВИЩУВАТИ це значення
  CORNERS_MAX: 3,        // кутових за 1-й тайм: 3 або менше
  YELLOW_MAX: 1,         // жовтих за 1-й тайм: 1 або менше
  GOAL_LINE: 0.5,        // ТБ і ІТБ: лінія 0.5 (при 0:0 — «буде гол»)
  TARGET_ODDS: 1.85,     // кутові й картки: основна лінія — кф, найближчий до цього
  LATE_MIN: 50,          // VBET на перерві часто закриває ринки кутових/карток — чекаємо їх до цієї хвилини 2-го тайму
  STAKE: 50,
  BANK: 5000,
  JOURNAL: 'https://raw.githubusercontent.com/calderone240591-cmyk/ht-scanner/journal/journal.json',
};

SC.TYPES = {
  itb: { name: 'ІТБ', full: 'Індивідуальний тотал більше', filter: 'xg' },
  tb:  { name: 'ТБ', full: 'Тотал голів більше', filter: 'xg' },
  cor: { name: 'ТБ кутових', full: 'Тотал кутових більше', filter: 'cor' },
  yc:  { name: 'ТБ жовтих', full: 'Тотал жовтих карток більше', filter: 'yc' },
};
SC.TYPE_ORDER = ['itb', 'tb', 'cor', 'yc'];

// ---------- ринки VBET ----------
// Тип ринку → ключ у book. Ринки 2-го тайму — запасні: їхню лінію переводимо на матч (+ кількість за 1-й тайм).
SC.MARKETS = {
  OverUnder: 'tb', Team1OverUnder: 'itb1', Team2OverUnder: 'itb2',
  CornersOverUnder: 'cor', '2ndHalfCornersOver/Under': 'cor2',
  YellowCardsOverUnder: 'yc', '2ndHalfYellowCardsOver/Under': 'yc2',
};
SC.MARKET_TYPES = Object.keys(SC.MARKETS);

// Матч VBET із ринками → { tb: [{line, odds}], itb1: […], cor: […], … } — лише «більше».
SC.book = g => {
  const b = {};
  for (const mk of Object.values((g && g.market) || {})) {
    const key = SC.MARKETS[mk.type];
    if (!key) continue;
    for (const ev of Object.values(mk.event || {})) {
      if (!(ev.price > 1)) continue;
      const t = String(ev.type || ev.name || '').trim();
      if (!/^over/i.test(t)) continue;
      const line = Number(mk.base != null ? mk.base : ev.base);
      if (!isFinite(line)) continue;
      (b[key] || (b[key] = [])).push({ line, odds: ev.price });
    }
  }
  return b;
};

// ТБ/ІТБ: лінія 0.5, а якщо VBET її не дає — найнижча лінія «більше» вище поточної кількості голів.
const exactLine = (list, line, now = 0) => {
  const x = (list || []).find(o => o.line === line);
  if (x) return { line, odds: x.odds };
  const ok = (list || []).filter(o => o.line > now).sort((a, b) => a.line - b.line || b.odds - a.odds);
  return ok.length ? { line: ok[0].line, odds: ok[0].odds } : null;
};
// Основна лінія «більше» вище поточної кількості: спершу половинні (без повернення), кф найближчий до TARGET_ODDS.
function mainLine(list, now) {
  const ok = (list || []).filter(o => o.line > now);
  if (!ok.length) return null;
  const half = ok.filter(o => Math.abs(o.line % 1) === 0.5);
  const pool = half.length ? half : ok;
  return pool.reduce((a, o) => (Math.abs(o.odds - SC.CFG.TARGET_ODDS) < Math.abs(a.odds - SC.CFG.TARGET_ODDS) ? o : a));
}
function lineFor(book, key, now) {
  const m = mainLine(book[key], now);
  if (m) return { line: m.line, odds: m.odds };
  const h = mainLine(book[`${key}2`], 0);   // 2-й тайм: лінія 2-го тайму + вже набране за 1-й
  return h ? { line: h.line + now, odds: h.odds, half2: true } : null;
}

// ---------- фільтри й рекомендації ----------
const sum = p => (p ? p[0] + p[1] : null);
// h — статистика 1-го тайму: { xg:[a,b]|null, c:[a,b]|null, y:[a,b]|null }
SC.filters = h => ({
  xg: h.xg ? h.xg.some(v => v > SC.CFG.XG_MIN) : null,     // null — даних немає
  cor: h.c ? sum(h.c) <= SC.CFG.CORNERS_MAX : null,
  yc: h.y ? sum(h.y) <= SC.CFG.YELLOW_MAX : null,
});

// Рекомендації: [{ key, type, team?, line, odds }]. line/odds = null — ринку у VBET поки немає.
// h — статистика 1-го тайму (фільтри); cur — поточні кутові/жовті { c, y } (лінія має бути вище за них),
// за замовчуванням = 1-й тайм.
SC.recs = (h, book, cur) => {
  const f = SC.filters(h), out = [], L = SC.CFG.GOAL_LINE;
  book = book || {};
  const nowC = cur && cur.c ? sum(cur.c) : sum(h.c), nowY = cur && cur.y ? sum(cur.y) : sum(h.y);
  if (f.xg) {
    const t = exactLine(book.tb, L);
    out.push({ key: 'tb', type: 'tb', line: t ? t.line : L, odds: t ? t.odds : null });
    h.xg.forEach((v, i) => {
      if (!(v > SC.CFG.XG_MIN)) return;
      const x = exactLine(book[`itb${i + 1}`], L);
      out.push({ key: `itb${i + 1}`, type: 'itb', team: i + 1, line: x ? x.line : L, odds: x ? x.odds : null });
    });
  }
  if (f.cor) { const x = lineFor(book, 'cor', nowC); out.push({ key: 'cor', type: 'cor', line: x ? x.line : null, odds: x ? x.odds : null }); }
  if (f.yc) { const x = lineFor(book, 'yc', nowY); out.push({ key: 'yc', type: 'yc', line: x ? x.line : null, odds: x ? x.odds : null }); }
  return out;
};

// ---------- оцінка xG за статистикою VBET (для ліг, де FotMob xG не рахує) ----------
// Коефіцієнти — МНК без вільного члена на 524 командо-таймах топ-ліг (FotMob, 21–29.11.2026):
//   з заблокованими: xG ≈ 0.2024·удари в площину + 0.1003·заблоковані + 0.0167·кутові (R² 0.43);
//   без них:         xG ≈ 0.2228·удари в площину + 0.0625·кутові (R² 0.35).
// Якщо ударів немає, лише небезпечні атаки: удари ≈ 0.0525·атаки (живі матчі VBET, 30.11.2026).
// Це не справжній xG: на порозі 0.79 збігається з фактом приблизно в 59% спрацювань.
SC.XG_EST = { sot: 0.2228, cor: 0.0625, sotB: 0.2024, blk: 0.1003, corB: 0.0167, daSot: 0.0525 };
const r2 = v => Math.round(v * 100) / 100;
SC.estXg = m => {
  const E = SC.XG_EST, c = i => (m.c ? m.c[i] : 0);
  if (m.sot) return { xg: [0, 1].map(i => r2(m.blk ? E.sotB * m.sot[i] + E.blk * m.blk[i] + E.corB * c(i) : E.sot * m.sot[i] + E.cor * c(i))), src: 'shots' };
  if (m.da) return { xg: [0, 1].map(i => r2(E.sot * E.daSot * m.da[i] + E.cor * c(i))), src: 'attacks' };
  return null;
};
// Чинний xG перерви: справжній FotMob, а якщо FotMob його не дає (ліги немає, ліга без xG або
// 2 хв без відповіді) — оцінка. r — запис перерви сервера, est — SC.estXg.
SC.XG_SRC = { fotmob: 'xG FotMob', shots: 'оцінка за ударами', attacks: 'оцінка за атаками' };
SC.effXg = (r, est, now) => {
  if (!r) return null;                         // сервер ще не дивився FotMob
  if (r.xg) return { xg: r.xg, src: 'fotmob' };
  const fmDone = r.noXg || (r.fmTried && !r.fm) || now - (r.seen || now) >= 120;
  return fmDone && est ? est : null;
};

// Скільки «набрано» для ставки за знімком матчу { score, c, y }.
SC.count = (bet, s) => {
  if (!s) return null;
  if (bet.type === 'tb') return sum(s.score);
  if (bet.type === 'itb') return s.score ? s.score[bet.team - 1] : null;
  if (bet.type === 'cor') return sum(s.c);
  if (bet.type === 'yc') return sum(s.y);
  return null;
};

// Розрахунок «більше» за азійськими правилами: 1 — виграш, 0.5 — половина виграшу, 0 — повернення,
// −0.5 — половина програшу, −1 — програш.
SC.settle = (n, line) => {
  const parts = Math.abs((line * 4) % 2) === 1 ? [line - 0.25, line + 0.25] : [line];
  let s = 0;
  for (const x of parts) s += n > x ? 1 : n === x ? 0 : -1;
  return s / parts.length;
};
SC.profit = (score, odds, stake) => (score > 0 ? stake * score * (odds - 1) : stake * score);
SC.RES = { '1': 'Виграш', '0.5': 'Пів виграшу', '0': 'Повернення', '-0.5': 'Пів програшу', '-1': 'Програш' };

// ---------- живі матчі VBET ----------
const WOMEN_COMP = /wom[ae]n|femen|femin|frauen|vrouwen|dames|ladies|girls|female|liga f\b|\bwsl\b|nwsl|damallsvenskan|toppserien|kvinde|kvinn|w-league|\(w\)|\bw league\b|super league w/i;
const WOMEN_TEAM = /\((w|f|wom|women|ladies|fem)\)|\bwomen\b|\bwom\b|\bladies\b|\bfemenin[oa]\b|\bfeminin[oa]?\b|\bfrauen\b|\bdames\b|\bkvinner\b|\bwfc\b|\sw$/i;
// Не справжні матчі: кіберфутбол, симуляції, спецставки.
const SKIP_COMP = /e-?football|e-?soccer|cyber|fantasy|simulat|\bsrl\b|statistic|special|virtual|\bvolta\b|e-?sports|battle|h2h\s?gg|gt league|valhalla|\d+\s?min/i;

SC.isWomen = (comp, home, away) => WOMEN_COMP.test(comp || '') || WOMEN_TEAM.test(home || '') || WOMEN_TEAM.test(away || '');
SC.skip = comp => SKIP_COMP.test(comp || '');

// Стан матчу VBET → компактний вигляд.
SC.slimLive = (g, comp, region) => {
  if (!g) return null;
  const st = g.stats || {}, info = g.info || {};
  const pair = k => {
    const v = st[k];
    if (!v || (v.team1_value == null && v.team2_value == null)) return null;
    return [Number(v.team1_value) || 0, Number(v.team2_value) || 0];
  };
  const state = String(info.current_game_state || '');
  const minute = String(info.current_game_time || (g.last_event && g.last_event.current_minute) || '').replace(/'/g, '');
  const score = info.score1 != null ? [Number(info.score1) || 0, Number(info.score2) || 0] : pair('goal');
  return {
    id: g.id, comp: comp || '', region: region || '', home: g.team1_name || '', away: g.team2_name || '', ts: g.start_ts,
    state, ht: /^half ?time$|^ht$|^break$/i.test(state), minute: parseInt(minute, 10) || null,
    score, s1: pair('score_set1'), c: pair('corner'), y: pair('yellow_card'), r: pair('red_card'),
    sot: pair('shot_on_target'), blk: pair('shot_blocked'), da: pair('dangerous_attack'),
  };
};
// Перерва при 0:0 (і за табло, і за рахунком 1-го тайму), без жіночих і кібер-матчів.
SC.isCandidate = m => !!(m && m.ht && m.score && m.score[0] === 0 && m.score[1] === 0 &&
  (!m.s1 || (m.s1[0] === 0 && m.s1[1] === 0)) && !SC.isWomen(m.comp, m.home, m.away) && !SC.skip(m.comp));

// ---------- назви команд (зіставлення VBET ↔ FotMob) ----------
const STOP = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ssc', 'cd', 'ud', 'sd', 'rc', 'us', 'fk', 'sk', 'if', 'bk', 'club', 'de', 'the', 'and', 'calcio', 'sv', 'vfl', 'vfb', 'tsg', 'ca', 'cs', 'se', 'rcd', 'ogc', 'losc', 'stade', 'nk', 'hnk', 'gnk', 'fsv', 'kv', 'krc', 'ks', 'cfr', 'csd', 'futbol', 'football', 'soccer']);
const MARK = { u17: 'U17', u18: 'U18', u19: 'U19', u20: 'U20', u21: 'U21', u22: 'U22', u23: 'U23', ii: 'II', reserves: 'II', youth: 'Y', castilla: 'II', jong: 'II' };
SC.parseName = s => {
  const raw = String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const marks = new Set(), tokens = [];
  raw.forEach((t, i) => {
    if (MARK[t]) { marks.add(MARK[t]); return; }
    if (t === 'b' && i === raw.length - 1 && i > 0) { marks.add('II'); return; }
    if (STOP.has(t) || /^\d+$/.test(t)) return;
    tokens.push(t);
  });
  return { tokens, marks: [...marks].sort().join(',') };
};
const sameTok = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
SC.nameSim = (x, y) => {
  if (!x.tokens.length || !y.tokens.length || x.marks !== y.marks) return 0;
  return x.tokens.filter(t => y.tokens.some(u => sameTok(t, u))).length / Math.min(x.tokens.length, y.tokens.length);
};

if (typeof module !== 'undefined') module.exports = SC;
