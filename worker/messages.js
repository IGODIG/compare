// Telegram messages about sales: linking a chat, new receipts, the evening summary.
import {
  TIME_ZONE,
  addDays,
  bar,
  dateInZone,
  escHtml,
  getSetting,
  json,
  money,
  setSetting,
  telegram,
  timeInZone,
} from './core.js';
import { checkZMilestone, zShortText } from './z.js';

export async function linkTelegram(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ error: 'Lipsește secretul TELEGRAM_BOT_TOKEN în Worker.' }, 503);
  const me = await telegram(env, 'getMe');
  const updates = await telegram(env, 'getUpdates', { limit: 100, allowed_updates: ['message'] });
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  const known = new Set(chats.map((c) => c.id));
  for (const u of updates) {
    const chat = u.message?.chat;
    if (chat && !known.has(chat.id)) {
      chats.push({
        id: chat.id,
        name:
          [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.title || chat.username || String(chat.id),
      });
      known.add(chat.id);
    }
  }
  await setSetting(env.DB, 'telegram_chats', chats);
  for (const c of chats) {
    await telegram(env, 'sendMessage', {
      chat_id: c.id,
      parse_mode: 'HTML',
      text: '✅ <b>MAGNET Vânzări</b> e conectat.\nVei primi aici un mesaj la fiecare vânzare nouă.',
    }).catch(() => {});
  }
  return json({ bot: '@' + me.username, chats: chats.map((c) => c.name) });
}

// Only receipts from today and from the last hour are announced, so a history
// import or a sync after an outage never floods the chat.
export async function notifyNewSales(env, created) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB || !created.length) return;
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  if (!chats.length) return;
  const now = new Date();
  const today = dateInZone(now.toISOString());
  const nowMin = (() => {
    const [h, m] = timeInZone(now.toISOString()).split(':').map(Number);
    return h * 60 + m;
  })();
  const fresh = created
    .filter((d) => d.date === today)
    .filter((d) => {
      const [h, m] = String(d.time || '0:0')
        .split(':')
        .map(Number);
      return nowMin - (h * 60 + m) <= 60;
    })
    .sort((a, b) => String(a.time).localeCompare(String(b.time)));
  if (!fresh.length) return;
  const day = await env.DB.prepare(
    'SELECT ROUND(SUM(CASE WHEN is_return = 1 THEN -total ELSE total END), 2) AS net, SUM(CASE WHEN is_return = 1 THEN 0 ELSE 1 END) AS receipts FROM sales_documents WHERE document_date = ?'
  )
    .bind(today)
    .first();
  const footer = '\n📊 Azi: <b>' + money(day?.net) + '</b> · ' + (day?.receipts || 0) + ' bonuri';
  let text;
  if (fresh.length > 5) {
    const sum = fresh.reduce((s, d) => s + (d.isReturn ? -d.total : d.total), 0);
    text = '💰 <b>' + fresh.length + ' vânzări noi</b> · ' + money(sum) + footer;
  } else {
    text =
      fresh
        .map((d) => {
          const products = (d.lines || [])
            .slice(0, 4)
            .map((l) => '• ' + escHtml(l.product) + (l.quantity > 1 ? ' ×' + l.quantity : ''))
            .join('\n');
          const more = (d.lines || []).length > 4 ? '\n• +' + ((d.lines || []).length - 4) + ' produse' : '';
          return (
            (d.isReturn ? '↩️ <b>Retur</b> · ' : '💰 <b>') +
            escHtml(d.store) +
            ' · ' +
            money(d.total) +
            (d.isReturn ? '' : '</b>') +
            '\n' +
            products +
            more +
            '\n👤 ' +
            escHtml(d.employee) +
            ' · ' +
            escHtml(d.time)
          );
        })
        .join('\n\n') +
      '\n' +
      footer;
  }
  for (const c of chats) {
    await telegram(env, 'sendMessage', {
      chat_id: c.id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }).catch(() => {});
  }
}

// Goal for a month: per-store goals (month-specific, else the store's
// default) add up to the total; without store goals, the shop-wide goal.
function monthGoal(rows, ym, store = '') {
  const g = Object.fromEntries(rows.map((r) => [r.period, Number(r.amount)]));
  const forStore = (s) => g[ym + '@' + s] ?? g['default@' + s] ?? 0;
  if (store) return forStore(store);
  const stores = [
    ...new Set(
      rows
        .map((r) => String(r.period))
        .filter((p) => p.includes('@'))
        .map((p) => p.split('@')[1])
    ),
  ];
  if (stores.length) return stores.reduce((sum, s) => sum + forStore(s), 0);
  return g[ym] ?? g.default ?? 0;
}

// Evening summary (cron "0 18 * * *" = 20:00 in Chișinău in winter; DST is
// handled by checking the local hour).
export async function sendDailySummary(env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return;
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  if (!chats.length) return;
  const today = dateInZone(new Date().toISOString());
  const db = env.DB;
  const dayTotals = async (from, to) =>
    db
      .prepare(
        'SELECT ROUND(SUM(CASE WHEN is_return = 1 THEN -total ELSE total END), 2) AS net, ' +
          'SUM(CASE WHEN is_return = 1 THEN 0 ELSE 1 END) AS receipts, ' +
          'ROUND(SUM(CASE WHEN is_return = 1 THEN 0 ELSE total END), 2) AS gross ' +
          'FROM sales_documents WHERE document_date >= ? AND document_date <= ?'
      )
      .bind(from, to)
      .first();
  const t = await dayTotals(today, today);
  const net = Number(t?.net || 0),
    receipts = Number(t?.receipts || 0);
  // Same weekday over the last 4 weeks
  const weeks = [7, 14, 21, 28].map((n) => addDays(today, -n));
  let sum = 0,
    n = 0;
  for (const d of weeks) {
    const r = await dayTotals(d, d);
    if (r && r.receipts) {
      sum += Number(r.net || 0);
      n++;
    }
  }
  const avg = n ? sum / n : null;
  const lastYear = Number(today.slice(0, 4)) - 1 + today.slice(4);
  const ly = await dayTotals(lastYear, lastYear);
  const stores = await db
    .prepare(
      "SELECT COALESCE(st.name, '—') AS name, ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, " +
        'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
        'WHERE d.document_date = ? GROUP BY d.store_id ORDER BY net DESC'
    )
    .bind(today)
    .all();
  const people = await db
    .prepare(
      'SELECT employee_name AS name, ROUND(SUM(CASE WHEN is_return = 1 THEN -total ELSE total END), 2) AS net, ' +
        'SUM(CASE WHEN is_return = 1 THEN 0 ELSE 1 END) AS receipts FROM sales_documents WHERE document_date = ? GROUP BY employee_name ORDER BY net DESC'
    )
    .bind(today)
    .all();
  const month = await dayTotals(today.slice(0, 8) + '01', today);
  const goals = await db
    .prepare('SELECT period, amount FROM sales_goals')
    .all()
    .catch(() => ({ results: [] }));
  const goal = monthGoal(goals.results || [], today.slice(0, 7));
  const pct = (a, b) => (b ? (a >= b ? '+' : '−') + Math.abs(Math.round((a / b - 1) * 100)) + '%' : '—');
  const dateLabel = new Intl.DateTimeFormat('ro-RO', { timeZone: TIME_ZONE, weekday: 'long' }).format(
    new Date(today + 'T12:00:00Z')
  );
  const weekdays = ['duminicile', 'lunile', 'marțile', 'miercurile', 'joile', 'vinerile', 'sâmbetele'];
  const shortStore = (name) => String(name).replace(/^MAGNET\s*/i, 'M');
  const firstName = (name) => {
    const w = String(name || '—')
      .trim()
      .split(/\s+/)[0];
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  };
  // Short and visual: today vs the past, stores as bars, people, month goal and Z as progress bars.
  const storeRows = [...(stores.results || [])].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const maxStore = Math.max(1, ...storeRows.map((x) => Number(x.net || 0)));
  const monthNet = Number(month?.net || 0);
  // "Decembrie", not "Luna"
  const monthName = new Intl.DateTimeFormat('ro-RO', { timeZone: TIME_ZONE, month: 'long' })
    .format(new Date(today + 'T12:00:00Z'))
    .replace(/^./, (c) => c.toUpperCase());
  const lines = [
    '📊 <b>MAGNET · ' + escHtml(dateLabel) + ', ' + today.slice(8, 10) + '.' + today.slice(5, 7) + '</b>',
    '',
    '💰 Azi: <b>' + money(net) + '</b> · ' + receipts + ' bonuri',
    [
      avg != null
        ? (net >= avg ? '📈 ' : '📉 ') +
          pct(net, avg) +
          ' vs ' +
          weekdays[new Date(today + 'T12:00:00Z').getUTCDay()] +
          ' trecute'
        : null,
      ly && ly.receipts ? '📅 ' + pct(net, Number(ly.net)) + ' vs anul trecut' : null,
    ]
      .filter(Boolean)
      .join('  ·  ') || null,
    '',
    ...storeRows.map(
      (x) => '🏪 <b>' + escHtml(shortStore(x.name)) + '</b>  ' + bar(Number(x.net || 0), maxStore) + '  ' + money(x.net)
    ),
    (people.results || []).length
      ? '👤 ' + people.results.map((p) => escHtml(firstName(p.name)) + ' ' + money(p.net)).join(' · ')
      : null,
    '',
    goal
      ? '🎯 <b>' + monthName + '</b> · ' + Math.round((monthNet / goal) * 100) + '% din plan'
      : '🎯 <b>' + monthName + '</b>: ' + money(monthNet),
    goal ? bar(monthNet, goal, '🟩') : null,
    goal ? money(monthNet) + ' din ' + money(goal) : null,
  ]
    .filter((x) => x !== null)
    .join('\n');
  // Z reports: total of the last 365 days for both stores, in the same 20:00 message.
  await checkZMilestone(env).catch(() => {});
  const zBlock = await zShortText(env).catch(() => '');
  const text = zBlock ? lines + '\n\n' + zBlock : lines;
  for (const c of chats) {
    await telegram(env, 'sendMessage', {
      chat_id: c.id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }).catch(() => {});
  }
}
