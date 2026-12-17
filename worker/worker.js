const API_BASE = 'https://connect-api.cloudshop.ru/api/v4';
const ALLOWED_ORIGIN = 'https://igodig.github.io';
const TIME_ZONE = 'Europe/Chisinau';
const MAX_RANGE_DAYS = 120;
const PAGE_SIZE = 100;

function json(data, status = 200, origin = ALLOWED_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'Accept, Content-Type, X-Dashboard-Key, X-Staff-Pin',
      vary: 'Origin',
    },
  });
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function addDays(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dateInZone(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day;
}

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

async function fetchStores(token) {
  const payload = await cloudshopGet('/stores', { limit: 1000, offset: 0 }, token);
  const rows = Array.isArray(payload?.shops) ? payload.shops : unwrapRows(payload);
  return new Map(rows.map((store) => [String(store.id), store.name || store.address || String(store.id)]));
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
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

// ---------- Telegram notifications ----------
// Chats that should receive sale notifications are kept in D1 (app_settings,
// key "telegram_chats"). Linking: the owner writes to the bot, then the
// dashboard calls ?action=telegram-link, which reads the bot's recent
// messages and stores those chats.
let settingsReady = false;
async function ensureSettings(db) {
  if (settingsReady) return;
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    )
    .run();
  settingsReady = true;
}
async function getSetting(db, key, fallback) {
  await ensureSettings(db);
  const row = await db.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first();
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch (_) {
    return fallback;
  }
}
async function setSetting(db, key, value) {
  await ensureSettings(db);
  await db
    .prepare(
      'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP'
    )
    .bind(key, JSON.stringify(value))
    .run();
}
async function telegram(env, method, body) {
  const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error('Telegram ' + method + ': ' + (data.description || res.status));
  return data.result;
}
const escHtml = (v) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const money = (v) =>
  Math.round(Number(v) || 0)
    .toLocaleString('ro-RO')
    .replace(/,/g, '.') + ' L';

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
  const top = await db
    .prepare(
      'SELECT l.product_name AS name, SUM(l.quantity) AS qty FROM sales_lines l JOIN sales_documents d ON d.document_id = l.document_id ' +
        'WHERE d.document_date = ? AND d.is_return = 0 ' +
        NON_PRODUCT_SQL +
        'GROUP BY l.product_name ORDER BY qty DESC, l.product_name LIMIT 3'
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
  const dateLabel = new Intl.DateTimeFormat('ro-RO', {
    timeZone: TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(today + 'T12:00:00Z'));
  const lines = [
    '📊 <b>MAGNET · ' + escHtml(dateLabel) + '</b>',
    '',
    '💰 Azi: <b>' +
      money(net) +
      '</b> · ' +
      receipts +
      ' bonuri' +
      (receipts ? ' · bon mediu ' + money(Number(t.gross || 0) / receipts) : ''),
    avg != null
      ? '📈 Față de media ultimelor ' +
        (n > 1 ? n + ' ' : '') +
        ['duminici', 'zile de luni', 'zile de marți', 'zile de miercuri', 'zile de joi', 'zile de vineri', 'sâmbete'][
          new Date(today + 'T12:00:00Z').getUTCDay()
        ] +
        ': <b>' +
        pct(net, avg) +
        '</b> (' +
        money(avg) +
        ')'
      : null,
    ly && ly.receipts ? '📅 Aceeași dată anul trecut: ' + money(ly.net) + ' (' + pct(net, Number(ly.net)) + ')' : null,
    '',
    (stores.results || []).length > 1
      ? '🏪 ' + stores.results.map((s) => escHtml(s.name) + ': ' + money(s.net)).join(' · ')
      : null,
    (people.results || []).length
      ? '👤 ' +
        people.results.map((p) => escHtml(p.name) + ': ' + money(p.net) + ' (' + p.receipts + ' bonuri)').join(' · ')
      : null,
    (top.results || []).length
      ? '\n🏆 Top azi:\n' +
        top.results.map((p, i) => i + 1 + '. ' + escHtml(p.name) + ' — ' + p.qty + ' buc').join('\n')
      : null,
    '',
    '🎯 Luna: <b>' +
      money(month?.net) +
      '</b>' +
      (goal ? ' din ' + money(goal) + ' (' + Math.round((Number(month?.net || 0) / goal) * 100) + '%)' : ''),
  ]
    .filter((x) => x !== null)
    .join('\n');
  // Z reports: total of the last 365 days for both stores, in the same 20:00 message.
  await checkZMilestone(env).catch(() => {});
  const zBlock = await zSummaryText(env).catch(() => '');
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

// ---------- Public salary page ----------
// Pay per store: fixed amount for every day worked + a share of the month's
// sales. A day counts as worked when the store has at least one sale that
// day (CloudShop opens a shift with the first receipt; the API has no list
// of shifts). Daily levels are the sales thresholds shown as bonus steps.
const SALARY_RULES = {
  'MAGNET 1': { daily: 150, percent: 7 },
  'MAGNET 2': { daily: 200, percent: 5 },
};
const SALARY_LEVELS = [2000, 3000, 4000, 5000];
// Staff: one entry per person, linked to the CloudShop seller account that is
// on every receipt (name + aliases, e.g. the old "CONSULTANT" account for Masha).
// code = letter in the schedule; percent = her share of the store's day sales;
// role admin = never paid as a consultant. Editable in Setări (app_settings "staff").
const STAFF_DEFAULT = [
  { code: 'D', name: 'DUMITRITA', percent: 7, level: 'middle', role: 'consultant', aliases: [] },
  { code: 'M', name: 'MASHA', percent: 5, level: 'junior', role: 'consultant', aliases: ['CONSULTANT'], shared: true },
  { code: 'A', name: 'ALINA DIGORI', percent: 0, level: '', role: 'admin', aliases: [] },
  // Optional slot in the schedule (no pay) — can be turned into a real person in Setări.
  { code: 'I', name: 'OPȚIONAL', percent: 0, level: '', role: 'extra', aliases: [] },
];
const unpaid = (p) => p.role === 'admin' || p.role === 'extra';
const normName = (s) =>
  String(s || '')
    .trim()
    .toUpperCase();
// The staff list follows CloudShop: every seller account seen on receipts in the
// last 120 days is a consultant automatically (store percent, own letter).
// Saved settings only add what CloudShop does not know: percent, level, admin, old names.
async function staffConfig(env) {
  const saved = await getSetting(env.DB, 'staff', null).catch(() => null);
  const staff = (Array.isArray(saved) && saved.length ? saved : STAFF_DEFAULT).map((p) => ({ ...p }));
  if (!staff.some((p) => p.code === 'I'))
    staff.push({ code: 'I', name: 'OPȚIONAL', percent: 0, level: '', role: 'extra', aliases: [] });
  const sellers = await env.DB.prepare(
    "SELECT employee_name AS name, MAX(document_date) AS last FROM sales_documents WHERE document_date >= ? AND employee_name IS NOT NULL AND employee_name <> '' AND employee_name <> '—' GROUP BY employee_name ORDER BY last DESC"
  )
    .bind(new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10))
    .all()
    .then((r) => r.results || [])
    .catch(() => []);
  const known = staffByName(staff),
    used = new Set(staff.map((p) => p.code).concat('X'));
  for (const s of sellers) {
    const name = normName(s.name);
    if (known.has(name)) continue;
    const code = [...name.replace(/[^A-Z]/g, ''), ...'ABCDEFGHIJKLMNOPQRSTUVWYZ'].find((c) => !used.has(c));
    if (!code) continue;
    used.add(code);
    const p = { code, name, percent: null, level: '', role: 'consultant', aliases: [], auto: true };
    staff.push(p);
    known.set(name, p);
  }
  return staff;
}
function staffByName(staff) {
  const m = new Map();
  for (const p of staff) for (const n of [p.name, ...(p.aliases || [])]) if (n) m.set(normName(n), p);
  return m;
}
const staffNames = (staff) => Object.fromEntries(staff.map((p) => [p.code, p.name]));
const consultantNames = (staff) => Object.fromEntries(staff.filter((p) => !unpaid(p)).map((p) => [p.code, p.name]));
const adminRoles = (staff) =>
  Object.fromEntries(staff.filter(unpaid).map((p) => [p.code, p.role === 'admin' ? 'Admin' : 'Opțional']));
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
// Pay per store day, by who actually sold (the CloudShop account on the receipts).
// A shared till account (shared: true, e.g. MAGNET 2's MASHA/CONSULTANT) is used by
// whoever stands there, so its days go to the person in the schedule for that store.
// Fixed + her percent of the store's day sales + level bonus (split if several).
function dayPays(rows, staff, cfg, today, schedule = []) {
  const idx = staffByName(staff),
    days = new Map();
  const sched = new Map(schedule.map((e) => [e.date + '|' + e.store, e.code]));
  const byCode = new Map(staff.map((p) => [p.code, p]));
  for (const r of rows) {
    if (r.date > today) continue;
    const k = r.date + '|' + r.store;
    if (!days.has(k)) days.set(k, { date: r.date, store: r.store, net: 0, sellers: new Set() });
    const d = days.get(k);
    d.net += Number(r.net) || 0;
    let p = idx.get(normName(r.employee));
    if (p?.shared) {
      const planned = byCode.get(sched.get(k));
      if (planned) p = planned;
    }
    if (p && !unpaid(p) && Number(r.receipts) > 0) d.sellers.add(p.code);
  }
  const r2 = (v) => Math.round(v * 100) / 100,
    out = {};
  for (const [k, d] of days) {
    const rule = SALARY_RULES[d.store];
    if (!rule || !d.sellers.size) continue;
    const lvl = cfg.enabled ? cfg.levels.filter((v) => d.net >= v).length : 0,
      n = d.sellers.size;
    for (const code of d.sellers) {
      const p = staff.find((x) => x.code === code),
        pct = p?.percent ?? rule.percent;
      (out[code] ||= {})[k] = {
        bonus: r2((lvl * cfg.amount) / n),
        pay: r2((rule.daily + (d.net * pct) / 100 + lvl * cfg.amount) / n),
        shared: n > 1,
      };
    }
  }
  return out;
}
const SALARY_LEVEL_BONUS = 25; // lei per level reached in a day (level 3 = 75 lei)
// Bonus system is configurable from the dashboard (app_settings "salary_bonus").
const BONUS_DEFAULT = { enabled: true, levels: SALARY_LEVELS, amount: SALARY_LEVEL_BONUS };
async function bonusConfig(env) {
  const c = await getSetting(env.DB, 'salary_bonus', null).catch(() => null);
  const levels = Array.isArray(c?.levels)
    ? c.levels
        .map(Number)
        .filter((v) => v > 0)
        .sort((a, b) => a - b)
        .slice(0, 8)
    : BONUS_DEFAULT.levels;
  return {
    enabled: c?.enabled ?? BONUS_DEFAULT.enabled,
    levels: levels.length ? levels : BONUS_DEFAULT.levels,
    amount: Number(c?.amount ?? BONUS_DEFAULT.amount) || 0,
  };
}
// Prețuri service: the cost of each part (extra.md, level G), only for a logged-in team member.
// The public page (servicii/preturi.json) holds only client prices; costs live only in D1.
async function handleServiceCosts(env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS service_costs (id INTEGER PRIMARY KEY, cost REAL NOT NULL)').run();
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

// Work schedule (grafic): one consultant code per store and day, or "X" = closed.
async function ensureSchedule(env) {
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS work_schedule (date TEXT NOT NULL, store TEXT NOT NULL, code TEXT NOT NULL, ' +
      'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (date, store))'
  ).run();
}
// Built-in fallback, one letter per day (X = closed), used until the month is saved in D1.
const SCHEDULE_SEED = {
  '2026-12': { 'MAGNET 1': 'DDADDDDDADDDADDDDADDDADDDDAADDD', 'MAGNET 2': 'MMMAMMXMMMAMMXMMAMMMXMMMAMMXMMA' },
};
function seedSchedule(month) {
  const seed = SCHEDULE_SEED[month] || {},
    out = [];
  for (const [store, codes] of Object.entries(seed))
    [...codes].forEach((code, i) => out.push({ date: `${month}-${String(i + 1).padStart(2, '0')}`, store, code }));
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
async function readSchedule(env, month) {
  try {
    await ensureSchedule(env);
    const r = await env.DB.prepare(
      'SELECT date, store, code FROM work_schedule WHERE date >= ? AND date <= ? ORDER BY date'
    )
      .bind(month + '-01', month + '-31')
      .all();
    if (r.results?.length) return r.results;
  } catch (_) {
    /* table missing or D1 limit: fall back */
  }
  return seedSchedule(month);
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
      SALARY_RULES[e.store] &&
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

// Pay per past shift, computed here so the rates themselves are not published.

// Login protection: 5 wrong PINs or passwords from the same IP lock that IP
// for one hour. A correct login clears the counter.
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 60 * 60 * 1000;
let loginTableReady = false;
async function ensureLoginTable(db) {
  if (loginTableReady) return;
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS login_failures (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, first_at INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0)'
    )
    .run();
  loginTableReady = true;
}
function loginKey(request, scope) {
  return scope + ':' + (request.headers.get('CF-Connecting-IP') || 'local');
}
// Minutes left on a lock, or 0 when the IP may try again.
async function loginLockedMinutes(env, request, scope) {
  if (!env.DB) return 0;
  await ensureLoginTable(env.DB);
  const row = await env.DB.prepare('SELECT locked_until FROM login_failures WHERE key = ?')
    .bind(loginKey(request, scope))
    .first();
  const left = Number(row?.locked_until || 0) - Date.now();
  return left > 0 ? Math.ceil(left / 60000) : 0;
}
async function loginFailed(env, request, scope) {
  if (!env.DB) return 0;
  await ensureLoginTable(env.DB);
  const now = Date.now(),
    key = loginKey(request, scope);
  const row = await env.DB.prepare('SELECT fails, first_at FROM login_failures WHERE key = ?').bind(key).first();
  const fresh = !row || now - Number(row.first_at) > LOGIN_LOCK_MS;
  const fails = fresh ? 1 : Number(row.fails) + 1;
  const lockedUntil = fails >= LOGIN_MAX_FAILS ? now + LOGIN_LOCK_MS : 0;
  await env.DB.prepare(
    'INSERT INTO login_failures (key, fails, first_at, locked_until) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET fails=excluded.fails, first_at=excluded.first_at, locked_until=excluded.locked_until'
  )
    .bind(key, fails, fresh ? now : Number(row.first_at), lockedUntil)
    .run();
  return lockedUntil ? Math.ceil(LOGIN_LOCK_MS / 60000) : 0;
}
async function loginSucceeded(env, request, scope) {
  if (!env.DB) return;
  await ensureLoginTable(env.DB);
  await env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(loginKey(request, scope)).run();
}
function lockedMessage(minutes) {
  return 'Prea multe încercări greșite. Încearcă din nou peste ' + minutes + (minutes === 1 ? ' minut.' : ' minute.');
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
// PIN check with the lock applied. Returns { code } on success, { locked: minutes } when
// blocked, { error } for a wrong PIN, or {} when no PIN was sent.
async function checkStaffPin(env, request) {
  const pin = request.headers.get('X-Staff-Pin') || '';
  if (!pin.trim()) return {};
  const locked = await loginLockedMinutes(env, request, 'pin');
  if (locked) return { locked };
  const code = await staffFromPin(env, pin);
  if (code) {
    await loginSucceeded(env, request, 'pin');
    return { code };
  }
  const lockedNow = await loginFailed(env, request, 'pin');
  return lockedNow ? { locked: lockedNow } : { error: 'PIN greșit.' };
}

// ---------- Rapoarte Z ----------
// One row per Z report (store + Z number), entered daily by the consultant or corrected by the admin.
// Consultant: PIN (X-Staff-Pin), adds today's report, sees the current month of the chosen store.
// Admin: dashboard password (X-Dashboard-Key), sees everything, corrects rows (history kept by trigger).
const Z_STORES = { M1: 'MAGNET 1', M2: 'MAGNET 2' };
async function ensureZTables(db) {
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS z_reports (report_id TEXT PRIMARY KEY, store_id TEXT NOT NULL, report_number INTEGER, report_date TEXT NOT NULL, consultant_name TEXT NOT NULL DEFAULT 'DE VERIFICAT', role TEXT NOT NULL DEFAULT 'CONSULTANT' CHECK (role IN ('ADMIN','CONSULTANT','REVIEW')), amount REAL NOT NULL CHECK (amount >= 0), source_file TEXT NOT NULL, source_page INTEGER, source_row INTEGER, verification_status TEXT NOT NULL DEFAULT 'verified' CHECK (verification_status IN ('verified','needs_review')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by TEXT NOT NULL DEFAULT 'import', updated_at TEXT, signed_by TEXT, person_source TEXT, note TEXT, cumulative_register INTEGER, locked_manual INTEGER NOT NULL DEFAULT 0)"
    ),
    db.prepare(
      'CREATE TABLE IF NOT EXISTS z_reports_history (id INTEGER PRIMARY KEY AUTOINCREMENT, report_id TEXT NOT NULL, changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, changed_by TEXT, old_json TEXT, new_json TEXT)'
    ),
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS ux_z_reports_store_number ON z_reports(store_id, report_number)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_z_reports_date ON z_reports(store_id, report_date)'),
    db.prepare(
      "CREATE TRIGGER IF NOT EXISTS trg_z_reports_history AFTER UPDATE ON z_reports BEGIN INSERT INTO z_reports_history (report_id, changed_by, old_json, new_json) VALUES (OLD.report_id, NEW.created_by, json_object('report_date',OLD.report_date,'report_number',OLD.report_number,'amount',OLD.amount,'consultant_name',OLD.consultant_name,'role',OLD.role,'verification_status',OLD.verification_status,'note',OLD.note), json_object('report_date',NEW.report_date,'report_number',NEW.report_number,'amount',NEW.amount,'consultant_name',NEW.consultant_name,'role',NEW.role,'verification_status',NEW.verification_status,'note',NEW.note)); END"
    ),
  ]);
}
async function zStoreIds(db) {
  const rows = await db
    .prepare('SELECT store_id, name FROM stores WHERE name IN (?, ?)')
    .bind(Z_STORES.M1, Z_STORES.M2)
    .all()
    .then((r) => r.results || []);
  const out = {};
  for (const [k, name] of Object.entries(Z_STORES)) {
    const row = rows.find((r) => r.name === name);
    if (row) out[k] = row.store_id;
  }
  return out;
}
const Z_COLS =
  'z.report_id, z.store_id, s.name AS store, z.report_number, z.report_date, z.consultant_name, z.role, z.amount, z.source_file, z.source_page, z.source_row, z.verification_status, z.signed_by, z.note, z.created_by, z.updated_at';
function zText(v, max) {
  return String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
function zAmount(v) {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 1000000 ? Math.round(n * 100) / 100 : null;
}
function zNumber(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 1000000 ? n : null;
}
async function zHistoryRow(db, reportId, by, oldRow, newRow) {
  const pick = (r) =>
    r
      ? JSON.stringify({
          report_date: r.report_date,
          report_number: r.report_number,
          amount: r.amount,
          consultant_name: r.consultant_name,
          role: r.role,
          verification_status: r.verification_status,
          note: r.note ?? null,
        })
      : null;
  await db
    .prepare('INSERT INTO z_reports_history (report_id, changed_by, old_json, new_json) VALUES (?, ?, ?, ?)')
    .bind(reportId, by, pick(oldRow), pick(newRow))
    .run();
}

// Consultant side (PIN).
async function handleZConsultant(request, url, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  await ensureZTables(env.DB);
  const pinCheck = await checkStaffPin(env, request);
  if (!pinCheck.code)
    return json(
      { locked: true, pinError: pinCheck.locked ? lockedMessage(pinCheck.locked) : pinCheck.error || '' },
      pinCheck.locked ? 429 : 401
    );
  const staff = await staffConfig(env);
  const me = staff.find((p) => p.code === pinCheck.code) || { code: pinCheck.code, name: pinCheck.code };
  const role = me.role === 'admin' ? 'ADMIN' : 'CONSULTANT';
  const today = dateInZone(Date.now());
  const from = addDays(today, -2); // consultant: today and the 2 days before
  const ids = await zStoreIds(env.DB);
  const store = url.searchParams.get('store') || '';
  if (request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const key = b.store in Z_STORES ? b.store : '';
    const storeId = ids[key];
    if (!storeId) return json({ error: 'Alege magazinul.' }, 400);
    const number = zNumber(b.number);
    if (!number) return json({ error: 'Scrie numărul raportului Z (doar cifre).' }, 400);
    const amount = zAmount(b.amount);
    if (amount == null) return json({ error: 'Scrie suma din raportul Z (coloana „total”).' }, 400);
    const exists = await env.DB.prepare(
      'SELECT report_date, amount FROM z_reports WHERE store_id = ? AND report_number = ?'
    )
      .bind(storeId, number)
      .first();
    if (exists)
      return json(
        {
          error: `Raportul Z nr. ${number} este deja salvat pentru ${Z_STORES[key]} (${exists.report_date}, ${exists.amount} lei).`,
        },
        409
      );
    const row = {
      report_id: `z-${key.toLowerCase()}-${String(number).padStart(4, '0')}`,
      report_date: today,
      report_number: number,
      amount,
      consultant_name: me.name,
      role,
      verification_status: 'verified',
    };
    await env.DB.prepare(
      "INSERT INTO z_reports (report_id, store_id, report_number, report_date, consultant_name, role, amount, source_file, verification_status, created_by, updated_at, person_source) VALUES (?, ?, ?, ?, ?, ?, ?, 'introdus în pagină', 'verified', ?, CURRENT_TIMESTAMP, 'logare PIN')"
    )
      .bind(row.report_id, storeId, number, today, me.name, role, amount, 'consultant:' + me.code)
      .run();
    await zHistoryRow(env.DB, row.report_id, 'consultant:' + me.code, null, row);
    await checkZMilestone(env).catch(() => {});
    return json({ ok: true, report: row });
  }
  const key = store in Z_STORES ? store : '';
  const reports = key
    ? await env.DB.prepare(
        `SELECT ${Z_COLS} FROM z_reports z LEFT JOIN stores s ON s.store_id = z.store_id WHERE z.store_id = ? AND z.report_date >= ? AND z.report_date <= ? ORDER BY z.report_date DESC, z.report_number DESC`
      )
        .bind(ids[key] || '', from, today)
        .all()
        .then((r) => r.results || [])
    : [];
  return json({ me: { code: me.code, name: me.name, role }, today, from, stores: Z_STORES, store: key, reports });
}

// Admin side (dashboard password, already checked by the caller).
async function handleZAdmin(request, url, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  await ensureZTables(env.DB);
  const ids = await zStoreIds(env.DB);
  if (request.method === 'POST' && url.searchParams.get('telegram') === '1') return json(await sendZSummary(env));
  if (request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const id = zText(b.report_id, 40);
    const old = id ? await env.DB.prepare('SELECT * FROM z_reports WHERE report_id = ?').bind(id).first() : null;
    if (id && !old) return json({ error: 'Raportul nu mai există.' }, 404);
    const date = validDate(b.report_date) ? b.report_date : null;
    const number = zNumber(b.report_number);
    const amount = zAmount(b.amount);
    const name = zText(b.consultant_name, 60).toUpperCase();
    const role = ['ADMIN', 'CONSULTANT', 'REVIEW'].includes(b.role) ? b.role : 'CONSULTANT';
    const status = b.verification_status === 'needs_review' ? 'needs_review' : 'verified';
    const note = zText(b.note, 300) || null;
    if (!date || !number || amount == null || !name)
      return json({ error: 'Completează data, numărul Z, suma și persoana.' }, 400);
    if (old) {
      const clash = await env.DB.prepare(
        'SELECT report_id FROM z_reports WHERE store_id = ? AND report_number = ? AND report_id <> ?'
      )
        .bind(old.store_id, number, id)
        .first();
      if (clash) return json({ error: `Numărul Z ${number} există deja în acest magazin.` }, 409);
      await env.DB.prepare(
        "UPDATE z_reports SET report_date = ?, report_number = ?, amount = ?, consultant_name = ?, role = ?, verification_status = ?, note = ?, locked_manual = 1, created_by = 'admin', updated_at = CURRENT_TIMESTAMP WHERE report_id = ?"
      )
        .bind(date, number, amount, name, role, status, note, id)
        .run();
      await checkZMilestone(env).catch(() => {});
      return json({ ok: true });
    }
    const key = b.store in Z_STORES ? b.store : '';
    if (!ids[key]) return json({ error: 'Alege magazinul.' }, 400);
    const exists = await env.DB.prepare('SELECT 1 FROM z_reports WHERE store_id = ? AND report_number = ?')
      .bind(ids[key], number)
      .first();
    if (exists) return json({ error: `Numărul Z ${number} există deja în acest magazin.` }, 409);
    const rid = `z-${key.toLowerCase()}-${String(number).padStart(4, '0')}`;
    await env.DB.prepare(
      "INSERT INTO z_reports (report_id, store_id, report_number, report_date, consultant_name, role, amount, source_file, verification_status, note, created_by, updated_at, locked_manual) VALUES (?, ?, ?, ?, ?, ?, ?, 'introdus de admin', ?, ?, 'admin', CURRENT_TIMESTAMP, 1)"
    )
      .bind(rid, ids[key], number, date, name, role, amount, status, note)
      .run();
    await zHistoryRow(env.DB, rid, 'admin', null, {
      report_date: date,
      report_number: number,
      amount,
      consultant_name: name,
      role,
      verification_status: status,
      note,
    });
    await checkZMilestone(env).catch(() => {});
    return json({ ok: true });
  }
  const today = dateInZone(Date.now());
  const from = validDate(url.searchParams.get('from')) ? url.searchParams.get('from') : addDays(today, -364);
  const to = validDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
  const reports = await env.DB.prepare(
    `SELECT ${Z_COLS} FROM z_reports z LEFT JOIN stores s ON s.store_id = z.store_id WHERE z.report_date >= ? AND z.report_date <= ? ORDER BY z.report_date, s.name, z.report_number`
  )
    .bind(from, to)
    .all()
    .then((r) => r.results || []);
  const id = url.searchParams.get('history');
  const history = id
    ? await env.DB.prepare(
        'SELECT changed_at, changed_by, old_json, new_json FROM z_reports_history WHERE report_id = ? ORDER BY id DESC LIMIT 50'
      )
        .bind(id)
        .all()
        .then((r) => r.results || [])
    : undefined;
  const storeKeys = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
  return json({ today, from, to, stores: Z_STORES, storeKeys, reports, history });
}

// Rapoarte Z in Telegram: last 365 days for both stores (+ today's reports).
// Added to the 20:00 daily summary; also sent on demand from the admin page
// and once by the minute cron when app_settings "z_telegram_now" is true.
async function zSummaryText(env) {
  await ensureZTables(env.DB);
  const today = dateInZone(Date.now());
  const from = addDays(today, -364);
  const rows = await env.DB.prepare(
    "SELECT COALESCE(s.name, '—') AS store, COUNT(*) AS n, SUM(z.amount) AS total, COUNT(DISTINCT z.report_date) AS days, " +
      'SUM(CASE WHEN z.report_date = ? THEN z.amount ELSE 0 END) AS today_total, SUM(CASE WHEN z.report_date = ? THEN 1 ELSE 0 END) AS today_n ' +
      'FROM z_reports z LEFT JOIN stores s ON s.store_id = z.store_id WHERE z.report_date >= ? AND z.report_date <= ? GROUP BY s.name ORDER BY s.name'
  )
    .bind(today, today, from, today)
    .all()
    .then((r) => r.results || []);
  const total = rows.reduce((a, r) => a + Number(r.total || 0), 0);
  const n = rows.reduce((a, r) => a + Number(r.n || 0), 0);
  const fmt = (d) => d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4);
  return [
    '🧾 <b>Rapoarte Z · ultimele 365 de zile</b>',
    `<i>${fmt(from)} – ${fmt(today)}</i>`,
    '',
    ...rows.map(
      (r) =>
        `🏬 <b>${escHtml(r.store)}</b>: ${money(r.total)} · ${r.n} rapoarte · media ${money(Number(r.total) / Math.max(1, Number(r.days)))}/zi` +
        (Number(r.today_n) ? `\n   azi: ${money(r.today_total)}` : '\n   azi: raportul Z nu e încă introdus')
    ),
    '',
    `💰 <b>Total ambele magazine: ${money(total)}</b> (${n} rapoarte Z)`,
  ].join('\n');
}
async function sendZSummary(env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return { sent: 0, error: 'Telegram nu este configurat.' };
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  if (!chats.length) return { sent: 0, error: 'Niciun chat Telegram legat.' };
  const text = await zSummaryText(env);
  let sent = 0;
  for (const c of chats) {
    try {
      await telegram(env, 'sendMessage', { chat_id: c.id, text, parse_mode: 'HTML', disable_web_page_preview: true });
      sent++;
    } catch (_) {
      /* one chat failing must not stop the others */
    }
  }
  return { sent };
}

// Milestone alerts: the 365-day Z total of both stores crossing 1.000.000 lei, then every +50.000 lei.
// The highest level already announced is kept in app_settings "z_alert_level"; if the rolling total
// drops below it, the level drops too (silently), so crossing it again sends a new alert.
const Z_FIRST_MILESTONE = 1000000;
const Z_STEP = 50000;
const zMilestone = (total) =>
  total < Z_FIRST_MILESTONE ? 0 : Z_FIRST_MILESTONE + Math.floor((total - Z_FIRST_MILESTONE) / Z_STEP) * Z_STEP;
async function checkZMilestone(env) {
  if (!env.DB) return null;
  await ensureZTables(env.DB);
  const today = dateInZone(Date.now());
  const from = addDays(today, -364);
  const row = await env.DB.prepare(
    'SELECT SUM(amount) AS total FROM z_reports WHERE report_date >= ? AND report_date <= ?'
  )
    .bind(from, today)
    .first();
  const total = Number(row?.total || 0);
  const level = zMilestone(total);
  const saved = Number(await getSetting(env.DB, 'z_alert_level', 0)) || 0;
  if (level === saved) return null;
  await setSetting(env.DB, 'z_alert_level', level);
  if (level < saved || !level || !env.TELEGRAM_BOT_TOKEN) return null;
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  const fmt = (d) => d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4);
  const text = [
    `🚀 <b>Prag atins: ${money(level)}</b>`,
    `Încasări după rapoarte Z, ambele magazine, ultimele 365 de zile (${fmt(from)} – ${fmt(today)}): <b>${money(total)}</b>.`,
    `Următorul prag: ${money(level + Z_STEP)}.`,
  ].join('\n');
  for (const c of chats)
    await telegram(env, 'sendMessage', { chat_id: c.id, text, parse_mode: 'HTML' }).catch(() => {});
  return level;
}

// Client unlock codes (phone passwords) are stored encrypted with AES-GCM.
// The key comes from the REPAIR_SECRET Worker secret, or the dashboard key if that is not set.
let unlockKeyPromise = null;
function unlockKey(env) {
  if (!unlockKeyPromise) {
    const secret = env.REPAIR_SECRET || env.DASHBOARD_ACCESS_KEY || '';
    unlockKeyPromise = crypto.subtle
      .digest('SHA-256', new TextEncoder().encode('magnet-unlock:' + secret))
      .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']));
  }
  return unlockKeyPromise;
}
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
async function sealUnlock(env, value) {
  value = String(value || '');
  if (!value || value.startsWith('enc:v1:')) return value;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await unlockKey(env),
    new TextEncoder().encode(value)
  );
  return 'enc:v1:' + b64(iv) + ':' + b64(data);
}
async function openUnlock(env, value) {
  value = String(value || '');
  if (!value.startsWith('enc:v1:')) return value;
  try {
    const [, , iv, data] = value.split(':');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await unlockKey(env), unb64(data));
    return new TextDecoder().decode(plain);
  } catch (_) {
    return '';
  }
}
// Statuses after which the phone is no longer in the shop: the unlock code is erased.
const REPAIR_CLOSED = ['Predat', 'Anulat', 'Arhivat'];

// Consultant passwords: stored hashed in app_settings "staff_pins" as { code: hash }.
async function pinHash(env, code, pin) {
  const data = new TextEncoder().encode(`${code}:${pin}:${env.DASHBOARD_ACCESS_KEY || ''}`);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
async function staffFromPin(env, pin) {
  pin = String(pin || '').trim();
  if (!pin) return null;
  const pins = await getSetting(env.DB, 'staff_pins', {}).catch(() => ({}));
  for (const code of Object.keys(consultantNames(await staffConfig(env))))
    if (pins[code] && pins[code] === (await pinHash(env, code, pin))) return code;
  return null;
}
async function handleStaffPins(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const pins = await getSetting(env.DB, 'staff_pins', {}).catch(() => ({}));
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const code = String(b.code || ''),
      pin = String(b.pin || '').trim();
    if (!consultantNames(await staffConfig(env))[code]) return json({ error: 'Consultant necunoscut.' }, 400);
    if (b.remove) delete pins[code];
    else {
      if (!/^\d{4,8}$/.test(pin)) return json({ error: 'PIN-ul trebuie să aibă 4–8 cifre.' }, 400);
      for (const c of Object.keys(pins))
        if (c !== code && pins[c] === (await pinHash(env, c, pin)))
          return json({ error: 'PIN-ul e deja folosit de alt consultant.' }, 400);
      pins[code] = await pinHash(env, code, pin);
    }
    try {
      await setSetting(env.DB, 'staff_pins', pins);
    } catch (err) {
      return json({ error: 'Nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  const names = consultantNames(await staffConfig(env));
  return json({ staff: names, set: Object.fromEntries(Object.keys(names).map((c) => [c, !!pins[c]])) });
}

async function handleSalary(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const today = dateInZone(new Date().toISOString());
  const from = today.slice(0, 8) + '01';
  const sellerRows =
    (
      await env.DB.prepare(
        "SELECT d.document_date AS date, COALESCE(st.name, '') AS store, COALESCE(d.employee_name, '') AS employee, " +
          'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, ' +
          'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts ' +
          'FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
          'WHERE d.document_date >= ? AND d.document_date <= ? GROUP BY d.document_date, d.store_id, d.employee_name ORDER BY d.document_date'
      )
        .bind(from, today)
        .all()
    ).results || [];
  // Store day totals (all sellers together).
  const totals = new Map();
  for (const r of sellerRows) {
    const k = r.date + '|' + r.store,
      t = totals.get(k) || { date: r.date, store: r.store, net: 0, receipts: 0 };
    t.net += Number(r.net) || 0;
    t.receipts += Number(r.receipts) || 0;
    totals.set(k, t);
  }
  const rows = { results: [...totals.values()] };
  const updated = await env.DB.prepare('SELECT MAX(synced_at) AS at FROM sales_documents WHERE document_date = ?')
    .bind(today)
    .first()
    .catch(() => null);
  const stores = Object.entries(SALARY_RULES).map(([name, rule]) => {
    const days = (rows.results || [])
      .filter((r) => r.store === name)
      .map((r) => ({
        date: r.date,
        net: Number(r.net) || 0,
        worked: Number(r.receipts) > 0,
      }));
    const monthNet = days.reduce((s, d) => s + d.net, 0);
    const daysWorked = days.filter((d) => d.worked).length;
    return {
      store: name,
      days,
      monthNet,
      daysWorked,
    };
  });
  const schedule = await readSchedule(env, today.slice(0, 7)).catch(() => []);
  const cfg = await bonusConfig(env);
  // Next month's schedule, read-only for the consultants (no pay).
  const nm = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 7);
  const nextSchedule = await readSchedule(env, nm).catch(() => []);
  const staff = await staffConfig(env);
  const base = {
    nextMonth: nm,
    nextSchedule,
    month: today.slice(0, 7),
    today,
    staff: { ...consultantNames(staff) },
    roles: adminRoles(staff),
    schedule,
  };
  // Each consultant sees only her own pay, after her own password.
  const pinCheck = await checkStaffPin(env, request);
  const code = pinCheck.code;
  if (!code)
    return json({
      ...base,
      locked: true,
      pinError: pinCheck.locked ? lockedMessage(pinCheck.locked) : pinCheck.error || '',
    });
  // Her days = days she actually sold (CloudShop) + her planned shifts from the schedule.
  const pay = dayPays(sellerRows, staff, cfg, today, schedule)[code] || {};
  const mine = new Set([
    ...Object.keys(pay),
    ...schedule.filter((e) => e.code === code).map((e) => e.date + '|' + e.store),
  ]);
  const myStores = stores.map((st) => ({
    store: st.store,
    days: st.days.filter((d) => mine.has(d.date + '|' + st.store)),
  }));
  return json({
    ...base,
    me: code,
    worked: Object.keys(pay),
    levels: cfg.levels,
    levelBonus: cfg.enabled ? cfg.amount : 0,
    bonusEnabled: cfg.enabled,
    pay,
    updatedAt: updated?.at || null,
    stores: myStores,
  });
}

// Protected payroll: per store and day, who sold (pontaj) with first/last receipt
// time, so the owner can calculate salaries for any month.
async function handlePayroll(url, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const today = dateInZone(new Date().toISOString());
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '')
    ? url.searchParams.get('month')
    : today.slice(0, 7);
  const from = month + '-01',
    to = month + '-31';
  const rows = await env.DB.prepare(
    "SELECT d.document_date AS date, COALESCE(st.name, '') AS store, COALESCE(d.employee_name, '') AS employee, " +
      'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, ' +
      'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts, MIN(d.document_time) AS first, MAX(d.document_time) AS last ' +
      'FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
      'WHERE d.document_date >= ? AND d.document_date <= ? GROUP BY d.document_date, d.store_id, d.employee_name ORDER BY d.document_date'
  )
    .bind(from, to)
    .all();
  const schedule = await readSchedule(env, month).catch(() => []);
  const cfg = await bonusConfig(env);
  const staff = await staffConfig(env);
  return json({
    month,
    today,
    rules: SALARY_RULES,
    levels: cfg.levels,
    levelBonus: cfg.enabled ? cfg.amount : 0,
    bonusEnabled: cfg.enabled,
    staff: staffNames(staff),
    staffList: staff,
    roles: adminRoles(staff),
    schedule,
    rows: rows.results || [],
  });
}

let repairSchemaReady = false;
const REPAIR_STATUSES = [
  'Primit',
  'În diagnosticare',
  'În așteptarea aprobării',
  'În reparație',
  'Gata',
  'Predat',
  'Anulat',
  'Arhivat',
];
const REPAIR_FIELDS = [
  ['client_name', 'clientName'],
  ['client_phone', 'clientPhone'],
  ['brand', 'brand'],
  ['model', 'model'],
  ['imei', 'imei'],
  ['serial', 'serial'],
  ['unlock_code', 'unlockCode'],
  ['accessories', 'accessories'],
  ['condition_notes', 'condition'],
  ['issue', 'issue'],
  ['price_estimate', 'priceEstimate'],
  ['status', 'status'],
];

async function ensureRepairTables(db) {
  if (repairSchemaReady) return;
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS repair_tickets (' +
        'id TEXT PRIMARY KEY, ticket_code TEXT NOT NULL UNIQUE, client_name TEXT NOT NULL, client_phone TEXT NOT NULL, ' +
        "brand TEXT NOT NULL, model TEXT NOT NULL, imei TEXT NOT NULL, serial TEXT NOT NULL DEFAULT '', unlock_code TEXT NOT NULL DEFAULT '', " +
        "accessories TEXT NOT NULL DEFAULT '', condition_notes TEXT NOT NULL DEFAULT '', issue TEXT NOT NULL, price_estimate REAL NOT NULL DEFAULT 0, " +
        "status TEXT NOT NULL DEFAULT 'Primit', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        'created_by TEXT NOT NULL, updated_by TEXT NOT NULL, cancelled_at TEXT, archived_at TEXT)'
    )
    .run();
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS repair_audit (' +
        "id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL, action TEXT NOT NULL, field_name TEXT NOT NULL DEFAULT '', " +
        "old_value TEXT NOT NULL DEFAULT '', new_value TEXT NOT NULL DEFAULT '', actor_code TEXT NOT NULL, actor_name TEXT NOT NULL, " +
        'created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_search_imei ON repair_tickets(imei)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_search_phone ON repair_tickets(client_phone)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_search_code ON repair_tickets(ticket_code)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_audit_ticket ON repair_audit(ticket_id, created_at)').run();
  repairSchemaReady = true;
}

// Next ticket number for the year, taken atomically from a counter in app_settings.
// The first time a year is used, the counter starts after the highest existing number.
async function nextTicketNumber(db, year) {
  await ensureSettings(db);
  const row = await db
    .prepare(
      'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ' +
        '(SELECT COALESCE(MAX(CAST(substr(ticket_code, 10) AS INTEGER)), 0) + 1 FROM repair_tickets WHERE ticket_code LIKE ?), CURRENT_TIMESTAMP) ' +
        'ON CONFLICT(key) DO UPDATE SET value = CAST(app_settings.value AS INTEGER) + 1, updated_at = CURRENT_TIMESTAMP RETURNING value'
    )
    .bind('repair_seq_' + year, 'MAG-' + year + '-%')
    .first();
  return Number(row?.value || 1);
}

// Encrypt unlock codes saved before encryption existed, and erase them on closed tickets.
let unlockCodesSealed = false;
async function sealPlainUnlockCodes(env) {
  if (unlockCodesSealed) return;
  await env.DB.prepare(
    "UPDATE repair_tickets SET unlock_code = '' WHERE unlock_code <> '' AND status IN ('Predat','Anulat','Arhivat')"
  ).run();
  const rows = await env.DB.prepare(
    "SELECT id, unlock_code FROM repair_tickets WHERE unlock_code <> '' AND unlock_code NOT LIKE 'enc:v1:%'"
  ).all();
  const stmts = [];
  for (const row of rows.results || [])
    stmts.push(
      env.DB.prepare('UPDATE repair_tickets SET unlock_code = ? WHERE id = ?').bind(
        await sealUnlock(env, row.unlock_code),
        row.id
      )
    );
  if (stmts.length) await env.DB.batch(stmts);
  await env.DB.prepare(
    "UPDATE repair_audit SET old_value = CASE WHEN old_value <> '' THEN '••••' ELSE '' END, new_value = CASE WHEN new_value <> '' THEN '••••' ELSE '' END WHERE field_name = 'unlockCode' AND (old_value NOT IN ('', '••••') OR new_value NOT IN ('', '••••'))"
  ).run();
  unlockCodesSealed = true;
}

function repairText(value, max = 500) {
  return String(value ?? '')
    .trim()
    .slice(0, max);
}

async function repairRow(env, row) {
  return {
    id: row.id,
    ticketCode: row.ticket_code,
    clientName: row.client_name,
    clientPhone: row.client_phone,
    brand: row.brand,
    model: row.model,
    imei: row.imei,
    serial: row.serial || '',
    unlockCode: await openUnlock(env, row.unlock_code),
    accessories: row.accessories || '',
    condition: row.condition_notes || '',
    issue: row.issue,
    priceEstimate: Number(row.price_estimate || 0),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    cancelledAt: row.cancelled_at,
    archivedAt: row.archived_at,
  };
}

async function repairActor(request, env) {
  const check = await checkStaffPin(env, request);
  if (check.locked) return { locked: check.locked };
  const code = check.code;
  if (!code) return null;
  const staff = await staffConfig(env);
  const person = staff.find((item) => item.code === code);
  return { code, name: person?.name || code };
}

// Phone numbers are compared by their last 8 digits, so 069123456, +37369123456
// and "069 123 456" all match the same client.
const phoneDigits = (value) =>
  String(value || '')
    .replace(/\D/g, '')
    .slice(-8);
async function repairTicketByPublicQuery(db, ticketCode, phone) {
  const wanted = phoneDigits(phone);
  if (wanted.length < 8) return null;
  const row = await db
    .prepare(
      'SELECT ticket_code, client_phone, brand, model, issue, price_estimate, status, updated_at FROM repair_tickets ' +
        "WHERE ticket_code = ? COLLATE NOCASE AND status <> 'Arhivat'"
    )
    .bind(ticketCode.trim().toUpperCase())
    .first();
  if (!row || phoneDigits(row.client_phone) !== wanted) return null;
  return {
    ticketCode: row.ticket_code,
    device: row.brand + ' ' + row.model,
    issue: row.issue,
    priceEstimate: Number(row.price_estimate || 0),
    status: row.status,
    updatedAt: row.updated_at,
  };
}

// ---- SMS to the repair client through sms.md (https://sms.md/en/developers) ----
// Secrets: SMS_MD_TOKEN (Settings → API on app.sms.md). Variable: SMS_MD_SENDER (approved sender name).

// Latin letters only, so one SMS holds 160 characters instead of 70.
const SMS_RO = {
  ă: 'a',
  â: 'a',
  î: 'i',
  ș: 's',
  ş: 's',
  ț: 't',
  ţ: 't',
  Ă: 'A',
  Â: 'A',
  Î: 'I',
  Ș: 'S',
  Ş: 'S',
  Ț: 'T',
  Ţ: 'T',
};
const smsPlain = (text) =>
  String(text || '')
    .replace(/[ăâîșşțţĂÂÎȘŞȚŢ]/g, (ch) => SMS_RO[ch])
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\r/g, '')
    .replace(/\t/g, ' ')
    .trim();
// One SMS (max 160 Latin characters), one fact per line. Same text as the pop-up preview in reparatii/app.mjs.
function repairSmsLines({ name, device, code, status, price }) {
  const hi = 'Buna ziua' + (name ? ', ' + name : '') + '!';
  const tel = 'Tel: 069669900';
  const ticket = 'Nr. ticket: ' + code;
  const lines = {
    Primit: [hi, 'Am primit ' + device + ' in reparatie.', ticket, 'Va anuntam cand e gata.', tel],
    'În diagnosticare': [hi, device + ' este in diagnosticare.', ticket, 'Va anuntam pretul in curand.', tel],
    'În așteptarea aprobării': [
      hi,
      device + ': diagnosticul e gata.',
      price ? 'Pret reparatie: ' + price + ' lei.' : 'Va sunam pentru pret.',
      'Confirmati la 069669900.',
      ticket,
    ],
    'În reparație': [hi, device + ' este in reparatie.', ticket, 'Va anuntam cand e gata.', tel],
    Gata: [hi, device + ' e gata, il puteti ridica.', ticket, 'Va asteptam la MAGNET.', tel],
    Anulat: [hi, device + ': reparatia a fost anulata.', ticket, 'Va rugam sa ne contactati.', tel],
  }[status] || [hi, device + ': status ' + status + '.', ticket, tel];
  return ['MAGNET Orhei', ...lines].join('\n');
}
function repairSmsText(row) {
  return smsPlain(
    repairSmsLines({
      name: String(row.client_name || '')
        .trim()
        .split(/\s+/)[0],
      device: (row.brand + ' ' + row.model).trim(),
      code: row.ticket_code,
      status: row.status,
      price: Number(row.price_estimate) || 0,
    })
  ).slice(0, 480);
}
function smsNumber(value) {
  const d = String(value || '').replace(/\D/g, '');
  if (d.startsWith('373') && d.length === 11) return '+' + d;
  if (d.length === 9 && d.startsWith('0')) return '+373' + d.slice(1);
  if (d.length === 8) return '+373' + d;
  return '';
}
async function sendRepairSms(env, row, customText = '') {
  if (!env.SMS_MD_TOKEN || !env.SMS_MD_SENDER)
    return { error: 'Trimiterea SMS nu este configurată încă.', notConfigured: true };
  const to = smsNumber(row.client_phone);
  if (!to) return { error: 'Numărul clientului nu pare un număr din Moldova.' };
  const text = customText ? smsPlain(customText).slice(0, 480) : repairSmsText(row);
  if (!text) return { error: 'Textul SMS-ului este gol.' };
  const response = await fetch('https://api.sms.md/v3/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Token': env.SMS_MD_TOKEN },
    body: JSON.stringify({ from: env.SMS_MD_SENDER, to, text }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status !== 'success') {
    const code = String(data.code || response.status);
    const why =
      {
        SCOPE_FORBIDDEN: 'tokenul nu are dreptul messages:send',
        VALIDATION_ERROR: 'numărul sau numele expeditorului nu e acceptat',
        UNAUTHORIZED: 'tokenul nu e valid',
      }[code] || (response.status === 401 ? 'tokenul nu e valid' : 'cod ' + code);
    return { error: 'sms.md n-a trimis mesajul: ' + why + '.', status: response.status };
  }
  return { ok: true, to, text, id: data.data?.id, cost: data.data?.cost };
}

async function handleRepairs(request, url, env) {
  try {
    if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
    await ensureRepairTables(env.DB);
    const actor = await repairActor(request, env);
    if (actor?.locked) return json({ error: lockedMessage(actor.locked) }, 429);
    if (!actor) return json({ error: 'PIN de consultant lipsă sau incorect.' }, 401);
    await sealPlainUnlockCodes(env);

    if (request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch (_) {
        return json({ error: 'Date invalide.' }, 400);
      }
      const action = String(body.action || 'create');
      const now = new Date().toISOString();

      if (action === 'create') {
        const required = ['clientName', 'clientPhone', 'brand', 'model', 'imei', 'issue'];
        if (required.some((key) => !repairText(body[key])))
          return json({ error: 'Completează toate câmpurile obligatorii.' }, 400);
        const priceEstimate = Number(body.priceEstimate);
        if (!Number.isFinite(priceEstimate) || priceEstimate < 0 || priceEstimate > 100000000)
          return json({ error: 'Preț aproximativ invalid.' }, 400);
        const year = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric' }).format(new Date());
        const ticketCode = 'MAG-' + year + '-' + String(await nextTicketNumber(env.DB, year)).padStart(5, '0');
        const id = crypto.randomUUID();
        await env.DB.prepare(
          'INSERT INTO repair_tickets (id,ticket_code,client_name,client_phone,brand,model,imei,serial,unlock_code,accessories,condition_notes,issue,price_estimate,status,created_at,updated_at,created_by,updated_by) ' +
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'Primit',?,?,?,?)"
        )
          .bind(
            id,
            ticketCode,
            repairText(body.clientName, 160),
            repairText(body.clientPhone, 40),
            repairText(body.brand, 80),
            repairText(body.model, 120),
            repairText(body.imei, 32),
            repairText(body.serial, 80),
            await sealUnlock(env, repairText(body.unlockCode, 120)),
            repairText(body.accessories, 300),
            repairText(body.condition, 500),
            repairText(body.issue, 1000),
            priceEstimate,
            now,
            now,
            actor.code,
            actor.code
          )
          .run();
        await env.DB.prepare(
          'INSERT INTO repair_audit (ticket_id,action,actor_code,actor_name,created_at) VALUES (?,?,?,?,?)'
        )
          .bind(id, 'Ticket creat', actor.code, actor.name, now)
          .run();
        const row = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
        return json({ ticket: await repairRow(env, row) }, 201);
      }

      const id = repairText(body.id, 80);
      const current = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
      if (!current) return json({ error: 'Ticketul nu există.' }, 404);

      if (action === 'update') {
        const changes = [];
        for (const [column, key] of REPAIR_FIELDS) {
          if (body[key] === undefined) continue;
          const value =
            key === 'priceEstimate' ? Number(body[key]) : repairText(body[key], key === 'issue' ? 1000 : 500);
          if (key === 'priceEstimate' && (!Number.isFinite(value) || value < 0))
            return json({ error: 'Preț aproximativ invalid.' }, 400);
          if (key === 'status' && !REPAIR_STATUSES.includes(value)) return json({ error: 'Statut invalid.' }, 400);
          const oldValue =
            key === 'unlockCode' ? await openUnlock(env, current[column]) : String(current[column] ?? '');
          if (oldValue !== String(value)) {
            if (key === 'unlockCode')
              changes.push({
                column,
                key,
                value: await sealUnlock(env, value),
                oldValue: oldValue ? '••••' : '',
                shown: value ? '••••' : '',
              });
            else changes.push({ column, key, value, oldValue });
          }
        }
        if (!changes.length) return json({ ticket: await repairRow(env, current), changed: 0 });
        const setters = changes.map((change) => change.column + ' = ?').concat(['updated_at = ?', 'updated_by = ?']);
        await env.DB.prepare('UPDATE repair_tickets SET ' + setters.join(', ') + ' WHERE id = ?')
          .bind(...changes.map((change) => change.value), now, actor.code, id)
          .run();
        await env.DB.batch(
          changes.map((change) =>
            env.DB.prepare(
              'INSERT INTO repair_audit (ticket_id,action,field_name,old_value,new_value,actor_code,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)'
            ).bind(
              id,
              'Câmp modificat',
              change.key,
              change.oldValue,
              String(change.shown ?? change.value),
              actor.code,
              actor.name,
              now
            )
          )
        );
        const row = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
        return json({ ticket: await repairRow(env, row), changed: changes.length });
      }

      if (action === 'status') {
        const status = repairText(body.status, 80);
        if (!REPAIR_STATUSES.includes(status)) return json({ error: 'Statut invalid.' }, 400);
        const timestampColumn = status === 'Anulat' ? 'cancelled_at' : status === 'Arhivat' ? 'archived_at' : '';
        const extra =
          (timestampColumn ? ', ' + timestampColumn + ' = ?' : '') +
          (REPAIR_CLOSED.includes(status) ? ", unlock_code = ''" : '');
        const binds = timestampColumn ? [status, now, actor.code, now] : [status, now, actor.code];
        await env.DB.prepare(
          'UPDATE repair_tickets SET status = ?, updated_at = ?, updated_by = ?' + extra + ' WHERE id = ?'
        )
          .bind(...binds, id)
          .run();
        await env.DB.prepare(
          'INSERT INTO repair_audit (ticket_id,action,field_name,old_value,new_value,actor_code,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)'
        )
          .bind(id, 'Statut schimbat', 'status', current.status, status, actor.code, actor.name, now)
          .run();
        const row = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
        return json({ ticket: await repairRow(env, row) });
      }
      if (action === 'sms') {
        const recent = await env.DB.prepare(
          "SELECT created_at FROM repair_audit WHERE ticket_id = ? AND action = 'SMS trimis' ORDER BY created_at DESC LIMIT 1"
        )
          .bind(id)
          .first();
        if (recent && Date.now() - Date.parse(recent.created_at) < 60000)
          return json({ error: 'Un SMS a fost trimis acum mai puțin de un minut.' }, 429);
        const sent = await sendRepairSms(env, current, typeof body.text === 'string' ? body.text : '');
        if (!sent.ok)
          return json({ error: sent.error, notConfigured: !!sent.notConfigured }, sent.notConfigured ? 503 : 502);
        await env.DB.prepare(
          'INSERT INTO repair_audit (ticket_id,action,field_name,old_value,new_value,actor_code,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)'
        )
          .bind(id, 'SMS trimis', 'sms', sent.to, sent.text, actor.code, actor.name, now)
          .run();
        return json({ sent: true, to: sent.to, text: sent.text });
      }
      return json({ error: 'Acțiune necunoscută.' }, 400);
    }

    const action = url.searchParams.get('mode') || 'list';
    if (action === 'list') {
      const query = repairText(url.searchParams.get('q'), 120);
      const status = repairText(url.searchParams.get('status'), 80);
      const where = [];
      const binds = [];
      if (query) {
        where.push('(ticket_code LIKE ? OR imei LIKE ? OR model LIKE ? OR client_phone LIKE ?)');
        binds.push('%' + query + '%', '%' + query + '%', '%' + query + '%', '%' + query + '%');
      }
      if (status && REPAIR_STATUSES.includes(status)) {
        where.push('status = ?');
        binds.push(status);
      }
      const rows = await env.DB.prepare(
        'SELECT * FROM repair_tickets ' +
          (where.length ? 'WHERE ' + where.join(' AND ') : '') +
          ' ORDER BY updated_at DESC LIMIT 200'
      )
        .bind(...binds)
        .all();
      return json({
        tickets: await Promise.all((rows.results || []).map((row) => repairRow(env, row))),
        statuses: REPAIR_STATUSES,
        me: actor,
        sms: Boolean(env.SMS_MD_TOKEN && env.SMS_MD_SENDER),
      });
    }
    if (action === 'audit') {
      const id = repairText(url.searchParams.get('id'), 80);
      const rows = await env.DB.prepare(
        'SELECT action,field_name,old_value,new_value,actor_code,actor_name,created_at FROM repair_audit WHERE ticket_id = ? ORDER BY created_at DESC, id DESC'
      )
        .bind(id)
        .all();
      return json({ audit: rows.results || [] });
    }
    return json({ error: 'Acțiune necunoscută.' }, 400);
  } catch (error) {
    console.error('repairs request failed', error);
    return json({ error: 'Eroare internă Reparații: ' + String(error?.message || error).slice(0, 240) }, 500);
  }
}

// ---------- Taxes / expenses ----------
// Stored in the existing D1 database; no separate service or database is used.
let taxSchemaReady = false;
async function ensureTaxTables(db) {
  if (taxSchemaReady) return;
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS tax_obligations (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'once', fiscal_period TEXT NOT NULL DEFAULT '', due_date TEXT NOT NULL, submit_due_date TEXT NOT NULL DEFAULT '', payment_due_date TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, store TEXT NOT NULL DEFAULT 'all', status TEXT NOT NULL DEFAULT 'todo', submitted_at TEXT, paid_at TEXT, document_ref TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
    )
    .run();
  const info = await db.prepare('PRAGMA table_info(tax_obligations)').all();
  const columns = new Set((info.results || []).map((column) => column.name));
  if (!columns.has('fiscal_period'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN fiscal_period TEXT NOT NULL DEFAULT ''").run();
  if (!columns.has('document_ref'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN document_ref TEXT NOT NULL DEFAULT ''").run();
  if (!columns.has('submit_due_date'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN submit_due_date TEXT NOT NULL DEFAULT ''").run();
  if (!columns.has('payment_due_date'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN payment_due_date TEXT NOT NULL DEFAULT ''").run();
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS tax_payroll (employee_key TEXT PRIMARY KEY, display_name TEXT NOT NULL, gross REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    )
    .run();
  const payrollInfo = await db.prepare('PRAGMA table_info(tax_payroll)').all();
  const payrollColumns = new Set((payrollInfo.results || []).map((column) => column.name));
  if (!payrollColumns.has('personal_exemption'))
    await db.prepare('ALTER TABLE tax_payroll ADD COLUMN personal_exemption REAL NOT NULL DEFAULT 29700').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_tax_obligations_due ON tax_obligations(due_date, status)').run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_tax_obligations_submit_due ON tax_obligations(submit_due_date, submitted_at)'
    )
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_tax_obligations_payment_due ON tax_obligations(payment_due_date, paid_at)')
    .run();
  taxSchemaReady = true;
}
async function handleTaxes(request, url, env) {
  // Safety gate: this branch frontend calls the live API. Keep the module inert
  // until an explicit deployment enables TAXES_ENABLED=true.
  if (env.TAXES_ENABLED !== 'true') return json({ error: 'Modulul Taxe nu este activat încă.' }, 503);
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  await ensureTaxTables(env.DB);
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    if (b.action === 'payroll') {
      const people = Array.isArray(b.people) ? b.people : [];
      const staff = await staffConfig(env);
      const allowed = new Map(staff.filter((p) => p.role !== 'extra').map((p) => [p.code, p.name]));
      const stmts = people
        .filter((p) => allowed.has(String(p.id)))
        .map((p) =>
          env.DB.prepare(
            'INSERT INTO tax_payroll (employee_key, display_name, gross, personal_exemption, updated_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(employee_key) DO UPDATE SET display_name=excluded.display_name, gross=excluded.gross, personal_exemption=excluded.personal_exemption, updated_at=CURRENT_TIMESTAMP'
          ).bind(
            String(p.id),
            allowed.get(String(p.id)),
            Math.max(0, Math.min(1000000, Number(p.gross) || 0)),
            Math.max(0, Math.min(1000000, Number(p.personal_exemption ?? 29700) || 0))
          )
        );
      if (stmts.length) await env.DB.batch(stmts);
      const rows = await env.DB.prepare(
        'SELECT employee_key AS id, display_name AS name, gross, personal_exemption FROM tax_payroll ORDER BY employee_key'
      ).all();
      return json({ people: rows.results || [] });
    }
    if (b.action === 'save') {
      const id = String(b.id || crypto.randomUUID()).slice(0, 80);
      const title = String(b.title || '')
        .trim()
        .slice(0, 160);
      const allowedCategories = [
        'Declarații fiscale',
        'Taxe locale',
        'Salubrizare',
        'Angajați',
        'Cheltuieli',
        'Furnizori',
        'Documente pentru contabil',
      ];
      const category = allowedCategories.includes(b.category) ? b.category : 'Cheltuieli';
      const frequency = ['monthly', 'quarterly', 'semiannual', 'once'].includes(b.frequency) ? b.frequency : 'once';
      const fiscalPeriod = String(b.fiscal_period || '')
        .trim()
        .slice(0, 40);
      const submitDue = String(b.submit_due_date || '').trim();
      const paymentDue = String(b.payment_due_date || '').trim();
      const due = String(b.due_date || paymentDue || submitDue || '');
      const amount = Number(b.amount);
      const documentRef = String(b.document_ref || '')
        .trim()
        .slice(0, 300);
      const knownStores = await env.DB.prepare(
        "SELECT name FROM stores WHERE name IS NOT NULL AND name <> '' AND name <> '—'"
      ).all();
      const store =
        b.store === 'all' || (knownStores.results || []).some((x) => x.name === b.store)
          ? String(b.store || 'all')
          : 'all';
      if (
        !title ||
        !fiscalPeriod ||
        (!submitDue && !paymentDue) ||
        (submitDue && !validDate(submitDue)) ||
        (paymentDue && !validDate(paymentDue)) ||
        !validDate(due)
      )
        return json(
          {
            error: 'Completează denumirea, perioada fiscală și cel puțin un termen valid pentru depunere sau achitare.',
          },
          400
        );
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000000)
        return json({ error: 'Suma trebuie să fie între 0 și 100.000.000 MDL.' }, 400);
      const status = ['todo', 'submitted', 'paid'].includes(b.status) ? b.status : 'todo';
      if ((status === 'submitted' || status === 'paid') && !documentRef)
        return json({ error: 'Adaugă referința documentului înainte de confirmare.' }, 400);
      const submittedAt = status === 'submitted' && validDate(b.submitted_at) ? b.submitted_at : null;
      const paidAt = status === 'paid' && validDate(b.paid_at) ? b.paid_at : null;
      await env.DB.prepare(
        'INSERT INTO tax_obligations (id,title,category,frequency,fiscal_period,due_date,submit_due_date,payment_due_date,amount,store,status,submitted_at,paid_at,document_ref,notes,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET title=excluded.title,category=excluded.category,frequency=excluded.frequency,fiscal_period=excluded.fiscal_period,due_date=excluded.due_date,submit_due_date=excluded.submit_due_date,payment_due_date=excluded.payment_due_date,amount=excluded.amount,store=excluded.store,status=excluded.status,submitted_at=excluded.submitted_at,paid_at=excluded.paid_at,document_ref=excluded.document_ref,notes=excluded.notes,updated_at=CURRENT_TIMESTAMP'
      )
        .bind(
          id,
          title,
          category,
          frequency,
          fiscalPeriod,
          due,
          submitDue,
          paymentDue,
          amount,
          store,
          status,
          submittedAt,
          paidAt,
          documentRef,
          String(b.notes || '').slice(0, 500)
        )
        .run();
    } else if (b.action === 'delete') {
      await env.DB.prepare('DELETE FROM tax_obligations WHERE id = ?')
        .bind(String(b.id || ''))
        .run();
    }
  }
  const [items, people, chats, staff, stores] = await Promise.all([
    env.DB.prepare(
      'SELECT id,title,category,frequency,fiscal_period,due_date,submit_due_date,payment_due_date,amount,store,status,submitted_at,paid_at,document_ref,notes FROM tax_obligations ORDER BY due_date,category,title'
    ).all(),
    env.DB.prepare(
      'SELECT employee_key AS id,display_name AS name,gross,personal_exemption FROM tax_payroll ORDER BY employee_key'
    ).all(),
    getSetting(env.DB, 'telegram_chats', []),
    staffConfig(env),
    env.DB.prepare(
      "SELECT DISTINCT name FROM stores WHERE name IS NOT NULL AND name <> '' AND name <> '—' ORDER BY name"
    ).all(),
  ]);
  return json({
    obligations: items.results || [],
    people: people.results || [],
    staff,
    stores: (stores.results || []).map((x) => x.name),
    telegram: { configured: !!env.TELEGRAM_BOT_TOKEN, chats: chats.length },
  });
}
async function sendTaxReminders(env) {
  if (env.TAXES_ENABLED !== 'true' || !env.DB || !env.TELEGRAM_BOT_TOKEN) return;
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  if (!chats.length) return;
  const today = dateInZone(new Date().toISOString());
  const tomorrow = addDays(today, 1);
  const rows = await env.DB.prepare(
    "SELECT title,category,fiscal_period,due_date,submit_due_date,payment_due_date,amount,store,status,submitted_at,paid_at FROM tax_obligations WHERE ((submit_due_date >= ? AND submit_due_date <= ? AND submitted_at IS NULL) OR (payment_due_date >= ? AND payment_due_date <= ? AND paid_at IS NULL) OR ((submit_due_date = '' OR payment_due_date = '') AND due_date >= ? AND due_date <= ? AND status <> 'paid')) ORDER BY due_date,category,title"
  )
    .bind(today, tomorrow, today, tomorrow, today, tomorrow)
    .all();
  if (!rows.results?.length) return;
  const heading = '⏰ MAGNET · Termene de depunere și achitare';
  const lines = [];
  for (const x of rows.results) {
    const store = escHtml(x.store === 'all' ? 'Toate magazinele' : x.store);
    const period = escHtml(x.fiscal_period || '');
    const item = escHtml(x.title);
    if (x.submit_due_date && !x.submitted_at && x.submit_due_date >= today && x.submit_due_date <= tomorrow)
      lines.push(
        '• <b>DEPUNERE · ' +
          (x.submit_due_date === today ? 'ASTĂZI' : 'MÂINE') +
          ' · ' +
          item +
          '</b> (' +
          period +
          ') — ' +
          store
      );
    if (x.payment_due_date && !x.paid_at && x.payment_due_date >= today && x.payment_due_date <= tomorrow)
      lines.push(
        '• <b>ACHITARE · ' +
          (x.payment_due_date === today ? 'ASTĂZI' : 'MÂINE') +
          ' · ' +
          item +
          '</b> (' +
          period +
          ') — ' +
          money(x.amount) +
          ' · ' +
          store
      );
    if (
      !x.submit_due_date &&
      !x.payment_due_date &&
      x.due_date >= today &&
      x.due_date <= tomorrow &&
      x.status !== 'paid'
    )
      lines.push(
        '• <b>TERMEN · ' +
          (x.due_date === today ? 'ASTĂZI' : 'MÂINE') +
          ' · ' +
          item +
          '</b> (' +
          period +
          ') — ' +
          money(x.amount) +
          ' · ' +
          store
      );
  }
  if (!lines.length) return;
  const message = heading + '\n' + lines.join('\n') + '\n\nVerifică modulul Taxe din dashboard MAGNET.';
  for (const chat of chats) {
    const deliveryKey = 'tax_reminders_sent_' + today + '_' + String(chat.id);
    if (await getSetting(env.DB, deliveryKey, false)) continue;
    try {
      await telegram(env, 'sendMessage', {
        chat_id: chat.id,
        text: message,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      await setSetting(env.DB, deliveryKey, true);
    } catch (_) {
      /* The hourly cron retries failed destinations later in the day. */
    }
  }
}

// Monthly sales goals live in D1 so every device sees the same target.
// period is "default" (applies to every month) or a specific "YYYY-MM".
async function handleGoals(request, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker (binding DB).' }, 503);
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS sales_goals (period TEXT PRIMARY KEY, amount REAL NOT NULL CHECK (amount > 0), ' +
      'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
  ).run();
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
  if (origin && origin !== ALLOWED_ORIGIN) return json({ error: 'Origin nepermis.' }, 403, ALLOWED_ORIGIN);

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
  if (url.searchParams.get('action') === 'z-admin') return handleZAdmin(request, url, env);
  if (url.searchParams.get('action') === 'taxes') return handleTaxes(request, url, env);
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
  if (env.DB) {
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
    return handle(request, env);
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
    if (event.cron === '* * * * *' && env.DB)
      ctx.waitUntil(
        getSetting(env.DB, 'z_telegram_now', false)
          .then(async (now) => {
            if (now !== true) return;
            await setSetting(env.DB, 'z_telegram_now', false);
            await sendZSummary(env);
          })
          .catch(() => {})
      );
    const mode = event.cron === '0 1 * * *' ? 'month' : event.cron === '* * * * *' ? 'live' : 'hourly';
    ctx.waitUntil(syncRecent(env, mode));
  },
};
