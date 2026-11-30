// FotMob: xG за 1-й тайм і підсумкова статистика матчу (рахунок, кутові, жовті) для розрахунку.
// Неофіційний публічний API сайту fotmob.com; без CORS, тому лише на сервері. xG є не в усіх турнірах.
const SC = global.SC;
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', Accept: 'application/json' };
const BASE = 'https://www.fotmob.com/api/data/';

async function getJson(url) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`FotMob ${r.status}`);
  return r.json();
}

// ---------- матчі вчора й сьогодні (UTC), кеш 60 с ----------
let cache = { t: 0, list: [] };
const ymd = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
async function matches() {
  if (Date.now() - cache.t < 60000) return cache.list;
  const list = [];
  for (const d of [ymd(Date.now() - 86400000), ymd(Date.now())]) {
    const j = await getJson(`${BASE}matches?date=${d}&timezone=UTC`);
    for (const l of j.leagues || []) for (const m of l.matches || []) {
      if (!m.home || !m.away || !m.status) continue;
      list.push({ id: m.id, ln: l.name, home: m.home.name, away: m.away.name, ts: Date.parse(m.status.utcTime) / 1000,
        h: SC.parseName(m.home.name), a: SC.parseName(m.away.name) });
    }
  }
  cache = { t: Date.now(), list };
  return list;
}

// Матч VBET r { home, away, ts } → { id, flip } або null. Час ±3 год, назви обох команд.
function find(r, list) {
  const H = SC.parseName(r.home), A = SC.parseName(r.away);
  let best = null, bestScore = 0;
  for (const m of list) {
    if (Math.abs(m.ts - r.ts) > 3 * 3600) continue;
    const close = Math.abs(m.ts - r.ts) <= 15 * 60;
    for (const flip of [false, true]) {
      const sh = SC.nameSim(H, flip ? m.a : m.h), sa = SC.nameSim(A, flip ? m.h : m.a);
      const ok = (sh >= 0.5 && sa >= 0.5) || (close && sh + sa >= 1);
      const score = sh + sa - (flip ? 0.01 : 0);
      if (ok && score > bestScore) { best = { id: m.id, flip }; bestScore = score; }
    }
  }
  return best;
}

// Деталі матчу: xG 1-го тайму, підсумок (рахунок, кутові, жовті), чи завершено.
async function details(id, flip) {
  const d = await getJson(`${BASE}matchDetails?matchId=${id}`);
  const P = (d.content && d.content.stats && d.content.stats.Periods) || {};
  const get = (period, key) => {
    for (const g of (P[period] && P[period].stats) || []) for (const s of g.stats || []) {
      if (s.key === key && Array.isArray(s.stats) && s.stats[0] != null && s.stats[1] != null) {
        const v = s.stats.slice(0, 2).map(Number);
        if (v.every(isFinite)) return flip ? [v[1], v[0]] : v;
      }
    }
    return null;
  };
  const st = (d.header && d.header.status) || (d.general && d.general.status) || {};
  const teams = (d.header && d.header.teams) || [];
  let score = teams.length === 2 ? teams.map(t => Number(t.score)) : null;
  if (score && (!score.every(isFinite))) score = null;
  if (score && flip) score = [score[1], score[0]];
  const second = !!(st.halfs && st.halfs.secondHalfStarted);
  return {
    finished: !!st.finished, second, score,
    xg1: get('FirstHalf', 'expected_goals') || (second ? null : get('All', 'expected_goals')),
    c: get('All', 'corners'), y: get('All', 'yellow_cards'),
  };
}

// xG 1-го тайму для записів перерви (r.fm, r.xg заповнюються на місці).
async function attachXg(recs) {
  const list = await matches();
  for (const r of recs) {
    r.fmTried = Date.now() / 1000;
    if (!r.fm) { const f = find(r, list); if (f) { r.fm = f.id; r.fmFlip = f.flip; } }
    if (!r.fm) continue;
    try {
      const x = await details(r.fm, r.fmFlip);
      delete r.fmError;
      if (x.xg1) r.xg = x.xg1.map(v => Math.round(v * 100) / 100);
      else r.noXg = true;   // турнір є у FotMob, але xG там не рахують (зазвичай не топ-ліга)
    } catch (e) { r.fmError = e.message; }
  }
}

module.exports = { matches, find, details, attachXg };
