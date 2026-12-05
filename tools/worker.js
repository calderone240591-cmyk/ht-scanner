// Сервер сканера (GitHub Actions, .github/workflows/scan.yml). Кожні INTERVAL секунд:
//  1) бере всі футбольні матчі лайву VBET і знаходить ті, що на перерві при 0:0 (без жіночих);
//  2) для них — xG 1-го тайму з FotMob, кутові й жовті з VBET, ринки VBET;
//  3) фіксує рекомендації з кф (ще на перерві) у журнал;
//  4) стежить за 2-м таймом і розраховує ставки: достроково, щойно ставка зайшла, інакше після матчу
//     (підсумок FotMob, а якщо матчу там немає — останній знімок VBET).
// Журнал — journal.json у гілці journal; сторінка читає його для xG і статистики.
//
// Використання: node tools/worker.js <тека гілки journal> [тривалість, с] [інтервал, с]
// PUBLISH=1 — публікувати журнал (git push у гілку journal).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');

global.SC = require('../js/core.js');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'swarm.js'), 'utf8'), { filename: 'swarm.js' });
const FM = require('./fotmob.js');
const AF = require('./apif.js');
const NT = require('./notify.js');
const { CFG } = SC;
if (process.env.SIM) require(path.resolve(process.env.SIM))(SC, FM);   // тести: підміна джерел даних

const DIR = process.argv[2] || '.';
const DURATION = Math.max(0, +process.argv[3] || 0);
const INTERVAL = Math.max(10, +process.argv[4] || 30);
const PUBLISH = process.env.PUBLISH === '1';
const FILE = path.join(DIR, 'journal.json');

const sleep = s => new Promise(r => setTimeout(r, s * 1000));
const git = cmd => execSync(`git ${cmd}`, { cwd: DIR, stdio: 'pipe' }).toString();
const nowS = () => Math.floor(Date.now() / 1000);

let J = { version: CFG.VERSION, bets: {}, ht: {}, games: {} };
if (fs.existsSync(FILE)) { try { J = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {} }
// Нова версія — журнал з нуля.
if (J.version !== CFG.VERSION || !J.bets) J = { version: CFG.VERSION, bets: {}, ht: {}, games: {} };
J.ht = J.ht || {}; J.games = J.games || {};
// Записи старої версії сервера без лінії VBET — це не ставки.
for (const [id, b] of Object.entries(J.bets)) if (b.res === 'none') delete J.bets[id];
// Кутові/жовті, розраховані достроково за живим лічильником (до 01.12) у межах 6 год, — знову в гру:
// дочекаються офіційного розрахунку VBET.
for (const b of Object.values(J.bets)) {
  if ((b.type === 'cor' || b.type === 'yc') && b.how === 'early' && nowS() - (b.settledAt || 0) < 6 * 3600) {
    for (const k of ['res', 'final', 'how', 'min', 'settledAt', 'profit']) delete b[k];
    b.res = null;
  }
}
// Ставки з кф нижче MIN_ODDS — з часів до правила «кф від 1.40»: у статистику не йдуть.
for (const [id, b] of Object.entries(J.bets)) if (b.odds != null && b.odds < CFG.MIN_ODDS) delete J.bets[id];

let lastPush = 0, dirty = false, fmStatus = '', fmCheckedAt = 0, afStatus = '', afCheckedAt = 0;

function settleBet(b, n, how, min) {
  const s = SC.settle(n, b.line);
  b.res = String(s);
  b.final = n;
  b.how = how;            // early — достроково в лайві; fotmob / vbet — після матчу за підсумком
  if (min) b.min = min;
  b.settledAt = nowS();
  b.profit = b.odds ? Math.round(SC.profit(s, b.odds, CFG.STAKE) * 100) / 100 : 0;
  dirty = true;
}

async function pass() {
  const now = nowS();
  const status = { at: now };
  const fresh = [];   // ставки, зафіксовані в цьому проході (для сповіщень)
  let live = null;
  try { live = await SC.swarm.live(); status.vbet = `ok: у лайві ${live.length}`; }
  catch (e) { status.vbet = e.message; SC.swarm.close(); }
  const byId = new Map((live || []).map(m => [m.id, m]));

  // ---------- 1–3. перерва 0:0 ----------
  const cands = (live || []).filter(SC.isCandidate);
  status.ht = cands.length;
  for (const m of cands) {
    let r = J.ht[m.id];
    if (!r) { r = J.ht[m.id] = { id: m.id, comp: m.comp, region: m.region, home: m.home, away: m.away, ts: m.ts, seen: now, xg: null }; dirty = true; }
    const est = SC.estXg(m);
    if (JSON.stringify([r.c, r.y, r.est]) !== JSON.stringify([m.c, m.y, est])) { r.c = m.c; r.y = m.y; r.est = est; dirty = true; }
    r.stat = { sot: m.sot, blk: m.blk, off: m.off, da: m.da };
    r.last = now;
  }
  const needXg = cands.map(m => J.ht[m.id]).filter(r => !r.xg && now - (r.fmTried || 0) >= 40);
  if (needXg.length) {
    try {
      const before = JSON.stringify(needXg.map(r => [r.fm, r.xg]));
      await FM.attachXg(needXg);
      if (JSON.stringify(needXg.map(r => [r.fm, r.xg])) !== before) dirty = true;
      status.fotmob = 'ok';
    } catch (e) { status.fotmob = e.message; }
  }
  // Перевірка FotMob раз на 10 хв, щоб стан було видно й без перерв.
  if (status.fotmob) fmStatus = status.fotmob;
  else if (now - fmCheckedAt >= 600) {
    fmCheckedAt = now;
    try { fmStatus = `ok: ${(await FM.matches()).length} матчів`; } catch (e) { fmStatus = e.message; }
  }
  status.fotmob = fmStatus;
  // API-Football: один раз на матч перерви — удари в площину й xG за 1-й тайм (точніші за VBET; xG — справжній).
  // Ліміт 100 запитів на добу: список живих матчів кешується, на матч — один запит статистики, до 2 спроб.
  if (AF.enabled()) {
    AF.load(J.apif);
    // Раз на 30 хв — стан акаунта (не витрачає ліміт): видно, чи API пускає сервер, і скільки запитів використано.
    if (now - afCheckedAt >= 1800) {
      afCheckedAt = now;
      try { afStatus = await AF.check(); } catch (e) { afStatus = e.message; }
    }
    const needAf = cands.map(m => J.ht[m.id]).filter(r => !r.af && (r.afTries || 0) < 2 && now - (r.afTried || 0) >= 150);
    if (needAf.length) {
      try {
        const list = await AF.live();
        for (const r of needAf) {
          r.afTried = now; r.afTries = (r.afTries || 0) + 1; dirty = true;
          const f = AF.find(r, list);
          if (!f) continue;
          const st = await AF.stats(f.x.id, f.flip);
          r.af = st ? { id: f.x.id, ...st } : { id: f.x.id, none: true };
          if (st && st.xg) { r.xg = st.xg; r.xgSrc = 'apif'; }
        }
        afStatus = `ok · використано сьогодні ${AF.state().used}`;
      } catch (e) { afStatus = e.message; }
    }
    J.apif = AF.state();
    status.apif = afStatus;
  }
  // 2-й тайм: VBET на перерві часто закриває ринки кутових і карток. Рекомендацію на них беремо, щойно ринок
  // з'явиться, — поки кутових/жовтих не побільшало з перерви (SC.h2Active); ТБ/ІТБ — поки 0:0 до LATE_MIN.
  const late = (live || []).filter(m => SC.isSecondHalf(m) && J.ht[m.id] && ['tb', 'cor', 'yc'].some(t => SC.h2Active(t, J.ht[m.id], m)));
  status.late = late.length;
  const scan = cands.concat(late);
  let books = new Map();
  if (scan.length) {
    try { books = await SC.swarm.books(scan.map(m => m.id)); }
    catch (e) { status.vbet = `ринки: ${e.message}`; }
  }
  for (const m of scan) {
    const r = J.ht[m.id];
    // Пари «статистика VBET на перерві ↔ справжній xG FotMob» — для уточнення коефіцієнтів оцінки.
    if (m.ht && r.xg && !r.calib && (m.sot || m.da)) {
      (J.calib = J.calib || []).push({ id: m.id, comp: m.comp, xg: r.xg, sot: m.sot, blk: m.blk, da: m.da, c: m.c });
      if (J.calib.length > 3000) J.calib.splice(0, J.calib.length - 3000);
      r.calib = true; dirty = true;
    }
    // Коли VBET уперше дав ринок (перерва або хвилина 2-го тайму) — показується в картці.
    const bk = books.get(m.id) || {};
    r.mk = r.mk || {};
    for (const k of ['tb', 'cor', 'yc']) {
      if (!r.mk[k] && ((bk[k] || []).length || (bk[`${k}2`] || []).length)) { r.mk[k] = m.ht ? 'HT' : (m.minute || 46); dirty = true; }
    }
    const ex = SC.effXg(r, r.est, now);
    const sot1 = SC.sot1(r);   // удари в площину за 1-й тайм: API-Football, інакше знімок VBET на перерві
    const shots1 = SC.shots1(r);   // усі удари за 1-й тайм
    for (const rec of SC.recs({ sot: sot1, shots: shots1, xg: ex ? ex.xg : null, c: r.c, y: r.y }, books.get(m.id), { c: m.c, y: m.y })) {
      const id = `${m.id}:${rec.key}`;
      const b = J.bets[id];
      // Без лінії у VBET ставити нема на що: чекаємо, поки ринок з'явиться (до кінця перерви).
      if (!b && rec.odds == null) continue;
      if (!b && !m.ht && !SC.h2Active(rec.type, r, m)) continue;
      // Лінії групи фіксуються один раз: якщо кф згодом зсунеться, нових ліній не додаємо.
      if (!b && Object.values(J.bets).filter(x => x.gid === m.id && SC.grpOf(x) === rec.grp).length >= SC.GRP_MAX(rec.grp)) continue;
      if (!b) {
        J.bets[id] = { id, gid: m.id, type: rec.type, team: rec.team || null, line: rec.line, odds: rec.odds, at: now,
          ts: m.ts, comp: m.comp, region: m.region, home: m.home, away: m.away, h: { xg: ex ? ex.xg : null, xgSrc: ex ? ex.src : null, xgHit: !!(ex && ex.xg.some(v => v > CFG.XG_MIN)), sot: sot1, shots: shots1, c: r.c, y: r.y }, res: null };
        if (!m.ht) J.bets[id].late = m.minute || 46;   // кф узято на початку 2-го тайму
        fresh.push(J.bets[id]);
        dirty = true;
      } else if (!b.res && ex && b.h && !b.h.xg && m.ht) {
        // ТБ зафіксовано раніше, ніж з'явився xG, — дописуємо xG перерви (для розбивки в статистиці).
        Object.assign(b.h, { xg: ex.xg, xgSrc: ex.src, xgHit: ex.xg.some(v => v > CFG.XG_MIN) });
        dirty = true;
      } else if (!b.res && b.odds == null && rec.odds != null) {
        Object.assign(b, { line: rec.line, odds: rec.odds, oddsAt: now });
        dirty = true;
      }
    }
  }

  // Нові рекомендації → сповіщення на телефон (ntfy), одне на матч.
  if (fresh.length && NT.enabled()) {
    for (const gid of [...new Set(fresh.map(b => b.gid))]) {
      try { await NT.send(fresh.filter(b => b.gid === gid), byId.get(gid)); status.ntfy = 'ok'; }
      catch (e) { status.ntfy = e.message; }
    }
  }

  // ---------- 4. другий тайм і розрахунок ----------
  const open = Object.values(J.bets).filter(b => !b.res);
  const gids = [...new Set(open.map(b => b.gid))];
  for (const gid of gids) {
    const bets = open.filter(b => b.gid === gid);
    const m = byId.get(gid);
    let g = J.games[gid];
    if (m) {
      const snap = { state: m.state, min: m.minute, score: m.score, c: m.c, y: m.y, r: m.r, at: now };
      if (!g || JSON.stringify({ ...g, at: 0 }) !== JSON.stringify({ ...snap, at: 0 })) dirty = true;
      g = J.games[gid] = snap;
      if (m.ht) continue;
      for (const b of bets) {
        if (b.line == null) { b.res = 'none'; b.settledAt = now; b.profit = 0; dirty = true; continue; }   // лінії так і не було
        // Достроково — лише голи. Живий лічильник кутових/жовтих VBET буває помилковим (зайвий кутовий,
        // який потім не зараховують), тому їх розраховуємо після матчу за офіційним результатом VBET.
        if (b.type !== 'tb' && b.type !== 'itb') continue;
        const n = SC.count(b, snap);
        if (n != null && SC.settle(n, b.line) === 1) settleBet(b, n, 'early', m.minute);
      }
      continue;
    }
    if (!live) continue;                        // VBET недоступний — нічого не вирішуємо
    if (!g || now - g.at < 180) continue;       // зник із лайву щойно — можливо, збій
    // Матч зник із лайву: підсумок FotMob, якщо він є і матч завершено.
    const r = J.ht[gid];
    let fin = null;
    if (r && r.fm && now - (g.fmCheck || 0) >= 120) {
      g.fmCheck = now;
      try { const x = await FM.details(r.fm, r.fmFlip); if (x.finished) fin = x; } catch {}
    }
    // Кутові й жовті — за офіційним розрахунком VBET (get_results), раз на 2 хв.
    let vres = null;
    if (bets.some(b => b.type === 'cor' || b.type === 'yc') && now - (g.resCheck || 0) >= 120) {
      g.resCheck = now;
      try { vres = await SC.swarm.results(gid); } catch {}
    }
    for (const b of bets) {
      if (b.line == null) { b.res = 'none'; b.settledAt = now; b.profit = 0; dirty = true; continue; }
      if (b.type === 'cor' || b.type === 'yc') {
        const sb = vres && SC.settleBounds(SC.countFromResults(vres, b.type), b.line);
        if (sb) { settleBet(b, sb.n, 'vbetres'); continue; }
        // Поки VBET не розрахував — чекаємо до 3 год, далі запасні джерела.
        if (now - g.at < 3 * 3600) continue;
      }
      const fromFm = fin && SC.count(b, { score: fin.score, c: fin.c, y: fin.y });
      if (fromFm != null && fin) { settleBet(b, fromFm, 'fotmob'); continue; }
      const fromVb = SC.count(b, g);
      const lateEnough = (g.min || 0) >= 85 && now - g.at >= 600;
      const fmGaveUp = !r || !r.fm || now - g.at >= 3 * 3600;
      if (fromVb != null && lateEnough && fmGaveUp) { settleBet(b, fromVb, 'vbet'); continue; }
      if (now - g.at >= 6 * 3600) { b.res = 'void'; b.settledAt = now; b.profit = 0; dirty = true; }   // даних немає — повернення
    }
  }

  // ---------- прибирання ----------
  const live2 = new Set(Object.values(J.bets).filter(b => !b.res).map(b => String(b.gid)));
  for (const [id, g] of Object.entries(J.games)) if (!live2.has(String(id)) && now - g.at > 3600) { delete J.games[id]; dirty = true; }
  const used = new Set(Object.values(J.bets).map(b => String(b.gid)));
  for (const [id, r] of Object.entries(J.ht)) if (now - (r.last || r.seen) > (used.has(String(id)) ? 3 * 86400 : 6 * 3600)) { delete J.ht[id]; dirty = true; }

  J.status = status;
  const all = Object.values(J.bets);
  console.log(`${new Date().toISOString()} ${status.vbet} · перерва 0:0: ${cands.length} · fotmob: ${status.fotmob || '-'} · ставок: ${all.length} (в грі ${all.filter(b => !b.res).length})`);

  if (dirty || now - lastPush >= 120) {
    J.updatedAt = new Date().toISOString();
    fs.writeFileSync(FILE, JSON.stringify(J));
    if (PUBLISH) {
      try {
        git('add journal.json');
        git('commit --amend -m Journal --quiet');
        git('push --force --quiet origin HEAD:journal');
      } catch (e) { console.error('push failed:', String(e.stderr || e.message).slice(0, 300)); }
    }
    lastPush = now;
    dirty = false;
  }
}

(async () => {
  const end = Date.now() + DURATION * 1000;
  do {
    const t = Date.now();
    try { await pass(); } catch (e) { console.error('pass failed:', e && e.stack || e); }
    if (Date.now() >= end) break;
    await sleep(Math.max(1, INTERVAL - (Date.now() - t) / 1000));
  } while (Date.now() < end);
  SC.swarm.close();
  process.exit(0);
})();
