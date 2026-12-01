// Лінія й лайв VBET (vbet.ua). VBET працює на платформі BetConstruct: дані віддає WebSocket-сервер Swarm,
// яким користується сам сайт (неофіційний інтерфейс, формат може змінитися). Одне з'єднання на всі запити,
// після обриву — нове.
SC.swarm = (() => {
  const SOCKET = 'wss://eu-swarm-newm.betcoswarm.com/';
  const SITE_ID = 18746530;   // vbet.ua (з https://www.vbet.ua/conf.json)
  let ws = null, ready = null, seq = 0;
  const pending = new Map();

  function dropAll(err) { for (const p of pending.values()) { clearTimeout(p.t); p.rej(err); } pending.clear(); }

  function call(command, params, timeout = 30000) {
    return new Promise((res, rej) => {
      if (!ws) { rej(new Error('VBET: немає з\'єднання')); return; }
      const rid = `r${++seq}`;
      const t = setTimeout(() => { pending.delete(rid); rej(new Error('VBET: немає відповіді')); }, timeout);
      pending.set(rid, { res, rej, t });
      ws.send(JSON.stringify({ command, params, rid }));
    });
  }

  function open() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      let s;
      try { s = new WebSocket(SOCKET); } catch (e) { ready = null; reject(e); return; }
      const fail = err => {
        if (ws === s || !ws) { ws = null; ready = null; }
        dropAll(err);
        try { s.close(); } catch {}
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error('VBET: немає відповіді')), 20000);
      s.onerror = () => { clearTimeout(timer); fail(new Error('VBET: помилка з\'єднання')); };
      s.onclose = () => { clearTimeout(timer); if (ws === s) { ws = null; ready = null; dropAll(new Error('VBET: з\'єднання закрито')); } };
      s.onmessage = e => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        const p = pending.get(m.rid);
        if (!p) return;
        pending.delete(m.rid);
        clearTimeout(p.t);
        if (m.code === 0) p.res(m.data); else p.rej(new Error(`VBET: помилка ${m.code}`));
      };
      s.onopen = () => {
        ws = s;
        call('request_session', { site_id: SITE_ID, language: 'eng' }, 15000)
          .then(() => { clearTimeout(timer); resolve(); }, err => { clearTimeout(timer); fail(err); });
      };
    });
    return ready;
  }

  async function get(what, where) {
    await open();
    const d = await call('get', { source: 'betting', what, where });
    return (d && d.data) || {};
  }

  // Усі вкладені об'єкти game з відповіді (з назвою турніру й регіону, якщо вони є).
  function games(d) {
    const out = [];
    const walkComp = (c, region) => { for (const g of Object.values(c.game || {})) out.push({ g, comp: c.name, region }); };
    for (const r of Object.values(d.region || {})) for (const c of Object.values(r.competition || {})) walkComp(c, r.name);
    for (const c of Object.values(d.competition || {})) walkComp(c, '');
    for (const g of Object.values(d.game || {})) out.push({ g, comp: '', region: '' });
    return out;
  }

  // Усі футбольні матчі в лайві → [SC.slimLive].
  async function live() {
    const d = await get(
      { region: ['name'], competition: ['id', 'name'], game: ['id', 'team1_name', 'team2_name', 'start_ts', 'info', 'stats', 'last_event'] },
      { sport: { alias: 'Soccer' }, game: { type: 1 } },
    );
    return games(d).map(x => SC.slimLive(x.g, x.comp, x.region)).filter(Boolean);
  }

  // Ринки голів, кутових і жовтих для матчів ids → Map(id → book).
  async function books(ids) {
    const out = new Map();
    if (!ids.length) return out;
    const d = await get(
      { game: ['id'], market: ['type', 'base'], event: ['type', 'name', 'price', 'base'] },
      { sport: { alias: 'Soccer' }, game: { id: { '@in': ids } }, market: { type: { '@in': SC.MARKET_TYPES } } },
    );
    for (const x of games(d)) out.set(x.g.id, SC.book(x.g));
    return out;
  }

  // Офіційні результати розрахунку ринків матчу (як VBET розрахував ставки): [{ line_name, events: { event_name: [...] } }].
  async function results(id) {
    await open();
    const d = await call('get_results', { game_id: id });
    return (d && d.lines && d.lines.line) || [];
  }

  const close = () => { if (ws) try { ws.close(); } catch {} ws = null; ready = null; };
  return { live, books, results, close };
})();
