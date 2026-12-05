// Демо-режим (?demo=1): вигадані дані, щоб показати, як виглядають усі ситуації сканера.
// Підміняє VBET і серверний журнал; справжні дані й статистику не чіпає.
(() => {
  const now = Math.floor(Date.now() / 1000);
  const P = (a, b) => [a, b];
  const live = [
    // 1. Топ-ліга: справжній xG FotMob; на перерві VBET закрив ринки кутових і карток.
    { id: 101, comp: 'Serie A', region: 'Italy', home: 'Napoli', away: 'Torino', ts: now - 3300, state: 'Half Time', ht: true, minute: 45,
      score: P(0, 0), s1: P(0, 0), c: P(1, 1), y: P(1, 0), r: P(0, 0), sot: P(5, 2), blk: P(2, 0), da: P(24, 9) },
    // 2. Нижча ліга без xG у FotMob: оцінка за ударами в площину.
    { id: 102, comp: 'Premier League', region: 'Ukraine', home: 'Kryvbas', away: 'Rukh Lviv', ts: now - 3300, state: 'Half Time', ht: true, minute: 45,
      score: P(0, 0), s1: P(0, 0), c: P(4, 2), y: P(1, 1), r: P(0, 0), sot: P(5, 1), blk: null, da: P(21, 12) },
    // 3. Лише небезпечні атаки; кутових і жовтих мало, але VBET не дає ринків.
    { id: 103, comp: 'International Friendlies', region: 'World', home: 'Georgia', away: 'Armenia', ts: now - 3300, state: 'Half Time', ht: true, minute: 45,
      score: P(0, 0), s1: P(0, 0), c: P(1, 1), y: P(0, 0), r: P(0, 0), sot: null, blk: null, da: P(14, 11) },
    // 4. Без сигналу: xG малий, кутових і жовтих багато.
    { id: 104, comp: 'Eredivisie', region: 'Netherlands', home: 'Heerenveen', away: 'Sparta Rotterdam', ts: now - 3300, state: 'Half Time', ht: true, minute: 45,
      score: P(0, 0), s1: P(0, 0), c: P(4, 3), y: P(2, 1), r: P(0, 0), sot: P(1, 1), blk: null, da: P(12, 10) },
    // 5. 61', на перерві кутових 3 і жовта 1 — до 61' змін немає: обидві рекомендації діють, лінія й кф ідуть за VBET.
    //    Кф для статистики сервер зафіксував на 47' (на перерві ринків не було).
    { id: 105, comp: 'La Liga', region: 'Spain', home: 'Getafe', away: 'Alaves', ts: now - 4800, state: 'set2', ht: false, minute: 61,
      score: P(0, 0), s1: P(0, 0), c: P(2, 1), y: P(1, 0), r: P(0, 0) },
    // 5б. 64', ринки VBET відкрив лише зараз: кутових 2 і жовта 1 — як на перерві, рекомендації є, ставки ще не зафіксовано.
    { id: 108, comp: 'Serie A', region: 'Italy', home: 'Bologna', away: 'Udinese', ts: now - 5000, state: 'set2', ht: false, minute: 64,
      score: P(1, 0), s1: P(0, 0), c: P(1, 1), y: P(0, 1), r: P(0, 0) },
    // 6. Другий тайм, гол на 63-й: ТБ та ІТБ зайшли достроково.
    { id: 106, comp: '2. Bundesliga', region: 'Germany', home: 'Hamburger SV', away: 'Paderborn', ts: now - 5100, state: 'set2', ht: false, minute: 71,
      score: P(1, 0), s1: P(0, 0), c: P(5, 3), y: P(2, 2), r: P(0, 0) },
    // Жіночий матч на перерві 0:0 — сканер його ігнорує.
    { id: 107, comp: 'England. WSL', region: 'England', home: 'Arsenal (W)', away: 'Chelsea (W)', ts: now - 3300, state: 'Half Time', ht: true, minute: 45,
      score: P(0, 0), s1: P(0, 0), c: P(1, 0), y: P(0, 0), r: P(0, 0) },
  ];
  const books = {
    101: { tb: [{ line: 0.5, odds: 1.42 }, { line: 1.5, odds: 2.55 }, { line: 2.5, odds: 5.2 }], itb1: [{ line: 0.5, odds: 1.74 }, { line: 1.5, odds: 4.1 }], itb2: [{ line: 0.5, odds: 3.1 }] },
    // Кф на 0.5 нижче 1.40 → рекомендації 1.5 і 2.5.
    102: { tb: [{ line: 0.5, odds: 1.12 }, { line: 1.5, odds: 1.62 }, { line: 2.5, odds: 2.9 }], itb1: [{ line: 0.5, odds: 1.25 }, { line: 1.5, odds: 2.45 }, { line: 2.5, odds: 5.5 }], itb2: [{ line: 0.5, odds: 2.6 }] },
    103: { tb: [{ line: 0.5, odds: 1.55 }], itb1: [{ line: 0.5, odds: 2.2 }], itb2: [{ line: 0.5, odds: 2.4 }] },
    104: { tb: [{ line: 0.5, odds: 1.5 }], cor: [{ line: 10.5, odds: 1.85 }], yc: [{ line: 4.5, odds: 1.9 }] },
    // Хетафе: на 47' було 6.5 · 1.83 і 2.5 · 1.70; кутових немає — лінія впала до 5.5, кф на жовті виріс.
    105: { cor: [{ line: 4.5, odds: 1.36 }, { line: 5.5, odds: 1.95 }], yc: [{ line: 2.5, odds: 1.92 }, { line: 3.5, odds: 3.4 }] },
    108: { cor: [{ line: 4.5, odds: 1.55 }, { line: 5.5, odds: 2.05 }], yc: [{ line: 2.5, odds: 1.78 }, { line: 3.5, odds: 3.1 }] },
  };
  const base = (id, m, extra) => ({ gid: m.id, ts: m.ts, comp: m.comp, region: m.region, home: m.home, away: m.away, res: null, id, ...extra });
  const m = Object.fromEntries(live.map(x => [x.id, x]));
  const bets = {};
  const add = b => { bets[b.id] = b; };
  // Наполі: ТБ та ІТБ1 сервер уже зафіксував на перерві.
  const hN = { xg: [0.94, 0.22], xgSrc: 'fotmob', c: [1, 1], y: [1, 0] };
  add(base('101:tb-0.5', m[101], { type: 'tb', line: 0.5, odds: 1.44, at: now - 120, h: hN }));
  add(base('101:tb-1.5', m[101], { type: 'tb', line: 1.5, odds: 2.6, at: now - 120, h: hN }));
  add(base('101:itb1-0.5', m[101], { type: 'itb', team: 1, line: 0.5, odds: 1.76, at: now - 120, h: hN }));
  add(base('101:itb1-1.5', m[101], { type: 'itb', team: 1, line: 1.5, odds: 4.1, at: now - 120, h: hN }));
  // Кривбас: за оцінкою xG; кф на 0.5 нижче 1.40 → лінії 1.5 і 2.5.
  const hA = { xg: [1.14, 0.35], xgSrc: 'shots', c: [4, 2], y: [1, 1] };
  add(base('102:tb-1.5', m[102], { type: 'tb', line: 1.5, odds: 1.64, at: now - 90, h: hA }));
  add(base('102:tb-2.5', m[102], { type: 'tb', line: 2.5, odds: 2.9, at: now - 90, h: hA }));
  add(base('102:itb1-1.5', m[102], { type: 'itb', team: 1, line: 1.5, odds: 2.45, at: now - 90, h: hA }));
  add(base('102:itb1-2.5', m[102], { type: 'itb', team: 1, line: 2.5, odds: 5.5, at: now - 90, h: hA }));
  // Хетафе: ставки в грі.
  const hG = { xg: [0.83, 0.37], xgSrc: 'fotmob', c: [2, 1], y: [1, 0] };
  add(base('105:tb-0.5', m[105], { type: 'tb', line: 0.5, odds: 1.42, at: now - 1500, h: hG }));
  add(base('105:tb-1.5', m[105], { type: 'tb', line: 1.5, odds: 2.45, at: now - 1500, h: hG }));
  add(base('105:itb1-0.5', m[105], { type: 'itb', team: 1, line: 0.5, odds: 1.81, at: now - 1500, h: hG }));
  add(base('105:itb1-1.5', m[105], { type: 'itb', team: 1, line: 1.5, odds: 4.2, at: now - 1500, h: hG }));
  add(base('105:cor', m[105], { type: 'cor', line: 6.5, odds: 1.83, at: now - 1000, late: 47, h: hG }));
  add(base('105:yc', m[105], { type: 'yc', line: 2.5, odds: 1.70, at: now - 1000, late: 47, h: hG }));
  // Гамбург: зайшли достроково на 63-й, кутові ще в грі.
  const hH = { xg: [0.86, 0.27], xgSrc: 'shots', c: [1, 2], y: [0, 1] };
  add(base('106:tb', m[106], { type: 'tb', line: 0.5, odds: 1.47, at: now - 2000, res: '1', how: 'early', min: 63, final: 1, profit: 23.5, settledAt: now - 480, h: hH }));
  add(base('106:itb1', m[106], { type: 'itb', team: 1, line: 0.5, odds: 1.95, at: now - 2000, res: '1', how: 'early', min: 63, final: 1, profit: 47.5, settledAt: now - 480, h: hH }));
  add(base('106:cor', m[106], { type: 'cor', line: 9.5, odds: 1.86, at: now - 1900, late: 46, h: hH }));
  add(base('106:yc', m[106], { type: 'yc', line: 3.5, odds: 1.79, at: now - 1900, late: 46, res: '1', how: 'early', min: 66, final: 4, profit: 39.5, settledAt: now - 300, h: hH }));
  // Розраховані сьогодні.
  const done = (id, home, away, comp, region, type, line, odds, res, how, min, final, src, ago, team) => {
    const s = Number(res);
    add({ id, gid: id, type, team: team || null, line, odds, at: now - ago - 3000, settledAt: now - ago, ts: now - ago - 5000, comp, region, home, away, res, how, min, final,
      profit: Math.round((s > 0 ? 50 * s * (odds - 1) : 50 * s) * 100) / 100, h: { xg: [0.9, 0.3], xgSrc: src, c: [1, 2], y: [0, 1] } });
  };
  done('d1:tb', 'Lazio', 'Genoa', 'Serie A', 'Italy', 'tb', 0.5, 1.45, '1', 'early', 52, 1, 'fotmob', 1800);
  done('d1:itb1', 'Lazio', 'Genoa', 'Serie A', 'Italy', 'itb', 0.5, 1.70, '1', 'early', 52, 1, 'fotmob', 1800, 1);
  done('d2:cor', 'Lens', 'Nantes', 'Ligue 1', 'France', 'cor', 9, 1.84, '0', 'fotmob', null, 9, 'fotmob', 4200);
  done('d3:yc', 'Rayo Vallecano', 'Osasuna', 'LaLiga', 'Spain', 'yc', 4.5, 1.92, '-1', 'fotmob', null, 4, 'fotmob', 6000);
  done('d4:tb', 'Zorya', 'Obolon', 'Premier League', 'Ukraine', 'tb', 0.5, 1.52, '-1', 'vbet', null, 0, 'attacks', 7400);
  done('d5:cor', 'Fulham', 'Brentford', 'Premier League', 'England', 'cor', 8.75, 1.88, '0.5', 'fotmob', null, 9, 'fotmob', 9000);
  // Історія для графіка й плиток статистики.
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const types = ['itb', 'tb', 'cor', 'yc'];
  const teams = [['Torino', 'Lecce'], ['Rennes', 'Brest'], ['Celta', 'Betis'], ['Wolves', 'Everton'], ['Mainz', 'Augsburg'], ['Utrecht', 'Twente'], ['Braga', 'Famalicao'], ['Kasimpasa', 'Rizespor']];
  for (let i = 0; i < 96; i++) {
    const t = types[i % 4], est = (t === 'tb' || t === 'itb') && i % 3 === 0;
    const odds = +(t === 'tb' ? 1.4 + rnd() * 0.3 : 1.65 + rnd() * 0.5).toFixed(2);
    const p = t === 'tb' ? (est ? 0.66 : 0.76) : t === 'itb' ? (est ? 0.5 : 0.6) : 0.54;
    const win = rnd() < p, [home, away] = teams[i % teams.length];
    const at = now - 86400 * 24 + i * 21000;
    add({ id: `h${i}:${t}`, gid: 1000 + i, type: t, team: t === 'itb' ? 1 : null, line: t === 'cor' ? 8.5 : t === 'yc' ? 3.5 : 0.5, odds, at, settledAt: at + 3600, ts: at - 3000,
      comp: 'Demo League', region: 'Demo', home, away, res: win ? '1' : '-1', how: win ? 'early' : 'fotmob', min: win ? 50 + (i % 38) : null, final: win ? 1 : 0,
      profit: win ? Math.round(50 * (odds - 1) * 100) / 100 : -50, h: { xg: [0.9, 0.3], xgSrc: est ? 'shots' : 'fotmob', c: [1, 1], y: [0, 1] } });
  }
  const journal = {
    version: SC.CFG.VERSION, updatedAt: new Date().toISOString(), bets,
    ht: {
      101: { id: 101, fm: 1, xg: [0.94, 0.22], seen: now - 150 },
      102: { id: 102, fm: null, fmTried: now - 140, seen: now - 150 },
      103: { id: 103, fm: null, fmTried: now - 140, seen: now - 150 },
      104: { id: 104, fm: 2, xg: [0.38, 0.29], seen: now - 150 },
      105: { id: 105, fm: 3, xg: [0.83, 0.37], seen: now - 2400, c: [2, 1], y: [1, 0], stat: { sot: [4, 2], off: [3, 2], blk: [1, 0] } },
      108: { id: 108, fm: 4, xg: [0.41, 0.3], seen: now - 2900, c: [1, 1], y: [0, 1], stat: { sot: [1, 1], off: [3, 2], blk: [1, 0] } },
      106: { id: 106, fm: null, fmTried: now - 2600, seen: now - 2700, c: [1, 2], y: [0, 1], stat: { sot: [4, 1], off: [2, 2], blk: [1, 1] } },
    },
    games: {},
  };
  SC.demo = { journal };
  SC.swarm = { live: async () => live, books: async ids => new Map(ids.map(id => [id, books[id] || {}])), close() {} };
})();
