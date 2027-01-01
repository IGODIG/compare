// MAGNET Worker entry: request router, CloudShop sync (cron), sales dashboard API, salary page and the evening Telegram summary.
// Feature modules: core.js (shared helpers), z.js (Rapoarte Z), repairs.js, taxes.js, stock.js (Stocuri & Aprovizionare), tips.js (Sfaturi), control.js (Control: „De făcut azi”).
import {
  ALLOWED_ORIGIN,
  SALARY_STORES,
  TIME_ZONE,
  addDays,
  bonusConfig,
  dateInZone,
  ensureSchedule,
  escHtml,
  getSetting,
  json,
  lockedMessage,
  loginFailed,
  loginLockedMinutes,
  loginSucceeded,
  money,
  bar,
  normName,
  number,
  readSchedule,
  setSetting,
  staffConfig,
  staffNames,
  telegram,
  validDate,
  ensureStructure,
} from './core.js';
import { checkZMilestone, handleZAdmin, handleZConsultant, sendZReminder, sendZSummary, zShortText } from './z.js';
import {
  ensureRepairTables,
  handlePayroll,
  handleRepairs,
  handleSalary,
  handleStaffPins,
  repairText,
  repairTicketByPublicQuery,
} from './repairs.js';
import { handleTaxes, sendTaxReminders } from './taxes.js';
import { handleControl } from './control.js';
import { handleStock, syncStock } from './stock.js';
import { handleTips, handleTipsAdmin } from './tips.js';

const API_BASE = 'https://connect-api.cloudshop.ru/api/v4';

// The same site served from Cloudflare (Worker magnet-compare); already allowed in the live Worker.
const COMPARE_ORIGIN = 'https://magnet-compare.igdigori.workers.dev';

const MAX_RANGE_DAYS = 120;

const PAGE_SIZE = 100;

function timeInZone(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ro-MD', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function unwrapRows(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ['data', 'documents', 'sales', 'items', 'results']) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

async function cloudshopGet(path, params, token) {
  const url = new URL(API_BASE + path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  const response = await fetch(url, {
    headers: { 'X-CloudShop-API-Access-Token': token, Accept: 'application/json' },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    const responseText = await response.text();
    let detail = responseText;
    try {
      const parsed = JSON.parse(responseText);
      detail = parsed.error || parsed.message || JSON.stringify(parsed);
    } catch (_) {}
    detail = String(detail || 'Fără detalii în răspuns.').slice(0, 700);
    throw new Error('CloudShop ' + path + ' — HTTP ' + response.status + ': ' + detail);
  }
  return response.json();
}

async function fetchPaged(path, params, token) {
  const all = [];
  for (let offset = 0; offset < 10000; offset += PAGE_SIZE) {
    const payload = await cloudshopGet(path, { ...params, limit: PAGE_SIZE, offset }, token);
    const rows = unwrapRows(payload);
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    if (offset + PAGE_SIZE >= 10000)
      throw new Error('Prea multe documente pentru o singură interogare. Restrânge intervalul.');
  }
  return all;
}

// Read-only CloudShop access for the other modules.
const cloudshopApi = (env) => ({
  get: (path, params) => cloudshopGet(path, params, env.CLOUDSHOP_API_TOKEN),
  paged: (path, params) => fetchPaged(path, params, env.CLOUDSHOP_API_TOKEN),
});

async function fetchStores(token) {
  const payload = await cloudshopGet('/stores', { limit: 1000, offset: 0 }, token);
  const rows = Array.isArray(payload?.shops) ? payload.shops : unwrapRows(payload);
  return new Map(rows.map((store) => [String(store.id), store.name || store.address || String(store.id)]));
}

function normalizeDocument(doc, stores, isReturn = false) {
  const timestamp = doc.processed_at || doc.timeline?.processed_at || doc.created_at || doc.timeline?.created_at;
  const date = dateInZone(timestamp);
  if (!date) return null;

  const lines = Array.isArray(doc.line_items) ? doc.line_items : [];
  const items = lines.reduce((sum, line) => sum + Math.abs(number(line.quantity)), 0);
  const storeId = doc.location_id || doc.references?.store?.id || doc.references?.store_id || '';
  const employee = doc.actor?.name || doc.actor?.email || doc.user?.name || doc.user_name || doc.user_id || '—';

  // Line prices in CloudShop are list prices. Spread any receipt-level discount
  // across the lines so product totals add up to what the customer paid.
  const docTotal = Math.abs(number(doc.total_price));
  const listTotal = lines.reduce((sum, line) => sum + number(line.price) * Math.abs(number(line.quantity)), 0);
  const ratio = listTotal > 0 ? docTotal / listTotal : 1;

  return {
    id: String(doc.id || doc.uuid || doc.order_number || doc.name || ''),
    date,
    time: timeInZone(timestamp),
    total: Math.abs(number(doc.total_price)),
    isReturn,
    items,
    receipt: doc.order_number || doc.name || doc.id || '—',
    employee,
    store: stores.get(String(storeId)) || doc.references?.store?.name || '—',
    storeId: String(storeId || ''),
    lines: lines.map((line) => ({
      product: line.title || line.name || 'Produs',
      quantity: Math.abs(number(line.quantity)),
      price: Math.round(number(line.price) * Math.abs(number(line.quantity)) * ratio * 100) / 100,
    })),
  };
}

// Fingerprint of everything we store for a document, so unchanged receipts
// can be skipped. D1's free tier caps rows written per day, and the hourly
// sync re-reads the same receipts many times.
function documentFingerprint(doc) {
  return [
    doc.date,
    doc.time || '',
    String(doc.storeId || ''),
    String(doc.employee || '—'),
    (Number(doc.total) || 0).toFixed(2),
    doc.isReturn ? 1 : 0,
    Number(doc.items) || 0,
    (doc.lines || [])
      .map((l) => (l.product || '') + '|' + (Number(l.quantity) || 0) + '|' + (Number(l.price) || 0).toFixed(2))
      .join(';'),
  ].join('#');
}

async function existingFingerprints(db, ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(',');
    const docs = await db
      .prepare(
        'SELECT document_id, document_date, document_time, store_id, employee_key, total, is_return, item_quantity ' +
          'FROM sales_documents WHERE document_id IN (' +
          placeholders +
          ')'
      )
      .bind(...chunk)
      .all();
    const lines = await db
      .prepare(
        'SELECT document_id, product_name, quantity, line_total FROM sales_lines WHERE document_id IN (' +
          placeholders +
          ') ' +
          'ORDER BY document_id, line_no'
      )
      .bind(...chunk)
      .all();
    const byDoc = new Map();
    for (const l of lines.results || []) {
      if (!byDoc.has(l.document_id)) byDoc.set(l.document_id, []);
      byDoc.get(l.document_id).push({ product: l.product_name, quantity: l.quantity, price: l.line_total });
    }
    for (const d of docs.results || []) {
      found.set(
        d.document_id,
        documentFingerprint({
          date: d.document_date,
          time: d.document_time,
          storeId: d.store_id,
          employee: d.employee_key,
          total: d.total,
          isReturn: d.is_return,
          items: d.item_quantity,
          lines: byDoc.get(d.document_id) || [],
        })
      );
    }
  }
  return found;
}

async function persistDocuments(db, normalized, stores) {
  if (!db || !normalized.length) return { written: 0, skipped: 0, created: [] };
  const known = await existingFingerprints(
    db,
    normalized.map((doc) => String(doc.id))
  );
  const changed = normalized.filter((doc) => known.get(String(doc.id)) !== documentFingerprint(doc));
  const total = normalized.length;
  if (!changed.length) return { written: 0, skipped: total, created: [] };
  normalized = changed;
  const statements = [];
  const storeRows = [...stores.entries()];
  const knownStoreIds = new Set(storeRows.map(([id]) => String(id)));
  for (const doc of normalized) {
    const id = String(doc.storeId || '');
    if (!knownStoreIds.has(id)) {
      storeRows.push([id, doc.store || '—']);
      knownStoreIds.add(id);
    }
  }
  if (!knownStoreIds.has('')) storeRows.push(['', '—']);
  for (const [id, name] of storeRows) {
    statements.push(
      db
        .prepare(
          'INSERT INTO stores (store_id, name, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ' +
            'ON CONFLICT(store_id) DO UPDATE SET name=excluded.name, updated_at=CURRENT_TIMESTAMP WHERE stores.name <> excluded.name'
        )
        .bind(String(id), String(name || '—'))
    );
  }
  for (const employeeKey of new Set(normalized.map((doc) => String(doc.employee || '—')))) {
    statements.push(
      db
        .prepare(
          'INSERT INTO employees (employee_key, display_name, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ' +
            'ON CONFLICT(employee_key) DO NOTHING'
        )
        .bind(employeeKey, employeeKey)
    );
  }
  for (const doc of normalized) {
    const employeeKey = String(doc.employee || '—');
    statements.push(
      db
        .prepare(
          'INSERT INTO sales_documents (document_id, receipt, document_date, document_time, store_id, employee_key, employee_name, total, is_return, item_quantity, synced_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP) ' +
            'ON CONFLICT(document_id) DO UPDATE SET receipt=excluded.receipt, document_date=excluded.document_date, ' +
            'document_time=excluded.document_time, store_id=excluded.store_id, employee_key=excluded.employee_key, ' +
            'employee_name=excluded.employee_name, total=excluded.total, is_return=excluded.is_return, ' +
            'item_quantity=excluded.item_quantity, synced_at=CURRENT_TIMESTAMP'
        )
        .bind(
          String(doc.id),
          String(doc.receipt || '—'),
          doc.date,
          doc.time || '',
          String(doc.storeId || ''),
          employeeKey,
          employeeKey,
          Number(doc.total) || 0,
          doc.isReturn ? 1 : 0,
          Number(doc.items) || 0
        )
    );
    // Replace line items for this document so edits in CloudShop do not leave stale rows.
    statements.push(db.prepare('DELETE FROM sales_lines WHERE document_id = ?').bind(String(doc.id)));
    const lines = doc.lines || [];
    lines.forEach((line, index) => {
      statements.push(
        db
          .prepare(
            'INSERT INTO sales_lines (document_id, line_no, product_name, quantity, line_total) VALUES (?, ?, ?, ?, ?)'
          )
          .bind(
            String(doc.id),
            index,
            String(line.product || 'Produs'),
            Number(line.quantity) || 0,
            Number(line.price) || 0
          )
      );
    });
  }
  // Keep batches bounded for D1 request and SQL statement limits.
  for (let i = 0; i < statements.length; i += 80) {
    await db.batch(statements.slice(i, i + 80));
  }
  return {
    written: changed.length,
    skipped: total - changed.length,
    created: changed.filter((doc) => !known.has(String(doc.id))),
  };
}

async function readFromD1(db, from, to) {
  const result = await db
    .prepare(
      'SELECT d.document_date, d.document_time, d.receipt, d.total, d.is_return, ' +
        "d.item_quantity, d.employee_name, d.store_id, COALESCE(st.name, '—') AS store_name, " +
        'l.product_name, l.quantity, l.line_total ' +
        'FROM sales_documents d ' +
        'LEFT JOIN stores st ON st.store_id = d.store_id ' +
        'LEFT JOIN sales_lines l ON l.document_id = d.document_id ' +
        'WHERE d.document_date >= ? AND d.document_date <= ? ' +
        'ORDER BY d.document_date, d.document_time, d.document_id, l.line_no'
    )
    .bind(from, to)
    .all();

  const rows = result.results || [];
  const transactions = rows.map((row) => ({
    date: row.document_date,
    time: row.document_time || '',
    product: row.product_name || (row.is_return ? 'Retur' : 'Vânzare'),
    quantity: number(row.quantity ?? row.item_quantity),
    price: (row.is_return ? -1 : 1) * Math.abs(number(row.line_total ?? row.total)),
    type: row.is_return ? 'return' : 'sale',
    employee: row.employee_name || '—',
    store: row.store_name || '—',
    storeId: row.store_id || '',
    receipt: row.receipt || '—',
  }));

  const docs = await db
    .prepare(
      'SELECT document_date, total, is_return, item_quantity FROM sales_documents ' +
        'WHERE document_date >= ? AND document_date <= ?'
    )
    .bind(from, to)
    .all();
  const documents = docs.results || [];
  const byDay = new Map();
  for (const doc of documents) {
    const day = byDay.get(doc.document_date) || {
      date: doc.document_date,
      gross_sales: 0,
      returns: 0,
      net_sales: 0,
      receipts: 0,
      return_count: 0,
      items: 0,
    };
    if (doc.is_return) {
      day.returns += number(doc.total);
      day.return_count += 1;
    } else {
      day.gross_sales += number(doc.total);
      day.receipts += 1;
      day.items += number(doc.item_quantity);
    }
    day.net_sales = day.gross_sales - day.returns;
    byDay.set(doc.document_date, day);
  }
  const days = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    days.push(
      byDay.get(date) || {
        date,
        gross_sales: 0,
        returns: 0,
        net_sales: 0,
        receipts: 0,
        return_count: 0,
        items: 0,
      }
    );
  }
  const gross = documents.filter((d) => !d.is_return).reduce((sum, d) => sum + number(d.total), 0);
  const returns = documents.filter((d) => d.is_return).reduce((sum, d) => sum + number(d.total), 0);
  return {
    summary: {
      gross_sales: gross,
      returns,
      net_sales: gross - returns,
      total_sales: gross - returns,
      receipts: documents.filter((d) => !d.is_return).length,
      return_count: documents.filter((d) => d.is_return).length,
      items: documents.filter((d) => !d.is_return).reduce((sum, d) => sum + number(d.item_quantity), 0),
    },
    days,
    transactions,
    meta: { from, to, timezone: TIME_ZONE, source: 'Cloudflare D1' },
  };
}

// Lines that are not goods: discount cards and prepaid SIM numbers.
const NON_PRODUCT_SQL =
  "AND lower(l.product_name) NOT LIKE '%card de reducere%' AND lower(l.product_name) NOT LIKE 'nr orange%' " +
  "AND lower(l.product_name) NOT LIKE 'nr moldcell%' AND lower(l.product_name) NOT LIKE 'nr unite%' ";

async function linkTelegram(env) {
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
async function notifyNewSales(env, created) {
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
async function sendDailySummary(env) {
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

async function handleStaff(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const list = (Array.isArray(b.staff) ? b.staff : [])
      .map((p) => ({
        code: String(p.code || '')
          .trim()
          .toUpperCase()
          .slice(0, 1),
        name: normName(p.name),
        percent: p.percent === '' || p.percent == null ? null : Math.max(0, Math.min(50, Number(p.percent) || 0)),
        level: String(p.level || '')
          .trim()
          .slice(0, 20),
        role: ['admin', 'extra'].includes(p.role) ? p.role : 'consultant',
        aliases: (Array.isArray(p.aliases) ? p.aliases : String(p.aliases || '').split(','))
          .map(normName)
          .filter(Boolean)
          .slice(0, 5),
        shared: !!p.shared,
      }))
      .filter((p) => p.name && /^[A-Z]$/.test(p.code) && p.code !== 'X');
    if (!list.length) return json({ error: 'Adaugă cel puțin o persoană.' }, 400);
    if (new Set(list.map((p) => p.code)).size !== list.length)
      return json({ error: 'Fiecare persoană trebuie să aibă altă literă în grafic.' }, 400);
    try {
      await setSetting(env.DB, 'staff', list);
    } catch (err) {
      return json({ error: 'Nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  const sellers = await env.DB.prepare(
    'SELECT d.employee_name AS name, COUNT(*) AS receipts, MAX(d.document_date) AS last FROM sales_documents d WHERE d.document_date >= ? GROUP BY d.employee_name ORDER BY last DESC'
  )
    .bind(new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10))
    .all()
    .catch(() => ({ results: [] }));
  return json({ staff: await staffConfig(env), sellers: sellers.results || [] });
}

// Prețuri reparații: the cost of each part (extra.md, level G), only for a logged-in team member.
// The public page (servicii/preturi.json) holds only client prices; costs live only in D1.
async function handleServiceCosts(env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  await ensureStructure(env.DB, ['service_costs'], () =>
    env.DB.prepare('CREATE TABLE IF NOT EXISTS service_costs (id INTEGER PRIMARY KEY, cost REAL NOT NULL)').run()
  );
  const { results } = await env.DB.prepare('SELECT id, cost FROM service_costs').all();
  const costs = {};
  for (const r of results || []) costs[r.id] = r.cost;
  return json({ costs });
}

async function handleBonusSettings(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const levels = (Array.isArray(b.levels) ? b.levels : [])
      .map(Number)
      .filter((v) => Number.isFinite(v) && v > 0)
      .sort((x, y) => x - y)
      .slice(0, 8);
    const amount = Number(b.amount);
    if (!levels.length || !(amount >= 0)) return json({ error: 'Pune cel puțin un prag și o sumă de bonus.' }, 400);
    try {
      await setSetting(env.DB, 'salary_bonus', { enabled: !!b.enabled, levels, amount });
    } catch (err) {
      return json({ error: 'Nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  return json(await bonusConfig(env));
}

async function handleSchedule(request, url, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const staff = await staffConfig(env);
  if (request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const month = String(body.month || '');
    if (!/^\d{4}-\d{2}$/.test(month) || !Array.isArray(body.entries)) return json({ error: 'Date invalide.' }, 400);
    await ensureSchedule(env);
    const ok = (e) =>
      String(e.date || '').startsWith(month + '-') &&
      SALARY_STORES.includes(e.store) &&
      (staffNames(staff)[e.code] || e.code === 'X');
    const stmts = [
      env.DB.prepare('DELETE FROM work_schedule WHERE date >= ? AND date <= ?').bind(month + '-01', month + '-31'),
    ];
    for (const e of body.entries.filter(ok))
      stmts.push(
        env.DB.prepare('INSERT INTO work_schedule (date, store, code) VALUES (?, ?, ?)').bind(e.date, e.store, e.code)
      );
    try {
      await env.DB.batch(stmts);
    } catch (err) {
      return json({ error: 'Graficul nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '')
    ? url.searchParams.get('month')
    : dateInZone(new Date().toISOString()).slice(0, 7);
  return json({ month, staff: staffNames(staff), schedule: await readSchedule(env, month) });
}

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const u = new Uint8Array(x),
    v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

// Monthly sales goals live in D1 so every device sees the same target.
// period is "default" (applies to every month) or a specific "YYYY-MM".
async function handleGoals(request, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker (binding DB).' }, 503);
  await ensureStructure(env.DB, ['sales_goals'], () =>
    env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS sales_goals (period TEXT PRIMARY KEY, amount REAL NOT NULL CHECK (amount > 0), ' +
        'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    ).run()
  );
  if (request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const base = String(body?.period || 'default');
    const store = String(body?.store || '').trim();
    const amount = Number(body?.amount);
    if (base !== 'default' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(base)) return json({ error: 'Perioadă invalidă.' }, 400);
    if (store && !/^[\p{L}\p{N} ._-]{1,40}$/u.test(store)) return json({ error: 'Magazin invalid.' }, 400);
    // Per-store goals are stored as "<period>@<store>" (e.g. "2026-12@MAGNET 1").
    const period = store ? base + '@' + store : base;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return json({ error: 'Obiectiv invalid.' }, 400);
    await env.DB.prepare(
      'INSERT INTO sales_goals (period, amount, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ' +
        'ON CONFLICT(period) DO UPDATE SET amount=excluded.amount, updated_at=CURRENT_TIMESTAMP'
    )
      .bind(period, amount)
      .run();
  }
  const rows = await env.DB.prepare('SELECT period, amount, updated_at FROM sales_goals ORDER BY period').all();
  return json({ goals: rows.results || [] });
}

async function handle(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (origin && origin !== ALLOWED_ORIGIN && origin !== COMPARE_ORIGIN)
    return json({ error: 'Origin nepermis.' }, 403, ALLOWED_ORIGIN);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': ALLOWED_ORIGIN,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Accept, Content-Type, X-Dashboard-Key, X-Staff-Pin',
        'access-control-max-age': '86400',
        vary: 'Origin',
      },
    });
  }
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Metodă nepermisă.' }, 405);
  const url = new URL(request.url);
  // Public salary page: only daily totals per store for the current month.
  if (new URL(request.url).searchParams.get('action') === 'salary') return handleSalary(request, env);
  if (url.searchParams.get('action') === 'repair-status' && request.method === 'GET') {
    if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
    await ensureRepairTables(env.DB);
    const locked = await loginLockedMinutes(env, request, 'status');
    if (locked) return json({ error: lockedMessage(locked) }, 429);
    const ticket = await repairTicketByPublicQuery(
      env.DB,
      repairText(url.searchParams.get('ticket'), 80),
      repairText(url.searchParams.get('phone'), 40)
    );
    if (ticket) return json({ ticket });
    const lockedNow = await loginFailed(env, request, 'status');
    return json(
      {
        error: lockedNow
          ? lockedMessage(lockedNow)
          : 'Nu am găsit reparația. Verifică numărul ticketului și telefonul.',
      },
      lockedNow ? 429 : 404
    );
  }
  if (url.searchParams.get('action') === 'repairs') return handleRepairs(request, url, env);
  if (url.searchParams.get('action') === 'z') return handleZConsultant(request, url, env);
  if (url.searchParams.get('action') === 'tips') return handleTips(request, url, env);
  // Control for a consultant (PIN). With a dashboard password it continues below, after the password check.
  if (url.searchParams.get('action') === 'control' && !request.headers.get('X-Dashboard-Key'))
    return handleControl(request, env);
  if (!env.CLOUDSHOP_API_TOKEN || !env.DASHBOARD_ACCESS_KEY) {
    return json({ error: 'Worker-ul nu este configurat. Lipsesc secretele necesare.' }, 503);
  }
  const suppliedKey = request.headers.get('X-Dashboard-Key') || '';
  const internal = new URL(request.url).hostname === 'magnet-sales-api.internal';
  if (!internal) {
    const locked = await loginLockedMinutes(env, request, 'key');
    if (locked) return json({ error: lockedMessage(locked) }, 429);
  }
  if (!(await sameSecret(suppliedKey, env.DASHBOARD_ACCESS_KEY))) {
    if (!internal) {
      const lockedNow = await loginFailed(env, request, 'key');
      if (lockedNow) return json({ error: lockedMessage(lockedNow) }, 429);
    }
    return json({ error: 'Parolă incorectă.' }, 401);
  }
  if (!internal && url.searchParams.get('action') === 'diagnostics') await loginSucceeded(env, request, 'key');
  if (url.searchParams.get('action') === 'control') return handleControl(request, env, { admin: true });
  if (url.searchParams.get('action') === 'z-admin') return handleZAdmin(request, url, env);
  if (url.searchParams.get('action') === 'taxes') return handleTaxes(request, url, env);
  if (url.searchParams.get('action') === 'tips-admin') return handleTipsAdmin(request, url, env);
  if (url.searchParams.get('action') === 'stock') return handleStock(request, url, env, cloudshopApi(env));
  if (url.searchParams.get('action') === 'goals') return handleGoals(request, env);
  if (url.searchParams.get('action') === 'payroll') return handlePayroll(url, env);
  if (url.searchParams.get('action') === 'schedule') return handleSchedule(request, url, env);
  if (url.searchParams.get('action') === 'bonus') return handleBonusSettings(request, env);
  if (url.searchParams.get('action') === 'staff-pins') return handleStaffPins(request, env);
  if (url.searchParams.get('action') === 'staff') return handleStaff(request, env);
  if (url.searchParams.get('action') === 'service-costs') return handleServiceCosts(env);
  if (url.searchParams.get('action') === 'telegram-summary') {
    try {
      await sendDailySummary(env);
      return json({ ok: true });
    } catch (error) {
      return json({ error: String(error.message || error) }, 502);
    }
  }
  if (url.searchParams.get('action') === 'telegram-link') {
    try {
      return await linkTelegram(env);
    } catch (error) {
      return json({ error: String(error.message || error) }, 502);
    }
  }
  if (request.method !== 'GET') return json({ error: 'Metodă nepermisă.' }, 405);
  if (url.searchParams.get('action') === 'diagnostics') {
    // The Worker has already validated X-Dashboard-Key above.
    // Login verification must not depend on CloudShop API permissions or latency.
    let database = { connected: false, schema_ready: false, sales_documents: null };
    if (env.DB) {
      database.connected = true;
      try {
        const check = await env.DB.prepare('SELECT COUNT(*) AS total FROM sales_documents').first();
        database.schema_ready = true;
        database.sales_documents = Number(check?.total || 0);
      } catch (error) {
        database.error = String(error.message || error).slice(0, 300);
      }
    }
    return json({
      ok: true,
      checks: {
        dashboard_key: true,
        database_connected: database.connected,
        database_schema_ready: database.schema_ready,
      },
      database,
      meta: { source: 'MAGNET dashboard', checked_at: new Date().toISOString() },
    });
  }
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!validDate(from) || !validDate(to) || from > to) {
    return json({ error: 'Interval invalid. Verifică datele selectate.' }, 400);
  }
  const rangeDays = Math.floor((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1;

  // Daily totals per store from D1, computed in SQL. Light enough to return
  // the whole history at once; used for estimates based on past years.
  if (url.searchParams.get('action') === 'daily') {
    if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker (binding DB).' }, 503);
    if (rangeDays > 2000) return json({ error: 'Intervalul solicitat este prea mare.' }, 400);
    const rows = await env.DB.prepare(
      "SELECT d.document_date AS date, d.store_id AS store_id, COALESCE(st.name, '—') AS store, " +
        'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, ' +
        'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts, ' +
        'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE d.item_quantity END) AS items ' +
        'FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
        'WHERE d.document_date >= ? AND d.document_date <= ? ' +
        'GROUP BY d.document_date, d.store_id ORDER BY d.document_date'
    )
      .bind(from, to)
      .all();
    return json({ days: rows.results || [], meta: { from, to, source: 'Cloudflare D1' } });
  }

  // Totals per product / per employee for a period, computed in SQL.
  // Optional store filter by store name (?store=MAGNET 1).
  const grouped = url.searchParams.get('action');
  if (grouped === 'products' || grouped === 'employees') {
    if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker (binding DB).' }, 503);
    if (rangeDays > 2000) return json({ error: 'Intervalul solicitat este prea mare.' }, 400);
    const store = url.searchParams.get('store') || '';
    const sql =
      grouped === 'products'
        ? 'SELECT l.product_name AS name, ' +
          'SUM(CASE WHEN d.is_return = 1 THEN -l.quantity ELSE l.quantity END) AS qty, ' +
          'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -l.line_total ELSE l.line_total END), 2) AS net, ' +
          'COUNT(DISTINCT CASE WHEN d.is_return = 0 THEN d.document_id END) AS receipts ' +
          'FROM sales_lines l JOIN sales_documents d ON d.document_id = l.document_id ' +
          'LEFT JOIN stores st ON st.store_id = d.store_id ' +
          "WHERE d.document_date >= ? AND d.document_date <= ? AND (? = '' OR st.name = ?) " +
          NON_PRODUCT_SQL +
          'GROUP BY l.product_name ORDER BY qty DESC, l.product_name'
        : 'SELECT d.employee_name AS name, ' +
          'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, ' +
          'ROUND(SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE d.total END), 2) AS gross, ' +
          'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts, ' +
          'SUM(CASE WHEN d.is_return = 1 THEN 1 ELSE 0 END) AS returns, ' +
          'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE d.item_quantity END) AS items, ' +
          'COUNT(DISTINCT d.document_date) AS days ' +
          'FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
          "WHERE d.document_date >= ? AND d.document_date <= ? AND (? = '' OR st.name = ?) " +
          'GROUP BY d.employee_name ORDER BY net DESC';
    const rows = await env.DB.prepare(sql).bind(from, to, store, store).all();
    return json({ rows: rows.results || [], meta: { from, to, store, source: 'Cloudflare D1' } });
  }

  if (rangeDays > MAX_RANGE_DAYS) return json({ error: 'Intervalul solicitat este prea mare.' }, 400);

  if (url.searchParams.get('action') === 'database') {
    if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker (binding DB).' }, 503);
    try {
      return json(await readFromD1(env.DB, from, to));
    } catch (error) {
      return json({ error: 'Eroare la citirea D1: ' + (error.message || 'necunoscută') }, 500);
    }
  }

  try {
    const stores = await fetchStores(env.CLOUDSHOP_API_TOKEN);
    const documents = [];
    const returnIds = new Set();
    for (let start = from; start <= to;) {
      const end = [addDays(start, 30), to].sort()[0];
      const batch = await fetchPaged(
        '/documents/sales',
        {
          time_start: start + ' 00:00:00',
          time_end: end + ' 23:59:59',
        },
        env.CLOUDSHOP_API_TOKEN
      );
      documents.push(...batch);
      const returns = await fetchPaged(
        '/documents/return',
        {
          type: 'sales',
          time_start: start + ' 00:00:00',
          time_end: end + ' 23:59:59',
        },
        env.CLOUDSHOP_API_TOKEN
      );
      for (const item of returns) {
        for (const key of [item.id, item.uuid]) if (key) returnIds.add(String(key));
      }
      start = addDays(end, 1);
    }

    const normalized = documents
      .filter((doc) => !doc.deleted && doc.document_flags?.deleted !== true)
      .map((doc) =>
        normalizeDocument(doc, stores, returnIds.has(String(doc.id || '')) || returnIds.has(String(doc.uuid || '')))
      )
      .filter((doc) => doc && doc.date >= from && doc.date <= to);

    // D1 is an optional persistent warehouse. The live CloudShop response remains
    // the dashboard source until the database binding is configured.
    // Saving must never break the live view (e.g. D1 daily write limit reached).
    let storageError = '';
    if (env.DB) {
      try {
        const saved = await persistDocuments(env.DB, normalized, stores);
        if (saved.created?.length) await notifyNewSales(env, saved.created).catch(() => {});
      } catch (err) {
        storageError = String(err.message || err).slice(0, 200);
      }
    }

    const byDay = new Map();
    for (const doc of normalized) {
      const day = byDay.get(doc.date) || {
        date: doc.date,
        gross_sales: 0,
        returns: 0,
        net_sales: 0,
        receipts: 0,
        return_count: 0,
        items: 0,
      };
      if (doc.isReturn) {
        day.returns += doc.total;
        day.return_count += 1;
      } else {
        day.gross_sales += doc.total;
        day.receipts += 1;
        day.items += doc.items;
      }
      day.net_sales = day.gross_sales - day.returns;
      byDay.set(doc.date, day);
    }
    const days = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const day = byDay.get(date);
      days.push(
        day || {
          date,
          gross_sales: 0,
          returns: 0,
          net_sales: 0,
          receipts: 0,
          return_count: 0,
          items: 0,
        }
      );
    }

    const transactions = normalized
      .flatMap((doc) => {
        const lines = doc.lines.length
          ? doc.lines
          : [{ product: doc.isReturn ? 'Retur' : 'Vânzare', quantity: doc.items, price: doc.total }];
        return lines.map((line) => ({
          date: doc.date,
          time: doc.time,
          product: line.product,
          quantity: line.quantity,
          price: doc.isReturn ? -Math.abs(line.price) : Math.abs(line.price),
          type: doc.isReturn ? 'return' : 'sale',
          employee: doc.employee,
          store: doc.store,
          storeId: doc.storeId || '',
          receipt: doc.receipt,
        }));
      })
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''));

    return json({
      summary: {
        gross_sales: normalized.filter((doc) => !doc.isReturn).reduce((sum, doc) => sum + doc.total, 0),
        returns: normalized.filter((doc) => doc.isReturn).reduce((sum, doc) => sum + doc.total, 0),
        net_sales: normalized.reduce((sum, doc) => sum + (doc.isReturn ? -doc.total : doc.total), 0),
        total_sales: normalized.reduce((sum, doc) => sum + (doc.isReturn ? -doc.total : doc.total), 0),
        receipts: normalized.filter((doc) => !doc.isReturn).length,
        return_count: normalized.filter((doc) => doc.isReturn).length,
        items: normalized.filter((doc) => !doc.isReturn).reduce((sum, doc) => sum + doc.items, 0),
      },
      days,
      transactions,
      meta: { from, to, timezone: TIME_ZONE, source: 'CloudShop', storageError },
    });
  } catch (error) {
    return json({ error: error.message || 'Eroare la citirea datelor CloudShop.' }, 502);
  }
}

// Cron: pull recent CloudShop sales into D1 so the dashboard stays current
// without anyone pressing the import button. Re-importing is safe: documents
// and lines are upserted by id.
//  - hourly ("0 * * * *"): today and yesterday
//  - every minute ("* * * * *"): today only, so new receipts are announced
//    on Telegram within about a minute
//  - nightly ("0 1 * * *"): the whole current month; in the first 3 days of a
//    month also the previous month, so late corrections are picked up.
// Every-minute CloudShop sync only between these local hours (stores' working day, with margin).
const LIVE_FROM_HOUR = 8;
const LIVE_TO_HOUR = 22;

async function syncRecent(env, mode = 'hourly') {
  let to = dateInZone(new Date().toISOString());
  let from = addDays(to, -1);
  if (mode === 'live') from = to;
  // The every-minute cron already keeps today current; the hourly run only re-checks yesterday.
  if (mode === 'hourly') to = from;
  if (mode === 'month') {
    from = to.slice(0, 8) + '01';
    if (Number(to.slice(8, 10)) <= 3) from = addDays(from, -1).slice(0, 8) + '01';
  }
  // Link the Telegram chat automatically the first time it is possible
  // (someone wrote to the bot and D1 accepts writes).
  if (mode === 'live' && env.TELEGRAM_BOT_TOKEN && env.DB) {
    const chats = await getSetting(env.DB, 'telegram_chats', []).catch(() => null);
    if (chats && !chats.length) await linkTelegram(env).catch(() => {});
  }
  const url = 'https://magnet-sales-api.internal/?from=' + from + '&to=' + to;
  const response = await handle(
    new Request(url, {
      headers: { 'X-Dashboard-Key': env.DASHBOARD_ACCESS_KEY || '' },
    }),
    env
  );
  const body = await response.json().catch(() => ({}));
  const status = response.ok ? 'ok' : 'error';
  // The minute run records its state only on errors and once an hour (saves ~1.400 D1 writes a day).
  const quietMinute = mode === 'live' && response.ok && timeInZone(new Date().toISOString()).slice(3, 5) !== '00';
  if (env.DB && !quietMinute) {
    await env.DB.prepare(
      'INSERT INTO sync_state (sync_key, last_completed_date, status, last_error, updated_at) ' +
        'VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ' +
        'ON CONFLICT(sync_key) DO UPDATE SET last_completed_date=excluded.last_completed_date, ' +
        'status=excluded.status, last_error=excluded.last_error, updated_at=CURRENT_TIMESTAMP'
    )
      .bind(
        'cron:cloudshop:' + mode,
        to,
        status,
        response.ok ? null : String(body.error || response.status).slice(0, 500)
      )
      .run();
  }
  return { from, to, status, documents: body?.summary?.receipts };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    // Any unexpected error still gets a readable answer, not Cloudflare's error page.
    const response = await handle(request, env).catch((e) => {
      console.error('unexpected', e);
      return json({ error: e.show ? e.message : 'Eroare pe server. Încearcă din nou.' }, 500);
    });
    if (origin !== COMPARE_ORIGIN) return response;
    const headers = new Headers(response.headers);
    headers.set('access-control-allow-origin', origin);
    headers.set('vary', 'Origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  async scheduled(event, env, ctx) {
    if (event.cron === '0 18 * * *' || event.cron === '0 17 * * *') {
      // Send at 20:00 local time whatever the DST offset is.
      const hour = Number(timeInZone(new Date().toISOString()).slice(0, 2));
      if (hour === 20) ctx.waitUntil(sendDailySummary(env));
      return;
    }
    const local = timeInZone(new Date().toISOString());
    const localHour = Number(local.slice(0, 2));
    if (local.slice(3, 5) === '00' && localHour >= 9 && localHour <= 17) ctx.waitUntil(sendTaxReminders(env));
    // 21:00: remind the team if today's Z report is missing in a store.
    if (event.cron === '* * * * *' && env.DB && local.slice(0, 5) === '21:00')
      ctx.waitUntil(sendZReminder(env, dateInZone(new Date().toISOString())).catch(() => {}));
    if (event.cron === '* * * * *' && env.DB)
      ctx.waitUntil(
        getSetting(env.DB, 'z_telegram_now', false)
          .then(async (now) => {
            if (now === true) {
              await setSetting(env.DB, 'z_telegram_now', false);
              await sendZSummary(env);
            }
            // The evening summary on demand (e.g. to preview a new layout): app_settings "summary_telegram_now".
            if ((await getSetting(env.DB, 'summary_telegram_now', false)) === true) {
              await setSetting(env.DB, 'summary_telegram_now', false);
              await sendDailySummary(env);
            }
          })
          .catch(() => {})
      );
    const mode = event.cron === '0 1 * * *' ? 'month' : event.cron === '* * * * *' ? 'live' : 'hourly';
    // The stores are closed at night: the every-minute sync runs only in working hours.
    // The hourly run still re-checks yesterday, so a late receipt is never lost.
    if (mode === 'live' && (localHour < LIVE_FROM_HOUR || localHour >= LIVE_TO_HOUR)) return;
    ctx.waitUntil(syncRecent(env, mode));
    // Stock and demand for Stocuri & Aprovizionare: once an hour, the last month again at night.
    if (mode !== 'live' && env.DB && env.CLOUDSHOP_API_TOKEN)
      ctx.waitUntil(syncStock(env, cloudshopApi(env), { recheckDays: mode === 'month' ? 29 : 3 }).catch(() => {}));
  },
};
