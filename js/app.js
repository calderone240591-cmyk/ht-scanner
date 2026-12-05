// Сторінка сканера. Лайв — напряму з VBET кожні LIVE_MS (перерви, кутові, жовті, кф зараз).
// xG 1-го тайму, зафіксовані рекомендації й статистика — із серверного журналу (tools/worker.js).
(() => {
  const { CFG, TYPES, TYPE_ORDER } = SC;
  const LIVE_MS = 8000, JOURNAL_MS = 30000;
  const COLORS = { itb: '#338ced', tb: '#e76624', cor: '#00a888', yc: '#d28e05' };
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (v, d = 2) => (v == null || !isFinite(v) ? '—' : Number(v).toFixed(d));
  const money = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('uk-UA', { maximumFractionDigits: 0 })}`;
  const sum = p => (p ? p[0] + p[1] : null);
  const pad = n => String(n).padStart(2, '0');
  const dt = s => { const d = new Date(s * 1000); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const ago = s => { const x = Math.max(0, Math.round(Date.now() / 1000 - s)); return x < 60 ? `${x} с тому` : x < 3600 ? `${Math.round(x / 60)} хв тому` : `${Math.round(x / 3600)} год тому`; };

  const state = {
    tab: 'live', live: [], liveAt: 0, liveErr: null, books: new Map(),
    journal: null, journalAt: 0, journalErr: null,
    period: 'all', type: 'all', quietOpen: false,
  };

  // ---------- назви ставок ----------
  const betLabel = b => {
    const line = b.line == null ? '' : ` ${b.line}`;
    if (b.type === 'itb') return `ІТБ${b.team}${line}`;
    return `${TYPES[b.type].name}${line}`;
  };
  const teamOf = (b, home, away) => (b.type === 'itb' ? (b.team === 1 ? home : away) : '');
  const resChip = b => {
    if (!b.res) return '<span class="chip run">в грі</span>';
    if (b.res === 'none') return '<span class="chip muted">лінії не було</span>';
    if (b.res === 'void') return '<span class="chip muted">немає даних</span>';
    const s = Number(b.res);
    const cls = s > 0 ? 'win' : s < 0 ? 'lose' : 'push';
    const icon = s > 0 ? '✓' : s < 0 ? '✕' : '↺';
    return `<span class="chip ${cls}">${icon} ${SC.RES[b.res]}</span>`;
  };

  // ---------- журнал ----------
  // Звичайно — raw.githubusercontent (кеш CDN до 5 хв). Поки на перерві є матч, що чекає xG, — GitHub API:
  // він віддає свіжу версію, а повторні запити браузер робить з ETag (відповідь 304 не витрачає ліміт 60/год).
  // Ліміт вичерпано — до кінця години знову raw.
  const API = 'https://api.github.com/repos/calderone240591-cmyk/ht-scanner/contents/journal.json?ref=journal';
  let apiBlockedUntil = 0, lastJournalFetch = 0;
  const needFresh = () => {
    const ht = (state.journal && state.journal.ht) || {};
    return state.live.filter(SC.isCandidate).some(m => !ht[m.id] || (ht[m.id].fm && !ht[m.id].xg));
  };
  async function fetchJournal() {
    if (SC.demo) return { ...SC.demo.journal, updatedAt: SC.demo.journal.updatedAt };
    const custom = new URLSearchParams(location.search).get('journal');
    // Завжди спершу API (свіжа версія; повтори з ETag → 304 не витрачають ліміт), raw — лише коли ліміт вичерпано.
    if (!custom && Date.now() > apiBlockedUntil) {
      try {
        const r = await fetch(API, { headers: { Accept: 'application/vnd.github.raw+json' }, cache: 'no-cache' });
        if (r.ok) return r.json();
        const reset = Number(r.headers.get('X-RateLimit-Reset'));
        apiBlockedUntil = reset ? reset * 1000 : Date.now() + 15 * 60000;
      } catch {}
    }
    const src = custom || CFG.JOURNAL;
    const r = await fetch(`${src}${src.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`журнал: ${r.status}`);
    return r.json();
  }
  async function loadJournal(force) {
    const gap = needFresh() ? 15000 : JOURNAL_MS;
    if (!force && Date.now() - lastJournalFetch < gap - 500) return;
    lastJournalFetch = Date.now();
    try {
      let j = await fetchJournal();
      // Кеш raw міг віддати журнал старої версії — питаємо свіжий через API.
      if (j.version !== CFG.VERSION && !SC.demo && Date.now() > apiBlockedUntil) {
        try { const r = await fetch(API, { headers: { Accept: 'application/vnd.github.raw+json' }, cache: 'no-cache' }); if (r.ok) j = await r.json(); } catch {}
      }
      if (j.version !== CFG.VERSION) {
        if (state.journal && state.journal.version !== CFG.VERSION) state.journal = null;
        throw new Error('журнал оновлюється');
      }
      // raw може бути старішим за вже отриманий з API — не відкочуємось.
      if (state.journal && state.journal.updatedAt > j.updatedAt) return;
      const changed = !state.journal || state.journal.updatedAt !== j.updatedAt;
      const first = !state.journal;
      state.journal = j; state.journalAt = Date.now(); state.journalErr = null;
      if (first) loadLive();   // ринки матчів 2-го тайму можна взяти лише знаючи журнал перерв
      if (changed) { renderLive(); if (state.tab === 'stats') renderStats(); }
    } catch (e) { state.journalErr = e.message; }
    renderFeeds();
  }

  // ---------- лайв VBET ----------
  let liveBusy = false, liveAgain = false;
  async function loadLive() {
    if (liveBusy) { liveAgain = true; return; }   // повторимо одразу після поточного
    liveBusy = true;
    try {
      const live = await SC.swarm.live();
      const htJ = (state.journal && state.journal.ht) || {};
      const ids = live.filter(m => SC.isCandidate(m) || (SC.isSecondHalf(m) && htJ[m.id])).map(m => m.id);
      state.books = ids.length ? await SC.swarm.books(ids) : new Map();
      state.live = live; state.liveAt = Date.now(); state.liveErr = null;
    } catch (e) { state.liveErr = e.message; SC.swarm.close(); }
    liveBusy = false;
    renderFeeds();
    renderLive();
    if (liveAgain) { liveAgain = false; loadLive(); }
  }

  // Матчі лайву лише в турнірах сканера — їх рахує кнопка і показує телепрограма.
  const scannedLive = () => state.live.filter(m => SC.allowed(m.comp, m.region, m.home, m.away));
  const matchesWord = n => {
    const d = n % 10, h = n % 100;
    return `${n} ${d === 1 && h !== 11 ? 'матч' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'матчі' : 'матчів'}`;
  };

  function renderFeeds() {
    const j = state.journal;
    const vbOk = !state.liveErr && state.liveAt;
    const srvAt = j && j.updatedAt ? Date.parse(j.updatedAt) / 1000 : 0;
    const srvOk = srvAt && Date.now() / 1000 - srvAt < 300;
    $('#feeds').innerHTML = `
      <button type="button" class="feed live-btn ${vbOk ? 'ok' : 'bad'}" data-guide aria-haspopup="dialog" aria-expanded="${guideOpen}" title="${esc(state.liveErr || 'Матчі лайву в турнірах сканера, з рахунком')}"><i></i>VBET лайв · ${vbOk ? matchesWord(scannedLive().length) : esc(state.liveErr || 'зʼєднання…')}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3"/></svg></button>
      <span class="feed ${srvOk ? 'ok' : srvAt ? 'warn' : 'bad'}" title="${esc(state.journalErr || '')}"><i></i>Сервер xG · ${srvAt ? ago(srvAt) : esc(state.journalErr || 'завантаження…')}</span>`;
  }

  // ---------- вкладка «Лайв» ----------
  const jBets = () => (state.journal ? Object.values(state.journal.bets) : []);

  function statLine(label, pair, ok, extra = '') {
    const v = pair ? `<b>${sum(pair)}</b> <span class="dim">(${pair[0]}–${pair[1]})</span>` : '<span class="dim">немає даних</span>';
    return `<div class="st ${ok === true ? 'hit' : ok === false ? 'miss' : 'na'}"><span class="k">${label}</span><span class="v">${v}</span>${extra}</div>`;
  }
  // xG перерви: справжній (FotMob) або оцінка за статистикою VBET — з позначкою «≈».
  const xgNow = m => SC.effXg(state.journal && state.journal.ht[m.id], SC.estXg(m), Date.now() / 1000);
  const xgText = ex => ex.xg.map(x => `<b class="${x > CFG.XG_MIN ? 'pos' : ''}">${fmt(x)}</b>`).join(' <span class="dim">–</span> ');
  function xgLine(m, ex, ok) {
    const r = state.journal && state.journal.ht[m.id];
    let v, k = 'xG', title = '';
    if (ex) { v = xgText(ex); if (SC.isEst(ex.src)) { k = 'xG ≈ оцінка'; title = SC.XG_SRC[ex.src]; } }
    else if (!r) v = '<span class="dim">сервер шукає…</span>';
    else if (r.fm && !r.noXg) v = '<span class="dim">чекаємо FotMob…</span>';
    else v = '<span class="dim">немає даних</span>';
    return `<div class="st ${ok === true ? 'hit' : ok === false ? 'miss' : 'na'}" title="${esc(title)}"><span class="k">${k}</span><span class="v">${v}</span></div>`;
  }
  const srcMark = () => '';   // фільтр голів тепер за ударами — позначка «xG≈» більше не потрібна
  const xgNote = ex => (ex ? `<span class="d">xG${SC.isEst(ex.src) ? '≈' : ''} ${fmt(ex.xg[0])}–${fmt(ex.xg[1])}</span>` : '');
  // Квадрат фільтра ринку: пройдено — зелена галочка, ні — червоний хрестик, даних немає — «…».
  const filterBox = (t, name, ok, cond) => `<div class="fq ${ok === true ? 'on' : ok === false ? 'off' : 'na'}" title="${esc(cond.replace('<br>', ' '))}">
      <span class="fq-n"><span class="dot" style="background:${COLORS[t]}"></span>${name}</span>
      <span class="fq-i">${ok === true ? '✓' : ok === false ? '✕' : '…'}</span>
      <span class="fq-c">${cond}</span></div>`;
  const filterBadge = (ok, text) => `<span class="fb ${ok === true ? 'on' : ok === false ? 'off' : 'na'}">${ok === true ? '✓' : ok === false ? '✕' : '…'} ${text}</span>`;

  function htCard(m) {
    const ex = xgNow(m);
    const r0 = state.journal && state.journal.ht[m.id];
    const h = { sot: SC.sot1(r0, m), shots: SC.shots1(r0, m), xg: ex ? ex.xg : null, c: m.c, y: m.y };
    const f = SC.filters(h);
    const book = state.books.get(m.id);
    const recs = SC.recs(h, book);
    // Якщо сервер уже зафіксував лінії групи — показуємо саме їх (з поточним кф), інакше — що радить VBET зараз.
    const savedAll = jBets().filter(b => b.gid === m.id);
    const grps = [...new Set(recs.map(r => r.grp).concat(savedAll.map(SC.grpOf)))];
    const items = [];
    for (const g of grps) {
      const saved = savedAll.filter(b => SC.grpOf(b) === g).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
      const gr = recs.filter(r => r.grp === g);
      if (saved.length) saved.forEach(b => items.push({ b, rec: b, cur: (gr.find(r => r.line === b.line) || {}).odds ?? SC.oddsAt(book, g, b.line) }));
      else gr.forEach(rec => items.push({ b: null, rec, cur: rec.odds }));
    }
    const rows = items.map(({ b, rec, cur }) => {
      const team = teamOf(rec, m.home, m.away);
      return `<tr>
        <td><span class="dot" style="background:${COLORS[rec.type]}"></span>${esc(betLabel(rec))}${team ? ` <span class="dim">${esc(team)}</span>` : ''}</td>
        <td class="num">${b && b.odds ? `<b>${fmt(b.odds)}</b>` : '<span class="dim">—</span>'}</td>
        <td class="num">${cur ? fmt(cur) : b ? '<span class="dim">—</span>' : (rec.type === 'cor' || rec.type === 'yc') && m.ht
          ? '<span class="dim" title="VBET закрив ринок на перерву; сервер візьме кф на початку 2-го тайму">закрито на перерву</span>'
          : `<span class="dim">немає кф від ${fmt(CFG.MIN_ODDS)}</span>`}</td></tr>`;
    }).join('');
    return `<article class="card ht">
      <div class="card-h"><span class="lg">${esc(m.region ? `${m.region} · ` : '')}${esc(m.comp)}</span><span class="badge ht">Перерва</span></div>
      <div class="teams"><span class="tm">${esc(m.home)}</span><span class="sc">0 : 0</span><span class="tm r">${esc(m.away)}</span></div>
      <div class="stats s4">${statLine('У площину', h.sot, f.tbSot || f.itb, xgNote(ex))}${statLine('Удари', h.shots, f.tbShots, r0 && r0.af && r0.af.shots ? '<span class="d">API-Football</span>' : '')}${statLine('Кутові', m.c, f.cor)}${statLine('Жовті', m.y, f.yc)}</div>
      <div class="fbx">${filterBox('tb', 'ТБ', f.tb, `площина ≥ ${CFG.TB_SOT_MIN}<br>або удари ≥ ${CFG.TB_SHOTS_MIN}`)}${filterBox('itb', 'ІТБ', f.itb, `площина ≥ ${CFG.ITB_SOT_MIN}<br>в однієї`)}${filterBox('cor', 'Кутові', f.cor, `≤ ${CFG.CORNERS_MAX}<br>за 1-й тайм`)}${filterBox('yc', 'Жовті', f.yc, `≤ ${CFG.YELLOW_MAX}<br>за 1-й тайм`)}</div>
      ${recs.length ? `<table class="recs"><thead><tr><th>Рекомендація</th><th class="num" title="Кф, зафіксований сервером для статистики">Кф фікс.</th><th class="num">Кф зараз</th></tr></thead><tbody>${rows}</tbody></table>`
        : '<p class="empty-s">Фільтри поки не виконані.</p>'}
    </article>`;
  }

  // Чинні рекомендації 2-го тайму на кутові/жовті: фільтр перерви пройдено, і кількість відтоді не змінилась.
  // Лінія й кф — поточні з VBET.
  function h2Recs(m) {
    const r = state.journal && state.journal.ht[m.id];
    if (!r || !SC.isSecondHalf(m)) return [];
    return SC.recs({ xg: null, c: r.c, y: r.y }, state.books.get(m.id), { c: m.c, y: m.y }).filter(x => SC.h2Active(x.type, r, m));
  }

  // Які види рекомендацій ще діють у 2-му таймі.
  function h2Types(m) {
    const out = new Set();
    const r = state.journal && state.journal.ht[m.id];
    if (!r) return out;
    const f = SC.filters({ sot: SC.sot1(r), shots: SC.shots1(r), c: r.c, y: r.y });
    const has = t => jBets().some(b => b.gid === m.id && b.type === t);
    if (m.score && m.score[0] === 0 && m.score[1] === 0) { if (f.tb || has('tb')) out.add('tb'); if (f.itb || has('itb')) out.add('itb'); }
    if (f.cor && SC.h2Active('cor', r, m)) out.add('cor');
    if (f.yc && SC.h2Active('yc', r, m)) out.add('yc');
    return out;
  }

  // Коли VBET відкрив ринки кутових і жовтих (за записом сервера).
  function mkLine(r) {
    if (!r || !r.mk) return '';
    const t = k => (r.mk[k] == null ? 'не було' : r.mk[k] === 'HT' ? 'з перерви' : `з ${r.mk[k]}'`);
    return `<p class="mk dim small">Ринки VBET: кутові — ${t('cor')} · жовті — ${t('yc')}</p>`;
  }

  function goCard(gid, bets, active = true) {
    const m = state.live.find(x => x.id === gid);
    const g = m ? { state: m.state, min: m.minute, score: m.score, c: m.c, y: m.y } : (state.journal.games || {})[gid];
    const r = state.journal && state.journal.ht[gid];
    const b0 = bets[0] || { home: m.home, away: m.away, comp: m.comp, region: m.region, h: r ? { xg: r.xg || (r.est && r.est.xg), xgSrc: r.xg ? 'fotmob' : r.est && r.est.src, c: r.c, y: r.y } : null };
    const live = !!m;
    const snap = g || {};
    const recNow = m ? h2Recs(m) : [];
    // xG 1-го тайму для плитки: з журналу перерви (справжній або оцінка), якщо в ставці його не записано.
    const exH = SC.effXg(r, r && r.est, Date.now() / 1000);
    // Фільтри 1-го тайму (з журналу перерви) — для плиток ударів і квадратів у картці 2-го тайму.
    const fg = { sot: SC.sot1(r) || (b0.h && b0.h.sot) || null, shots: SC.shots1(r) || (b0.h && b0.h.shots) || null };
    fg.f = SC.filters({ sot: fg.sot, shots: fg.shots, c: r ? r.c : null, y: r ? r.y : null });
    const h1 = { ...(b0.h || {}), ...(exH && !(b0.h && b0.h.xg) ? { xg: exH.xg, xgSrc: exH.src } : {}) };
    const need = line => (line == null ? '—' : `${Math.floor(line) + 1}+`);
    const K = { cor: 'c', yc: 'y' }, WORD = { cor: 'кутових', yc: 'жовтих' };
    const htPass = grp => !!(r && K[grp] && SC.filters({ c: r.c, y: r.y })[grp]);
    // Під зафіксованою ставкою на кутові/жовті: чи діє рекомендація зараз (і з якою лінією та кф), чи вже знята.
    const nowNote = grp => {
      if (m && !K[grp] && m.score && m.score[0] + m.score[1] > 0) return `<div class="now off">знято · гол, рахунок ${m.score[0]}:${m.score[1]}</div>`;
      if (!m || !K[grp] || !htPass(grp)) return '';
      const x = recNow.find(y => y.grp === grp);
      if (x) return `<div class="now on" title="Кількість не змінилась з перерви — рекомендація діє; лінія й кф ідуть за VBET">діє · зараз ${x.odds ? `<b>${esc(betLabel(x))}</b> · <b>${fmt(x.odds)}</b>` : `немає кф від ${fmt(CFG.MIN_ODDS)}`}</div>`;
      const now = sum(m[K[grp]]);
      return now == null ? '' : `<div class="now off">знято · ${WORD[grp]} ${now} (на перерві ${sum(r[K[grp]])})</div>`;
    };
    // Плитки кутових/жовтих: скільки з перерви й чи були зміни.
    const h2Stat = (label, grp) => {
      const pair = snap[K[grp]];
      if (!htPass(grp) || !pair) return statLine(label, pair, null);
      const d = sum(pair) - sum(r[K[grp]]);
      return statLine(label, pair, d === 0, `<span class="d">${d === 0 ? 'без змін з перерви' : `з перерви +${d}`}</span>`);
    };
    const rows = bets.map(b => {
      const n = SC.count(b, snap);
      const team = teamOf(b, b0.home, b0.away);
      return `<tr>
        <td><span class="dot" style="background:${COLORS[b.type]}"></span>${esc(betLabel(b))}${team ? ` <span class="dim">${esc(team)}</span>` : ''}${srcMark(b)}${b.res ? '' : nowNote(SC.grpOf(b))}</td>
        <td class="num">${b.odds ? fmt(b.odds) : '—'}${b.late ? ` <span class="dim small" title="VBET закрив ринок на перерві — кф узято у 2-му таймі">${b.late}'</span>` : ''}</td>
        <td class="num">${n == null ? '—' : `<b>${n}</b>`} <span class="dim">/ ${need(b.line)}</span></td>
        <td class="num">${resChip(b)}${b.how === 'early' && b.min ? ` <span class="dim">${b.min}'</span>` : ''}</td></tr>`;
    }).concat(recNow.filter(x => !bets.some(b => SC.grpOf(b) === x.grp)).map(x => {
      const n = SC.count(x, snap);
      return `<tr>
        <td><span class="dot" style="background:${COLORS[x.type]}"></span>${esc(betLabel(x))}<div class="now on">діє · без змін з перерви</div></td>
        <td class="num">${x.odds ? fmt(x.odds) : `<span class="dim">немає кф від ${fmt(CFG.MIN_ODDS)}</span>`}</td>
        <td class="num">${n == null ? '—' : `<b>${n}</b>`} <span class="dim">/ ${need(x.line)}</span></td>
        <td class="num"><span class="chip rec" title="Кількість не змінилась з перерви — рекомендація чинна; сервер зафіксує кф для статистики">рекомендація</span></td></tr>`;
    })).join('');
    const minute = live ? (m.ht ? 'Перерва' : m.minute ? `${m.minute}'` : esc(m.state)) : 'оновлення…';
    return `<article class="card go${active ? ' active' : ' off'}">
      <div class="card-h"><span class="lg">${esc(b0.region ? `${b0.region} · ` : '')}${esc(b0.comp)}</span><span class="badge ${live ? 'live' : 'wait'}">${live ? '<i></i>' : ''}${minute}</span></div>
      <div class="teams"><span class="tm">${esc(b0.home)}</span><span class="sc">${snap.score ? `${snap.score[0]} : ${snap.score[1]}` : '— : —'}</span><span class="tm r">${esc(b0.away)}</span></div>
      <div class="stats s4">${statLine('У площину', fg.sot, fg.f.tbSot || fg.f.itb, `<span class="d">1-й тайм${h1.xg ? ` · xG${SC.isEst(h1.xgSrc) ? '≈' : ''} ${fmt(h1.xg[0])}–${fmt(h1.xg[1])}` : ''}</span>`)}${statLine('Удари', fg.shots, fg.f.tbShots, '<span class="d">1-й тайм</span>')}${h2Stat('Кутові', 'cor')}${h2Stat('Жовті', 'yc')}</div>
      ${r ? `<div class="fbx">${filterBox('tb', 'ТБ', fg.f.tb, `площина ≥ ${CFG.TB_SOT_MIN}<br>або удари ≥ ${CFG.TB_SHOTS_MIN}`)}${filterBox('itb', 'ІТБ', fg.f.itb, `площина ≥ ${CFG.ITB_SOT_MIN}<br>в однієї`)}${filterBox('cor', 'Кутові', fg.f.cor, `≤ ${CFG.CORNERS_MAX}<br>за 1-й тайм`)}${filterBox('yc', 'Жовті', fg.f.yc, `≤ ${CFG.YELLOW_MAX}<br>за 1-й тайм`)}</div>` : ''}
      <table class="recs"><thead><tr><th>Ставка</th><th class="num">Кф</th><th class="num">Набрано</th><th class="num">Стан</th></tr></thead><tbody>${rows}</tbody></table>
      ${mkLine(r)}
    </article>`;
  }

  function renderLive() {
    if (state.tab !== 'live') return;
    const el = $('#tab-live');
    const cands = state.live.filter(SC.isCandidate);
    // Головний список — матчі, де є хоча б одна рекомендація з кф VBET (зараз або вже зафіксована сервером).
    const withSignal = [], noMarket = [], quiet = [];
    const savedGids = new Set(jBets().map(b => b.gid));
    for (const m of cands) {
      const ex = xgNow(m);
      const recs = SC.recs({ xg: ex ? ex.xg : null, c: m.c, y: m.y }, state.books.get(m.id));
      if (recs.some(x => x.odds) || savedGids.has(m.id)) withSignal.push(m);
      else if (recs.length) noMarket.push(m);
      else quiet.push(m);
    }
    // 2-й тайм: картка висить, поки діє хоча б один параметр (ТБ/ІТБ — 0:0; кутові/жовті — без змін з перерви).
    // Ставки, що вже втратили сенс, тут не показуємо — сервер усе одно доводить їх до результату в статистиці.
    const open = jBets().filter(b => !b.res);
    const groups = new Map();
    for (const m of state.live) {
      if (!SC.isSecondHalf(m)) continue;
      const act = h2Types(m);
      if (!act.size) continue;
      const bets = open.filter(b => b.gid === m.id);
      if (bets.length || h2Recs(m).some(x => x.odds)) groups.set(m.id, bets);
    }
    // Зафіксовані ставки, рекомендацію яких уже знято: видно до розрахунку, потім — у «Розрахованих» і статистиці.
    const htIds = new Set(cands.map(m => m.id));
    const doneGroups = new Map();
    for (const b of open) {
      if (groups.has(b.gid) || htIds.has(b.gid)) continue;
      if (!doneGroups.has(b.gid)) doneGroups.set(b.gid, []);
      doneGroups.get(b.gid).push(b);
    }
    const today = jBets().filter(b => b.res && b.settledAt > Date.now() / 1000 - 12 * 3600).sort((a, b) => b.settledAt - a.settledAt);

    el.innerHTML = `
      <div class="sec-h"><h2>Перерва 0:0 — зараз</h2><span class="cnt">${withSignal.length}</span><span class="hint">оновлення кожні ${LIVE_MS / 1000} с</span></div>
      ${withSignal.length ? `<div class="grid">${withSignal.map(htCard).join('')}</div>`
        : `<div class="empty">${state.liveAt ? 'Зараз немає матчів на перерві при 0:0 з рекомендацією, на яку VBET дає кф.' : 'Підключення до VBET…'}</div>`}
      ${noMarket.length || quiet.length ? `<details class="quiet" ${state.quietOpen ? 'open' : ''}><summary>Інші матчі на перерві 0:0: ${noMarket.length} — фільтр пройдено, але VBET не дає ринку · ${quiet.length} — фільтри не пройдено</summary><div class="grid">${noMarket.concat(quiet).map(htCard).join('')}</div></details>` : ''}
      <div class="sec-h"><h2>Другий тайм — рекомендації діють</h2><span class="cnt">${groups.size}</span><span class="hint">картка зникає, щойно гол, новий кутовий чи жовта ламають усі умови</span></div>
      ${groups.size ? `<div class="grid">${[...groups].map(([gid, bets]) => goCard(gid, bets)).join('')}</div>` : '<div class="empty">Зараз немає матчів 2-го тайму, де рекомендація ще діє.</div>'}
      ${doneGroups.size ? `<div class="sec-h"><h2>Ставки в грі — рекомендацію знято</h2><span class="cnt">${doneGroups.size}</span><span class="hint">ставку зафіксовано; чекає результату, потім — у статистиці</span></div>
        <div class="grid">${[...doneGroups].map(([gid, bets]) => goCard(gid, bets, false)).join('')}</div>` : ''}
      <div class="sec-h"><h2>Розраховані за 12 годин</h2><span class="cnt">${today.length}</span></div>
      ${today.length ? betTable(today.slice(0, 40), false) : '<div class="empty">Поки нічого.</div>'}`;
    const d = el.querySelector('details.quiet');
    if (d) d.addEventListener('toggle', () => { state.quietOpen = d.open; });
  }

  // ---------- таблиця ставок ----------
  function betTable(list, full) {
    return `<div class="tbl-wrap"><table class="bets">
      <thead><tr><th>Час</th><th>Матч</th><th>Ставка</th><th class="num">Кф</th><th class="num">Підсумок</th><th>Результат</th><th class="num">Прибуток, грн</th></tr></thead>
      <tbody>${list.map(b => {
        const team = teamOf(b, b.home, b.away);
        const how = b.how === 'early' ? `достроково${b.min ? ` ${b.min}'` : ''}` : b.how === 'fotmob' ? 'після матчу' : b.how === 'vbet' ? 'після матчу (VBET)' : b.how === 'vbetres' ? 'офіційний розрахунок VBET' : '';
        return `<tr>
          <td class="nowrap">${dt(b.at)}</td>
          <td><div class="m">${esc(b.home)} — ${esc(b.away)}</div>${full ? `<div class="dim small">${esc(b.region ? `${b.region} · ` : '')}${esc(b.comp)}</div>` : ''}</td>
          <td class="nowrap"><span class="dot" style="background:${COLORS[b.type]}"></span>${esc(betLabel(b))}${team ? ` <span class="dim small">${esc(team)}</span>` : ''}${srcMark(b)}</td>
          <td class="num">${b.odds ? fmt(b.odds) : '—'}${b.late ? ` <span class="dim small" title="VBET закрив ринок на перерві — кф узято на початку 2-го тайму">${b.late}'</span>` : ''}</td>
          <td class="num">${b.final ?? '—'}</td>
          <td>${resChip(b)}${how ? ` <span class="dim small">${how}</span>` : ''}</td>
          <td class="num ${b.profit > 0 ? 'pos' : b.profit < 0 ? 'neg' : ''}">${b.res && b.odds ? money(b.profit) : '—'}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  // ---------- вкладка «Статистика» ----------
  const PERIODS = { all: ['Весь час', Infinity], d30: ['30 днів', 30], d7: ['7 днів', 7], d1: ['Сьогодні', 1] };
  const counted = b => b.odds && ['1', '0.5', '0', '-0.5', '-1'].includes(b.res);
  const isEst = b => !!(b.h && SC.isEst(b.h.xgSrc));
  // ІТБ і ТБ: окремо ставки за справжнім xG і за оцінкою — щоб було видно, чи оцінка себе виправдовує.
  function split(L) {
    const row = (name, list) => {
      const p = list.reduce((s, b) => s + b.profit, 0);
      const w = list.filter(b => +b.res > 0).length;
      return `<div><span>${name}</span><b>${list.length}</b><span class="dim">${list.length ? `${Math.round((w / list.length) * 100)}%` : '—'}</span><em class="${p > 0 ? 'pos' : p < 0 ? 'neg' : ''}">${money(p)}</em></div>`;
    };
    return `<div class="split">${row('xG FotMob', L.filter(b => !isEst(b)))}${row('xG ≈ оцінка', L.filter(isEst))}</div>`;
  }
  // ТБ: окремо матчі, де xG за 1-й тайм теж був > порогу, і решта — чи дає xG перевагу.
  const xgHit = b => (b.h && b.h.xgHit != null ? b.h.xgHit : !!(b.h && b.h.xg && b.h.xg.some(v => v > CFG.XG_MIN)));
  function splitTb(L) {
    const row = (name, list) => {
      const p = list.reduce((s, b) => s + b.profit, 0);
      const w = list.filter(b => +b.res > 0).length;
      return `<div><span>${name}</span><b>${list.length}</b><span class="dim">${list.length ? `${Math.round((w / list.length) * 100)}%` : '—'}</span><em class="${p > 0 ? 'pos' : p < 0 ? 'neg' : ''}">${money(p)}</em></div>`;
    };
    return `<div class="split">${row(`xG &gt; ${CFG.XG_MIN}`, L.filter(xgHit))}${row('без xG-сигналу', L.filter(b => !xgHit(b)))}</div>`;
  }

  // Розбивка за країнами або чемпіонатами: розраховані ставки періоду (+ скільки ще в грі), окремо за видом рекомендації.
  function geoPanel(bets) {
    const by = state.geo || 'country', gt = state.gtype || 'all';
    const keyOf = b => (by === 'country' ? (b.region || '—') : `${b.region ? `${b.region} · ` : ''}${b.comp || '—'}`);
    const pick = b => gt === 'all' || b.type === gt;
    const rows = new Map();
    const row = k => rows.get(k) || rows.set(k, { k, n: 0, w: 0, l: 0, p: 0, profit: 0, odds: 0, open: 0, t: {} }).get(k);
    for (const b of bets) {
      if (!pick(b)) continue;
      const r = row(keyOf(b)), s = +b.res;
      r.n++; r.profit += b.profit; r.odds += b.odds;
      if (s > 0) r.w++; else if (s < 0) r.l++; else r.p++;
      r.t[b.type] = (r.t[b.type] || 0) + b.profit;
    }
    for (const b of jBets()) if (!b.res && pick(b)) row(keyOf(b)).open++;
    const list = [...rows.values()].sort((a, b) => b.profit - a.profit || b.n - a.n);
    const maxAbs = Math.max(1, ...list.map(r => Math.abs(r.profit)));
    const body = list.map(r => {
      const roi = r.n ? (r.profit / (r.n * CFG.STAKE)) * 100 : null;
      const wpx = Math.round((Math.abs(r.profit) / maxAbs) * 100);
      const types = TYPE_ORDER.filter(t => r.t[t] != null).map(t =>
        `<span class="gt" title="${TYPES[t].name}"><span class="dot" style="background:${COLORS[t]}"></span>${money(r.t[t])}</span>`).join('');
      return `<tr>
        <td><div class="m">${esc(r.k)}</div>${gt === 'all' && types ? `<div class="gts">${types}</div>` : ''}</td>
        <td class="num">${r.n}</td>
        <td class="num">${r.w} / ${r.l} / ${r.p}</td>
        <td class="num">${r.n ? `${Math.round((r.w / r.n) * 100)}%` : '—'}</td>
        <td class="num">${r.n ? fmt(r.odds / r.n) : '—'}</td>
        <td class="num"><div class="gbar"><i class="${r.profit >= 0 ? 'p' : 'n'}" style="width:${wpx}%"></i></div><b class="${r.profit > 0 ? 'pos' : r.profit < 0 ? 'neg' : ''}">${money(r.profit)}</b></td>
        <td class="num">${roi == null ? '—' : `${roi.toFixed(1)}%`}</td>
        <td class="num">${r.open || '<span class="dim">—</span>'}</td></tr>`;
    }).join('');
    return `<div class="panel">
      <div class="panel-h"><h3>За країнами та чемпіонатами</h3>
        <div class="seg" data-k="geo"><button data-v="country" class="${by === 'country' ? 'on' : ''}">Країни</button><button data-v="comp" class="${by === 'comp' ? 'on' : ''}">Чемпіонати</button></div>
        <div class="seg" data-k="gtype"><button data-v="all" class="${gt === 'all' ? 'on' : ''}">Усі</button>${TYPE_ORDER.map(t => `<button data-v="${t}" class="${gt === t ? 'on' : ''}"><span class="dot" style="background:${COLORS[t]}"></span>${TYPES[t].name}</button>`).join('')}</div>
      </div>
      ${list.length ? `<div class="tbl-wrap"><table class="bets geo"><thead><tr><th>${by === 'country' ? 'Країна / регіон' : 'Чемпіонат'}</th><th class="num">Ставок</th><th class="num">В / П / Пов</th><th class="num">Прохід</th><th class="num">Сер. кф</th><th class="num">Прибуток, грн</th><th class="num">ROI</th><th class="num">В грі</th></tr></thead><tbody>${body}</tbody></table></div>`
        : '<div class="empty">Ще немає ставок для розбивки.</div>'}
      <p class="dim small" style="margin:8px 2px 0">Розраховані ставки за обраний період; «В грі» — зафіксовані, що чекають результату. Ставка ${CFG.STAKE} грн, ROI — прибуток до суми ставок.</p>
    </div>`;
  }

  function renderStats() {
    const el = $('#tab-stats');
    const days = PERIODS[state.period][1];
    const from = days === Infinity ? 0 : Date.now() / 1000 - days * 86400;
    const settled = jBets().filter(b => b.res && b.at >= from);
    const bets = settled.filter(counted).sort((a, b) => a.settledAt - b.settledAt);
    const noLine = settled.filter(b => b.res === 'none' || b.res === 'void').length;

    const agg = t => {
      const L = bets.filter(b => b.type === t);
      const profit = L.reduce((s, b) => s + b.profit, 0);
      const w = L.filter(b => +b.res > 0).length, l = L.filter(b => +b.res < 0).length, p = L.length - w - l;
      return { L, n: L.length, profit, w, l, p, roi: L.length ? (profit / (L.length * CFG.STAKE)) * 100 : null,
        hit: L.length ? (w / L.length) * 100 : null, avg: L.length ? L.reduce((s, b) => s + b.odds, 0) / L.length : null };
    };
    const A = Object.fromEntries(TYPE_ORDER.map(t => [t, agg(t)]));
    const totalP = bets.reduce((s, b) => s + b.profit, 0);

    const tiles = TYPE_ORDER.map(t => {
      const a = A[t], bank = CFG.BANK + a.profit;
      return `<div class="tile" style="--c:${COLORS[t]}">
        <div class="tile-h"><span class="dot" style="background:${COLORS[t]}"></span>${TYPES[t].name}<span class="dim small">${t === 'tb' ? `у площину ≥ ${CFG.TB_SOT_MIN} / ударів ≥ ${CFG.TB_SHOTS_MIN}` : t === 'itb' ? `у площину ≥ ${CFG.ITB_SOT_MIN} в однієї` : t === 'cor' ? `кутових ≤ ${CFG.CORNERS_MAX}` : `жовтих ≤ ${CFG.YELLOW_MAX}`}</span></div>
        <div class="bank">${bank.toLocaleString('uk-UA', { maximumFractionDigits: 0 })} <small>грн</small></div>
        <div class="delta ${a.profit > 0 ? 'pos' : a.profit < 0 ? 'neg' : ''}">${a.profit > 0 ? '▲' : a.profit < 0 ? '▼' : '•'} ${money(a.profit)} грн · ROI ${a.roi == null ? '—' : `${a.roi.toFixed(1)}%`}</div>
        <dl><div><dt>Ставок</dt><dd>${a.n}</dd></div><div><dt>В / П / Пов</dt><dd>${a.w} / ${a.l} / ${a.p}</dd></div>
        <div><dt>Прохід</dt><dd>${a.hit == null ? '—' : `${a.hit.toFixed(0)}%`}</dd></div><div><dt>Сер. кф</dt><dd>${fmt(a.avg)}</dd></div></dl>
      </div>`;
    }).join('');

    const tableList = settled.filter(b => state.type === 'all' || b.type === state.type).sort((a, b) => b.settledAt - a.settledAt);
    el.innerHTML = `
      <div class="filters">
        <div class="seg" data-k="period">${Object.entries(PERIODS).map(([k, [n]]) => `<button data-v="${k}" class="${state.period === k ? 'on' : ''}">${n}</button>`).join('')}</div>
        <span class="hint">Депозит ${CFG.BANK.toLocaleString('uk-UA')} грн на кожну рекомендацію окремо · ставка ${CFG.STAKE} грн</span>
      </div>
      <div class="tiles">${tiles}</div>
      <div class="summary">Разом: <b class="${totalP > 0 ? 'pos' : totalP < 0 ? 'neg' : ''}">${money(totalP)} грн</b> за ${bets.length} ставок${noLine ? ` · без лінії / без даних: ${noLine} (не враховано)` : ''}</div>
      ${geoPanel(bets)}
      <div class="panel"><div class="panel-h"><h3>Банк за рекомендаціями</h3><span class="hint">грн · по горизонталі — номер розрахованої ставки</span></div>${chart(A)}</div>
      <div class="panel">
        <div class="panel-h"><h3>Ставки</h3>
          <div class="seg" data-k="type"><button data-v="all" class="${state.type === 'all' ? 'on' : ''}">Усі</button>${TYPE_ORDER.map(t => `<button data-v="${t}" class="${state.type === t ? 'on' : ''}"><span class="dot" style="background:${COLORS[t]}"></span>${TYPES[t].name}</button>`).join('')}</div>
          <button class="btn" id="csv">CSV</button></div>
        ${tableList.length ? betTable(tableList.slice(0, 500), true) : '<div class="empty">Ще немає розрахованих ставок. Сервер фіксує рекомендації на перерві й розраховує їх після матчу.</div>'}
      </div>`;

    el.querySelectorAll('.seg').forEach(seg => seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      state[seg.dataset.k] = b.dataset.v; renderStats();
    }));
    el.querySelector('#csv').addEventListener('click', () => csv(tableList));
    bindChart(el);
  }

  // ---------- графік банку ----------
  const W = 1200, H = 320, PL = 56, PR = 90, PT = 14, PB = 28;
  let chartData = null;
  function chart(A) {
    const series = TYPE_ORDER.map(t => {
      let bank = CFG.BANK;
      const pts = [[0, bank]];
      A[t].L.forEach((b, i) => { bank += b.profit; pts.push([i + 1, bank]); });
      return { t, pts };
    });
    const maxN = Math.max(1, ...series.map(s => s.pts.length - 1));
    const vals = series.flatMap(s => s.pts.map(p => p[1]));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const padV = Math.max(50, (hi - lo) * 0.12); lo -= padV; hi += padV;
    const x = i => PL + (i / maxN) * (W - PL - PR), y = v => PT + (1 - (v - lo) / (hi - lo)) * (H - PT - PB);
    chartData = { series, maxN, x, y };
    const step = niceStep((hi - lo) / 4);
    let grid = '';
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      grid += `<line x1="${PL}" x2="${W - PR}" y1="${y(v)}" y2="${y(v)}" class="${Math.abs(v - CFG.BANK) < 1e-6 ? 'base' : 'grid'}"/><text x="${PL - 8}" y="${y(v) + 4}" class="ax" text-anchor="end">${Math.round(v).toLocaleString('uk-UA')}</text>`;
    }
    const xt = [0, Math.round(maxN / 2), maxN].filter((v, i, a) => a.indexOf(v) === i).map(i => `<text x="${x(i)}" y="${H - 8}" class="ax" text-anchor="middle">${i}</text>`).join('');
    // Підписи на кінцях ліній; розсуваємо, щоб не налазили.
    const ends = series.map(s => ({ t: s.t, yy: y(s.pts[s.pts.length - 1][1]), xx: x(s.pts.length - 1) })).sort((a, b) => a.yy - b.yy);
    for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 14) ends[i].yy = ends[i - 1].yy + 14;
    const lines = series.map(s => `<path d="${s.pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')}" stroke="${COLORS[s.t]}" class="ln"/>`).join('');
    const labels = ends.map(e => `<text x="${W - PR + 8}" y="${e.yy + 4}" class="lbl">${TYPES[e.t].name}</text><circle cx="${e.xx}" cy="${y(series.find(s => s.t === e.t).pts.slice(-1)[0][1])}" r="4" fill="${COLORS[e.t]}" stroke="#141a22" stroke-width="2"/>`).join('');
    return `<div class="legend">${TYPE_ORDER.map(t => `<span><i style="background:${COLORS[t]}"></i>${TYPES[t].name}</span>`).join('')}</div>
      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Банк за рекомендаціями">
        ${grid}${xt}
        ${lines}${labels}<line class="cross" x1="0" x2="0" y1="${PT}" y2="${H - PB}" visibility="hidden"/>
        <rect class="hit" x="${PL}" y="${PT}" width="${W - PL - PR}" height="${H - PT - PB}" fill="transparent"/>
      </svg>`;
  }
  function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw || 1)); const n = raw / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; }
  function bindChart(el) {
    const svg = el.querySelector('svg.chart'); if (!svg || !chartData) return;
    const tip = $('#tip'), cross = svg.querySelector('.cross');
    const move = e => {
      const r = svg.getBoundingClientRect();
      const sx = ((e.clientX - r.left) / r.width) * W;
      const { maxN, x } = chartData;
      const i = Math.max(0, Math.min(maxN, Math.round(((sx - PL) / (W - PL - PR)) * maxN)));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      tip.innerHTML = `<div class="tip-h">Після ставки №${i}</div>${chartData.series.map(s => {
        const p = s.pts[Math.min(i, s.pts.length - 1)];
        return `<div><i style="background:${COLORS[s.t]}"></i>${TYPES[s.t].name}<b>${Math.round(p[1]).toLocaleString('uk-UA')}</b></div>`;
      }).join('')}`;
      tip.hidden = false;
      const tx = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14);
      tip.style.left = `${tx}px`; tip.style.top = `${e.clientY + 14}px`;
    };
    const hit = svg.querySelector('.hit');
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  }

  function csv(list) {
    const head = ['Час', 'Турнір', 'Господарі', 'Гості', 'Ставка', 'Лінія', 'Кф', 'xG 1т', 'Джерело xG', 'Кутові 1т', 'Жовті 1т', 'Підсумок', 'Результат', 'Як розраховано', 'Прибуток'];
    const rows = list.map(b => [dt(b.at), `${b.region ? `${b.region} · ` : ''}${b.comp}`, b.home, b.away, betLabel(b).replace(/ [\d.]+$/, ''), b.line ?? '', b.odds ?? '',
      b.h && b.h.xg ? b.h.xg.join('-') : '', b.h && b.h.xgSrc ? SC.XG_SRC[b.h.xgSrc] : '', b.h && b.h.c ? sum(b.h.c) : '', b.h && b.h.y ? sum(b.h.y) : '', b.final ?? '',
      SC.RES[b.res] || b.res, b.how || '', b.profit ?? '']);
    const text = [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }));
    a.download = `skaner-0-0-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- вкладка «Правила» ----------
  function renderRules() {
    $('#tab-rules').innerHTML = `<div class="panel rules">
      <h3>Які матчі потрапляють у сканер</h3>
      <p>Матчі лайву VBET, які пішли на перерву з рахунком <b>0:0</b>, лише в таких турнірах:</p>
      <p><b>30 топ-чемпіонатів:</b> ${SC.TOP_LEAGUES.map(s => esc(s.replace('|', ' · '))).join(', ')}.<br>
      <b>Кубки ${SC.TOP_COUNTRIES.length} країн цих ліг:</b> усі національні кубки, кубки ліг і суперкубки (Кубок Англії, Кубок ліги, DFB Pokal, Кубок Італії, Кубок Іспанії, Кубок Франції тощо), крім кубків нижчих дивізіонів і молоді.<br>
      <b>Єврокубки:</b> Ліга чемпіонів, Ліга Європи, Ліга конференцій (з кваліфікацією), Суперкубок УЄФА, клубні турніри ФІФА.<br>
      <b>Збірні й товариські:</b> чемпіонат світу й відбір, Ліга націй, Євро, Копа Америка, Кубок Африки, Кубок Азії, Золотий кубок, товариські матчі збірних і клубів.</p>
      <p>Відкидаються: жіночі матчі, молодіжні та юнацькі (U17–U23), дублі й резерв (II, B, U21-ліги), кіберфутбол і симуляції.</p>
      <h3>Фільтри (кожен окремий — вистачає одного)</h3>
      <table class="recs"><thead><tr><th>Фільтр за 1-й тайм</th><th>Рекомендація</th><th>Лінія</th></tr></thead><tbody>
        <tr><td>Ударів у площину обох команд разом ${CFG.TB_SOT_MIN} або більше <b>або</b> всіх ударів разом ${CFG.TB_SHOTS_MIN} або більше</td><td><span class="dot" style="background:${COLORS.tb}"></span>ТБ</td><td>дві лінії з кф від ${fmt(CFG.MIN_ODDS)}: 0.5 і 1.5; якщо кф на 0.5 нижче ${fmt(CFG.MIN_ODDS)} — 1.5 і 2.5</td></tr>
        <tr><td>Ударів у площину в однієї команди ${CFG.ITB_SOT_MIN} або більше</td><td><span class="dot" style="background:${COLORS.itb}"></span>ІТБ цієї команди</td><td>так само, дві лінії з кф від ${fmt(CFG.MIN_ODDS)}</td></tr>
        <tr><td>Кутових ${CFG.CORNERS_MAX} або менше</td><td><span class="dot" style="background:${COLORS.cor}"></span>ТБ кутових</td><td>основна лінія VBET на матч (кф найближчий до ${CFG.TARGET_ODDS})</td></tr>
        <tr><td>Жовтих ${CFG.YELLOW_MAX} або менше</td><td><span class="dot" style="background:${COLORS.yc}"></span>ТБ жовтих карток</td><td>основна лінія VBET на матч (кф найближчий до ${CFG.TARGET_ODDS})</td></tr>
      </tbody></table>
      <h3>Звідки дані</h3>
      <p><b>VBET</b> — лайв, рахунок, кутові, жовті й коефіцієнти; сторінка оновлює їх кожні ${LIVE_MS / 1000} с. <b>FotMob</b> — справжній xG за 1-й тайм; його рахують лише в топ-лігах (АПЛ, Ла Ліга, Серія А, Бундесліга, Ліга 1, Суперліга Туреччини, MLS тощо).</p>
      <h3>xG (лише для довідки)</h3>
      <p>xG фільтром більше не є — його показано в плитці ударів для довідки. Де FotMob xG не дає, сканер оцінює його за статистикою VBET за 1-й тайм:
      <b>xG ≈ ${SC.XG_EST.sotB}·удари в площину + ${SC.XG_EST.blk}·заблоковані + ${SC.XG_EST.corB}·кутові</b>
      (якщо заблокованих немає — ${SC.XG_EST.sot}·удари в площину + ${SC.XG_EST.cor}·кутові). Коли немає й ударів — удари рахуються з небезпечних атак: ${SC.XG_EST.daSot} удару на атаку.
      Коефіцієнти підібрано на 524 командо-таймах топ-ліг, де відомий справжній xG.</p>
      <p>Кожен фільтр дає свою рекомендацію: удари обох команд — ТБ, удари команди — ІТБ, кутові — ТБ кутових, жовті — ТБ жовтих. Якщо збіглося кілька фільтрів — рекомендуються всі відповідні ставки одразу.
      Ринки на кутові й жовті VBET теж відкриває переважно в топ-матчах: якщо фільтр пройдено, а ринку немає — матч показано окремо, і в статистику він не йде.</p>
      <p><b>Кутові й жовті у 2-му таймі.</b> На перерві VBET часто закриває ці ринки. Рекомендація діє, поки кількість кутових (жовтих) не змінилась з перерви — на будь-якій хвилині: щойно VBET відкриє ринок, вона з'являється, а лінія й кф на сторінці йдуть за VBET. Для статистики сервер фіксує кф першої появи ринку; хвилину показано біля кф. Щойно з'явився новий кутовий (жовта) — рекомендація знімається, зафіксована ставка лишається в грі.
      ТБ та ІТБ, яких не було на перерві, сервер бере на початку 2-го тайму — до ${CFG.LATE_MIN}-ї хвилини, поки 0:0.
      Кф у рекомендації — лише від ${fmt(CFG.MIN_ODDS)} (для всіх чотирьох видів). ТБ та ІТБ — дві найнижчі лінії x.5 з таким кф; лінії фіксуються один раз на перерві й більше не змінюються.</p>
      <h3>Статистика</h3>
      <p>Сервер працює цілодобово, навіть коли сторінка закрита: фіксує рекомендацію з кф VBET ще на перерві й розраховує її. Ставка, що вже зайшла в лайві, розраховується достроково; інша — після матчу за підсумком FotMob (або останнім станом VBET). Лінії з чвертю (8.25, 8.75) і цілі (9) — за азійськими правилами: половина виграшу/програшу, повернення.
      Депозит ${CFG.BANK.toLocaleString('uk-UA')} грн окремо на кожну з чотирьох рекомендацій, ставка ${CFG.STAKE} грн. Рекомендації без лінії у VBET у статистику не входять.</p>
    </div>`;
  }

  // ---------- вкладки ----------
  function showTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x.dataset.tab === tab)));
    document.querySelectorAll('.tab').forEach(s => { s.hidden = s.id !== `tab-${tab}`; });
    if (tab === 'live') renderLive(); else if (tab === 'stats') renderStats(); else renderRules();
  }
  // ---------- «телепрограма»: усі матчі лайву з рахунком на момент натискання ----------
  let guideOpen = false;
  const guideEl = $('#guide');
  function renderGuide() {
    const now = new Date();
    // Лише турніри сканера — решта (інші ліги, жінки, молодь, дублі) не показується.
    const scanned = scannedLive();
    const byComp = list => {
      const g = new Map();
      for (const m of list) { const k = `${m.region ? `${m.region} · ` : ''}${m.comp}`; if (!g.has(k)) g.set(k, []); g.get(k).push(m); }
      return [...g].sort((a, b) => a[0].localeCompare(b[0]));
    };
    const minute = m => (m.ht ? '<span class="g-ht">Перерва</span>' : SC.isSecondHalf(m) || m.minute ? `<span class="g-min">${m.minute ? `${m.minute}'` : esc(m.state)}</span>` : `<span class="g-min dim">${esc(m.state === 'notstarted' ? 'скоро' : m.state || '—')}</span>`);
    const row = m => {
      const s = m.score || [];
      const hot = SC.isCandidate(m);
      return `<li class="g-row${hot ? ' hot' : ''}">
        <span class="g-t">${minute(m)}</span>
        <span class="g-h">${esc(m.home)}</span>
        <span class="g-s">${s.length ? `${s[0]}<i>:</i>${s[1]}` : '—'}</span>
        <span class="g-a">${esc(m.away)}</span>
        <span class="g-x">${m.c ? `<span title="Кутові">⚑ ${sum(m.c)}</span>` : ''}${m.y ? `<span class="g-yc" title="Жовті"><b></b>${sum(m.y)}</span>` : ''}</span></li>`;
    };
    const comps = list => byComp(list).map(([k, ms]) =>
      `<div class="g-comp"><div class="g-ch">${esc(k)}</div><ul>${ms.sort((a, b) => (b.minute || 0) - (a.minute || 0)).map(row).join('')}</ul></div>`).join('');
    guideEl.innerHTML = `<div class="g-head">
        <div><h3>Лайв VBET</h3><p class="dim small">Станом на ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} · ${matchesWord(scanned.length)}</p></div>
        <button type="button" class="g-close" data-guide-close aria-label="Закрити">✕</button></div>
      <div class="g-body">
        <section class="g-sec in"><h4>У сканері <span class="cnt">${scanned.length}</span></h4>
          ${scanned.length ? comps(scanned) : '<p class="g-none">Зараз у лайві немає матчів топ-ліг, кубків, єврокубків чи збірних.</p>'}</section>      </div>`;
  }
  function setGuide(open) {
    guideOpen = open;
    if (open) renderGuide();
    guideEl.hidden = !open;
    document.body.classList.toggle('guide-open', open);
    renderFeeds();
  }
  document.addEventListener('click', e => {
    if (e.target.closest('[data-guide]')) { setGuide(!guideOpen); return; }
    if (guideOpen && (e.target.closest('[data-guide-close]') || !e.target.closest('#guide'))) setGuide(false);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && guideOpen) setGuide(false); });

  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
    history.replaceState(null, '', b.dataset.tab === 'live' ? location.pathname + location.search : `#${b.dataset.tab}`);
    showTab(b.dataset.tab);
  }));

  if (SC.demo) document.body.insertAdjacentHTML('afterbegin', '<div class="demo-bar">ДЕМО — вигадані дані, щоб показати, як виглядає сканер. <a href="./">Відкрити справжній сканер →</a></div>');
  renderFeeds();
  showTab(['stats', 'rules'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'live');
  loadLive(); loadJournal(true);
  setInterval(loadLive, LIVE_MS);
  setInterval(() => loadJournal(false), 5000);
  setInterval(renderFeeds, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadLive(); loadJournal(true); checkUpdate(); } });

  // Автооновлення: вийшла нова версія сайту (інша мітка ?v= у index.html) — перезавантажуємо сторінку,
  // щоб не тиснути Ctrl+F5. Не під час відкритої телепрограми.
  const myVer = ((document.querySelector('script[src*="js/app.js"]') || {}).src || '').match(/[?&]v=(\w+)/);
  async function checkUpdate() {
    if (!myVer || SC.demo || location.protocol === 'file:') return;
    try {
      const html = await (await fetch(`./?nc=${Date.now()}`, { cache: 'no-store' })).text();
      const v = html.match(/js\/app\.js\?v=(\w+)/);
      if (v && v[1] !== myVer[1] && !guideOpen) location.reload();
    } catch {}
  }
  setInterval(checkUpdate, 60000);
})();
