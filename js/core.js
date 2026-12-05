// Спільне ядро сканера: працює і на сторінці (браузер), і на сервері (tools/worker.js у Node).
// Матчі, що пішли на перерву з рахунком 0:0, три незалежні фільтри і чотири види рекомендацій:
//   xG 1-го тайму > 0.79 хоча б в однієї команди → ТБ 0.5 матчу та ІТБ 0.5 команди (команд) з таким xG;
//   кутових за 1-й тайм ≤ 3                        → ТБ кутових (основна лінія VBET);
//   жовтих за 1-й тайм ≤ 1                         → ТБ жовтих карток (основна лінія VBET).
// Усі лінії — на весь матч (з урахуванням 1-го тайму), як у VBET.
var SC = (typeof SC !== 'undefined' && SC) || {};

SC.CFG = {
  // Зміна VERSION обнуляє серверний журнал (статистику).
  VERSION: '2026-11-30c',
  XG_MIN: 0.79,          // xG — лише для показу (фільтр голів тепер за ударами)
  TB_SOT_MIN: 6,         // ТБ: ударів у площину за 1-й тайм обох команд разом — 6 або більше
  TB_SHOTS_MIN: 10,      // ТБ (альтернатива): усіх ударів за 1-й тайм обох команд разом — 10 або більше
  ITB_SOT_MIN: 5,        // ІТБ: ударів у площину за 1-й тайм у команди — 5 або більше
  CORNERS_MAX: 3,        // кутових за 1-й тайм: 3 або менше
  YELLOW_MAX: 1,         // жовтих за 1-й тайм: 1 або менше
  GOAL_LINE: 0.5,        // ТБ і ІТБ: починаємо з лінії 0.5 (при 0:0 — «буде гол»)
  MIN_ODDS: 1.4,         // у рекомендацію йде лише кф від 1.40
  GOAL_RECS: 2,          // ТБ/ІТБ: дві найнижчі лінії x.5 з кф ≥ MIN_ODDS (0.5+1.5, інакше 1.5+2.5)
  TARGET_ODDS: 1.85,     // кутові й картки: основна лінія — кф, найближчий до цього
  LATE_MIN: 50,          // VBET на перерві часто закриває ринки кутових/карток — чекаємо їх до цієї хвилини 2-го тайму
  STAKE: 50,
  BANK: 5000,
  JOURNAL: 'https://raw.githubusercontent.com/calderone240591-cmyk/ht-scanner/journal/journal.json',
};

SC.TYPES = {
  itb: { name: 'ІТБ', full: 'Індивідуальний тотал більше', filter: 'itb' },
  tb:  { name: 'ТБ', full: 'Тотал голів більше', filter: 'tb' },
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

// ТБ/ІТБ: дві найнижчі лінії x.5 «більше» з кф ≥ MIN_ODDS: кф на 0.5 від 1.40 → 0.5 і 1.5, інакше → 1.5 і 2.5.
const isHalf = l => Math.abs(l % 1) === 0.5;
const goalLines = (list, now = 0) => {
  const ok = (list || []).filter(o => o.line > now && o.odds >= SC.CFG.MIN_ODDS);
  const pool = ok.some(o => isHalf(o.line)) ? ok.filter(o => isHalf(o.line)) : ok;
  const out = [];
  for (const o of pool.sort((a, b) => a.line - b.line || b.odds - a.odds)) {
    if (out.some(x => x.line === o.line)) continue;
    out.push({ line: o.line, odds: o.odds });
    if (out.length === SC.CFG.GOAL_RECS) break;
  }
  return out;
};
// Основна лінія «більше» вище поточної кількості (кф ≥ MIN_ODDS): спершу половинні (без повернення), кф найближчий до TARGET_ODDS.
function mainLine(list, now) {
  const ok = (list || []).filter(o => o.line > now && o.odds >= SC.CFG.MIN_ODDS);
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
// h — статистика 1-го тайму: { sot:[a,b]|null, xg:[a,b]|null, c:[a,b]|null, y:[a,b]|null }
// Голи (рішення користувача 02.12): ТБ — ударів у площину обох команд разом ≥ TB_SOT_MIN; ІТБ — у команди ≥ ITB_SOT_MIN.
// xG лише показується (і пишеться в ставку) — фільтром більше не є.
SC.filters = h => ({
  // ТБ — або удари в площину разом ≥ TB_SOT_MIN, або всі удари разом ≥ TB_SHOTS_MIN (рішення користувача 05.12).
  tb: h.sot || h.shots ? (h.sot ? sum(h.sot) >= SC.CFG.TB_SOT_MIN : false) || (h.shots ? sum(h.shots) >= SC.CFG.TB_SHOTS_MIN : false) : null,
  tbSot: h.sot ? sum(h.sot) >= SC.CFG.TB_SOT_MIN : null,
  tbShots: h.shots ? sum(h.shots) >= SC.CFG.TB_SHOTS_MIN : null,
  itb: h.sot ? h.sot.some(v => v >= SC.CFG.ITB_SOT_MIN) : null,
  xg: h.xg ? h.xg.some(v => v > SC.CFG.XG_MIN) : null,
  cor: h.c ? sum(h.c) <= SC.CFG.CORNERS_MAX : null,
  yc: h.y ? sum(h.y) <= SC.CFG.YELLOW_MAX : null,
});

// Група ставки (одна рекомендація може мати кілька ліній): tb, itb1, itb2, cor, yc.
SC.grpOf = b => (b.type === 'itb' ? `itb${b.team}` : b.type);
SC.GRP_MAX = grp => (grp === 'cor' || grp === 'yc' ? 1 : SC.CFG.GOAL_RECS);
// Поточний кф VBET на конкретну лінію «більше».
SC.oddsAt = (book, grp, line) => {
  const xs = ((book || {})[grp] || []).filter(o => o.line === line);
  return xs.length ? Math.max(...xs.map(o => o.odds)) : null;
};

// Рекомендації: [{ key, grp, type, team?, line, odds }]. line/odds = null — підхожого ринку у VBET поки немає.
// h — статистика 1-го тайму (фільтри); cur — поточні кутові/жовті { c, y } (лінія має бути вище за них),
// за замовчуванням = 1-й тайм.
SC.recs = (h, book, cur) => {
  const f = SC.filters(h), out = [];
  book = book || {};
  const nowC = cur && cur.c ? sum(cur.c) : sum(h.c), nowY = cur && cur.y ? sum(cur.y) : sum(h.y);
  const goal = (grp, type, team) => {
    const ls = goalLines(book[grp]);
    if (!ls.length) out.push({ key: grp, grp, type, team, line: null, odds: null });
    for (const o of ls) out.push({ key: `${grp}-${o.line}`, grp, type, team, line: o.line, odds: o.odds });
  };
  if (f.tb) goal('tb', 'tb');
  if (f.itb) h.sot.forEach((v, i) => { if (v >= SC.CFG.ITB_SOT_MIN) goal(`itb${i + 1}`, 'itb', i + 1); });
  if (f.cor) { const x = lineFor(book, 'cor', nowC); out.push({ key: 'cor', grp: 'cor', type: 'cor', line: x ? x.line : null, odds: x ? x.odds : null }); }
  if (f.yc) { const x = lineFor(book, 'yc', nowY); out.push({ key: 'yc', grp: 'yc', type: 'yc', line: x ? x.line : null, odds: x ? x.odds : null }); }
  return out;
};

// Чи діє рекомендація у 2-му таймі. r — запис перерви (кутові/жовті 1-го тайму), m — матч зараз.
//   ТБ/ІТБ — поки 0:0 і не пізніше LATE_MIN;
//   кутові/жовті — поки їхня кількість не змінилась з перерви (хвилина не обмежена): рекомендація діє весь цей час,
//   а лінія й кф ідуть за VBET.
SC.h2Active = (type, r, m) => {
  if (!r || !m) return false;
  if (type === 'tb' || type === 'itb') return !!(m.score && m.score[0] === 0 && m.score[1] === 0 && (m.minute || 0) <= SC.CFG.LATE_MIN);
  const k = type === 'cor' ? 'c' : 'y';
  return !!(r[k] && m[k] && sum(r[k]) === sum(m[k]));
};
SC.isSecondHalf = m => !!(m && !m.ht && /set2/i.test(m.state || ''));

// ---------- оцінка xG за статистикою VBET (для ліг, де FotMob xG не рахує) ----------
// Коефіцієнти — МНК без вільного члена на 524 командо-таймах топ-ліг (FotMob, 21–29.11.2026):
//   з заблокованими: xG ≈ 0.2024·удари в площину + 0.1003·заблоковані + 0.0167·кутові (R² 0.43);
//   без них:         xG ≈ 0.2228·удари в площину + 0.0625·кутові (R² 0.35).
// Якщо ударів немає, лише небезпечні атаки: удари ≈ 0.0525·атаки (живі матчі VBET, 30.11.2026).
// Це не справжній xG: на порозі 0.79 збігається з фактом приблизно в 59% спрацювань.
// Удари в площину за 1-й тайм: API-Football (r.af), інакше знімок VBET на перерві (r.stat), інакше матч зараз.
SC.sot1 = (r, m) => (r && r.af && r.af.sot) || (r && r.stat && r.stat.sot) || (m && m.sot) || null;
// Усі удари за 1-й тайм: API-Football, інакше VBET (у площину + повз + заблоковані — VBET «повз» дає не завжди).
const vbShots = s => (s && s.sot ? [0, 1].map(i => s.sot[i] + (s.off ? s.off[i] : 0) + (s.blk ? s.blk[i] : 0)) : null);
SC.shots1 = (r, m) => (r && r.af && r.af.shots) || vbShots(r && r.stat) || vbShots(m) || null;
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
SC.XG_SRC = { fotmob: 'xG FotMob', apif: 'xG API-Football', shots: 'оцінка за ударами', attacks: 'оцінка за атаками' };
SC.isEst = src => src === 'shots' || src === 'attacks';   // xG — оцінка, не справжній
SC.effXg = (r, est, now) => {
  if (!r) return null;                         // сервер ще не дивився FotMob
  if (r.xg) return { xg: r.xg, src: r.xgSrc || 'fotmob' };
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
// Підсумок за офіційними результатами VBET: ринок «Corners: Total» / «Yellow Cards: Total» → межі кількості.
// «Over (7.5)» — більше 7.5; «Under (8.5)» — менше 8.5; «Over (7)» + «Under (7)» — рівно 7. Повертає точну кількість,
// або { lo, hi }, якщо VBET розрахував ще не всі лінії.
SC.RESULT_MARKET = { cor: 'Corners: Total', yc: 'Yellow Cards: Total' };
SC.countFromResults = (lines, type) => {
  const name = SC.RESULT_MARKET[type];
  if (!name) return null;
  let lo = 0, hi = Infinity, any = false;
  for (const l of lines || []) {
    if (l.line_name !== name) continue;
    const ev = (l.events && l.events.event_name) || [];
    const parse = s => { const m = String(s).match(/^(Over|Under) \(([\d.]+)\)$/); return m ? [m[1], +m[2]] : null; };
    const xs = ev.map(parse).filter(Boolean);
    if (!xs.length) continue;
    any = true;
    const over = xs.find(x => x[0] === 'Over'), under = xs.find(x => x[0] === 'Under');
    if (over && under && over[1] === under[1]) { lo = Math.max(lo, over[1]); hi = Math.min(hi, over[1]); continue; }
    if (over) lo = Math.max(lo, Math.floor(over[1]) + 1);
    if (under) hi = Math.min(hi, Math.ceil(under[1]) - 1);
  }
  return any && lo <= hi ? { lo, hi } : null;
};
// Розрахунок ставки «більше line» за межами { lo, hi }: точна кількість — звичайний розрахунок; інакше лише якщо
// межі вже вирішують половинну лінію. null — ще невідомо.
SC.settleBounds = (b, line) => {
  if (!b) return null;
  if (b.lo === b.hi) return { n: b.lo, s: SC.settle(b.lo, line) };
  if (Math.abs(line % 1) !== 0.5) return null;
  if (b.lo > line) return { n: b.lo, s: 1 };
  if (b.hi < line) return { n: b.hi, s: -1 };
  return null;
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

// ---------- які турніри скануємо ----------
// 30 топ-чемпіонатів (регіон | турнір — як у VBET), єврокубки, товариські, усі турніри збірних.
SC.TOP_LEAGUES = [
  'England|Premier League', 'Spain|La Liga', 'Italy|Serie A', 'Germany|Bundesliga', 'France|Ligue 1',
  'Netherlands|Eredivisie', 'Portugal|Liga Portugal', 'Belgium|Pro League', 'Turkiye|Super Lig', 'England|Championship',
  'Germany|2. Bundesliga', 'Italy|Serie B', 'Spain|Segunda Division', 'France|Ligue 2', 'Scotland|Scottish Premiership',
  'Greece|Super League 1', 'Czechia|First League', 'Austria|Bundesliga', 'Switzerland|Super League', 'Denmark|Superliga',
  'Norway|Eliteserien', 'Poland|Ekstraklasa', 'Ukraine|Premier League', 'Sweden|Allsvenskan', 'Brazil|Serie A',
  'Argentina|Liga Profesional', 'USA|MLS', 'Mexico|Liga MX', 'Saudi Arabia|Saudi Professional League', 'Japan|J1 League',
];
const TOP_SET = new Set(SC.TOP_LEAGUES.map(s => s.toLowerCase()));
// 25 країн цих ліг — усі їхні національні кубки й суперкубки (без кубків нижчих дивізіонів і молоді).
SC.TOP_COUNTRIES = [...new Set(SC.TOP_LEAGUES.map(s => s.split('|')[0]))];
const TOP_REGIONS = new Set(SC.TOP_COUNTRIES.map(s => s.toLowerCase()));
const NAT_CUP = /\bcup\b|copa|coppa|pokal|coupe|ta[cç]a|kupa|beker|knvb|supercup|super cup|supercopa|supercoppa|superpokal|shield|del rey|emperor|king/i;
const LOW_CUP = /serie [cd]\b|regional|amateur|trophy|challenge cup|\bliga [234]\b|landes|county|non.?league|womens?|isthmian|northern|southern|national league|vase|oberliga|regionalliga|primavera|federaci|rfef|tercera|national [23]\b|championnat national|\b[2-9]\. ?liga\b|division (two|three|[2-9])/i;
// Єврокубки (з кваліфікацією) і клубні турніри ФІФА.
const CUPS = /^UEFA (Champions League|Europa League|Conference League|Super Cup)\b|Club World Cup|Intercontinental/i;
// Збірні й товариські.
const NATIONAL = /World Cup|Nations League|UEFA Euro\b|European Championship|Copa America|Africa(n)? Cup of Nations|\bAFCON\b|Asian Cup|Gold Cup|Finalissima|Arab Cup|Friendl/i;
// Не основний склад або не матч: молодь, дублі, резерв, ставки на турнір, статистика.
const NOT_MAIN = /\bU-?\d{2}\b|youth|junior|juvenil|reserve|development|beloften|next gen|premier league 2|premier league cup|\bII\b|outright|statistic|olympic/i;
// «Willem II» — справжній клуб, не дубль.
const NOT_MAIN_TEAM = /\bU-?\d{2}\b|(?<!willem )\bII\b|\sB$|\(R\)|reserves?\b|youth|\bjong\b|castilla|academy/i;
// Жінки, молодь, дублі, кібер — не показуємо ніде.
SC.junk = (comp, home, away) => SC.isWomen(comp, home, away) || SC.skip(comp) || NOT_MAIN.test(comp || '') ||
  NOT_MAIN_TEAM.test(home || '') || NOT_MAIN_TEAM.test(away || '');
SC.allowed = (comp, region, home, away) => {
  comp = comp || ''; region = region || '';
  if (SC.isWomen(comp, home, away) || SC.skip(comp) || NOT_MAIN.test(comp)) return false;
  if (NOT_MAIN_TEAM.test(home || '') || NOT_MAIN_TEAM.test(away || '')) return false;
  const cup = TOP_REGIONS.has(region.toLowerCase()) && NAT_CUP.test(comp) && !LOW_CUP.test(comp);
  return TOP_SET.has(`${region}|${comp}`.toLowerCase()) || cup || CUPS.test(comp) || NATIONAL.test(comp);
};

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
  // VBET не передає показник, поки не сталося жодної такої події (жовтих 0 — ключа yellow_card немає, «0–0» не буває).
  // Якщо статистику матчу ведуть (є атаки/удари/кутові), відсутній показник = 0.
  const covered = ['dangerous_attack', 'attack', 'shot_on_target', 'shot_off_target', 'corner', 'yellow_card'].some(k => st[k]);
  const pairOr0 = k => pair(k) || (covered ? [0, 0] : null);
  return {
    id: g.id, comp: comp || '', region: region || '', home: g.team1_name || '', away: g.team2_name || '', ts: g.start_ts,
    state, ht: /^half ?time$|^ht$|^break$/i.test(state), minute: parseInt(minute, 10) || null,
    score, s1: pair('score_set1'), c: pairOr0('corner'), y: pairOr0('yellow_card'), r: pairOr0('red_card'),
    sot: pair('shot_on_target'), blk: pair('shot_blocked'), off: pair('shot_off_target'), da: pair('dangerous_attack'),
  };
};
// Перерва при 0:0 (і за табло, і за рахунком 1-го тайму), без жіночих і кібер-матчів.
SC.isCandidate = m => !!(m && m.ht && m.score && m.score[0] === 0 && m.score[1] === 0 &&
  (!m.s1 || (m.s1[0] === 0 && m.s1[1] === 0)) && SC.allowed(m.comp, m.region, m.home, m.away));

// ---------- назви команд (зіставлення VBET ↔ FotMob) ----------
const STOP = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ssc', 'cd', 'ud', 'sd', 'rc', 'us', 'fk', 'sk', 'if', 'bk', 'club', 'de', 'the', 'and', 'calcio', 'sv', 'vfl', 'vfb', 'tsg', 'ca', 'cs', 'se', 'rcd', 'ogc', 'losc', 'stade', 'nk', 'hnk', 'gnk', 'fsv', 'kv', 'krc', 'ks', 'cfr', 'csd', 'futbol', 'football', 'soccer']);
const MARK = { u17: 'U17', u18: 'U18', u19: 'U19', u20: 'U20', u21: 'U21', u22: 'U22', u23: 'U23', ii: 'II', reserves: 'II', youth: 'Y', castilla: 'II', jong: 'II' };
// Різні написання однієї команди в різних джерелах.
const ALIAS = { kobenhavn: 'copenhagen', munchen: 'munich', olympiakos: 'olympiacos', thessalonikis: 'thessaloniki', kifisias: 'kifisia' };
SC.parseName = s => {
  const raw = String(s || '').toLowerCase().replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss').replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/ı/g, 'i')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const marks = new Set(), tokens = [];
  raw.forEach((t, i) => {
    t = ALIAS[t] || t;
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
