// API-Football (api-sports.io, безкоштовний тариф: 100 запитів на добу). Лише сервер: ключ — секрет APIF_KEY.
// Використання: на перерві 0:0 — один раз на матч узяти статистику 1-го тайму (удари в площину, xG, кутові, жовті).
// Список живих матчів (1 запит) кешується й ділиться між усіма матчами перерви.
const KEY = process.env.APIF_KEY || '';
const HOST = 'https://v3.football.api-sports.io';
const DAY_CAP = 95;   // запас до ліміту 100

let budget = { day: '', used: 0, remaining: null };
let liveCache = { at: 0, list: null };

const today = () => new Date().toISOString().slice(0, 10);
const enabled = () => !!KEY;
// Стан лічильника зберігається в журналі (J.apif), щоб перезапуск сервера не обнуляв його.
const load = s => { if (s && s.day === today()) budget = { ...budget, ...s }; };
const state = () => ({ ...budget });
const left = () => {
  if (budget.day !== today()) budget = { day: today(), used: 0, remaining: null };
  const byUs = DAY_CAP - budget.used;
  return budget.remaining == null ? byUs : Math.min(byUs, budget.remaining - 5);
};

async function get(path) {
  if (!KEY) throw new Error('немає ключа');
  if (left() <= 0) throw new Error('ліміт на сьогодні вичерпано');
  budget.used++;
  const r = await fetch(`${HOST}${path}`, { headers: { 'x-apisports-key': KEY }, signal: AbortSignal.timeout(20000) });
  const rem = Number(r.headers.get('x-ratelimit-requests-remaining'));
  if (Number.isFinite(rem)) budget.remaining = rem;
  if (!r.ok) throw new Error(`API-Football ${r.status}`);
  const j = await r.json();
  const err = j.errors && (Array.isArray(j.errors) ? j.errors.length : Object.keys(j.errors).length);
  if (err) throw new Error(`API-Football: ${JSON.stringify(j.errors).slice(0, 120)}`);
  return j.response || [];
}

// Живі матчі: [{ id, home, away, league, country, status, elapsed }]. Кеш 90 с.
async function live() {
  if (liveCache.list && Date.now() - liveCache.at < 90000) return liveCache.list;
  const res = await get('/fixtures?live=all');
  liveCache = {
    at: Date.now(),
    list: res.map(x => ({ id: x.fixture.id, home: x.teams.home.name, away: x.teams.away.name, league: x.league.name,
      country: x.league.country, status: x.fixture.status.short, elapsed: x.fixture.status.elapsed })),
  };
  return liveCache.list;
}

// Матч VBET (r: home/away) → матч API-Football за схожістю назв обох команд; flip — якщо господарі/гості навпаки.
function find(r, list) {
  const H = SC.parseName(r.home), A = SC.parseName(r.away);
  let best = null;
  for (const x of list || []) {
    // Матч VBET — на перерві: в API-Football він теж має бути на перерві або біля неї (захист від схожих назв).
    const near = x.status === 'HT' || (x.status === '1H' && (x.elapsed || 0) >= 40) || (x.status === '2H' && (x.elapsed || 0) <= 55);
    if (!near) continue;
    const h = SC.parseName(x.home), a = SC.parseName(x.away);
    const s = Math.min(SC.nameSim(H, h), SC.nameSim(A, a)), sf = Math.min(SC.nameSim(H, a), SC.nameSim(A, h));
    const sc = Math.max(s, sf);
    if (sc >= 0.5 && (!best || sc > best.sc)) best = { x, sc, flip: sf > s };
  }
  return best;
}

// Статистика матчу → { sot:[h,a], xg:[h,a]|null, c, y, shots } у порядку VBET (з урахуванням flip). null — статистики немає.
async function stats(id, flip) {
  const res = await get(`/fixtures/statistics?fixture=${id}`);
  if (res.length < 2) return null;
  const val = (t, type) => {
    const s = (t.statistics || []).find(z => z.type === type);
    if (!s || s.value == null) return null;
    const n = parseFloat(String(s.value));
    return Number.isFinite(n) ? n : null;
  };
  const pair = type => {
    const a = val(res[0], type), b = val(res[1], type);
    if (a == null && b == null) return null;
    const p = [a || 0, b || 0];
    return flip ? [p[1], p[0]] : p;
  };
  const sot = pair('Shots on Goal');
  if (!sot) return null;
  return { sot, xg: pair('expected_goals'), c: pair('Corner Kicks'), y: pair('Yellow Cards'), shots: pair('Total Shots') };
}

// Стан акаунта (/status не рахується в ліміт): чи пускає API з цієї адреси, і скільки запитів уже використано за добу.
async function check() {
  const r = await fetch(`${HOST}/status`, { headers: { 'x-apisports-key': KEY }, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  const err = j.errors && (Array.isArray(j.errors) ? j.errors.length : Object.keys(j.errors).length);
  if (!r.ok || err || !j.response || !j.response.requests) throw new Error(`API-Football: ${r.status} ${JSON.stringify(j.errors || '').slice(0, 120)}`);
  const q = j.response.requests;
  budget = { day: today(), used: Math.max(budget.day === today() ? budget.used : 0, q.current), remaining: q.limit_day - q.current };
  return `ok · ${q.current}/${q.limit_day} за добу`;
}

module.exports = { enabled, load, state, left, live, find, stats, check };
