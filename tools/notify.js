// Push-сповіщення на телефон через ntfy (https://ntfy.sh). Канал — секрет NTFY_TOPIC; без нього нічого не шле.
// Одне сповіщення на матч: усі нові рекомендації, зафіксовані сервером за прохід.
const TOPIC = process.env.NTFY_TOPIC || '';
const SITE = 'https://calderone240591-cmyk.github.io/ht-scanner/';

const label = b => {
  const line = b.line == null ? '' : ` ${b.line}`;
  if (b.type === 'itb') return `ІТБ${b.team}${line} (${b.team === 1 ? b.home : b.away})`;
  return `${{ tb: 'ТБ', cor: 'ТБ кутових', yc: 'ТБ жовтих' }[b.type] || b.type}${line}`;
};
const pair = p => (p ? `${p[0] + p[1]} (${p[0]}–${p[1]})` : '—');

async function send(bets, m) {
  if (!TOPIC || !bets.length) return;
  const b0 = bets[0];
  const when = m && !m.ht && m.minute ? `${m.minute}'` : 'перерва';
  const score = m && m.score ? `${m.score[0]}:${m.score[1]}` : '0:0';
  const h = b0.h || {};
  const lines = bets.map(b => `• ${label(b)} — кф ${b.odds.toFixed(2)}`);
  const stat = `1-й тайм: удари ${pair(h.shots)} · у площину ${pair(h.sot)} · кутові ${pair(h.c)} · жовті ${pair(h.y)}`;
  const body = {
    topic: TOPIC,
    title: `${b0.home} — ${b0.away} · ${score}, ${when}`,
    message: `${lines.join('\n')}\n${b0.region ? `${b0.region} · ` : ''}${b0.comp}\n${stat}`,
    tags: ['soccer'],
    priority: 4,
    click: SITE,
  };
  const r = await fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`ntfy ${r.status}`);
}

module.exports = { send, enabled: () => !!TOPIC };
