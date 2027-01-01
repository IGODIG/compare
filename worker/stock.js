// Stocuri & Aprovizionare: what to buy, how much, and how it is split between MAGNET 1 and MAGNET 2.
// CloudShop is only read (GET). The module keeps its own stock_* tables and never changes the sales tables.
//   ?action=stock                GET  → recommendations
//   ?action=stock&do=product&id= GET  → latest sale days and open orders of one product
//   ?action=stock&do=sync        POST → refresh stock and sales from CloudShop (one step; repeat while !complete)
//   ?action=stock&do=rule        POST → { product_id, min: [m1, m2] } manual minimum
//   ?action=stock&do=order       POST → { request_id, lines: [{ product_id, qty: [m1, m2] }], accept_warnings }
//   ?action=stock&do=orders      GET  → generated orders; &id= one order with its lines
//   ?action=stock&do=close       POST → { id } marks an order as received
import { addDays, dateInZone, ensureStructure, getSetting, json, number, setSetting } from './core.js';
import { Z_STORES, zStoreIds } from './z.js';

// Thresholds and coverage days. Saved overrides: app_settings "stock_config".
export const STOCK_CONFIG = {
  weights: { d30: 0.5, d90: 0.3, d180: 0.2 },
  classA: 20,
  classB: 8,
  coverage: { A: 10, B: 10, C: 10 },
  one: 1, // sold once in 30 days
  few: 2, // sold 2–3 times in 30 days, and the least for 4–7
  staleHours: 24,
  orderDays: 14, // an open order stops counting as "on the way" after this many days
  newDays: 30,
};

const HISTORY_DAYS = 180;
const CHUNK_DAYS = 30;
const PRODUCT_PAGE = 500;
const MAX_QTY = 999;
const DAY = 86400000;

// Lines that are not physical goods. Anchored at the start: "ORANGE" is also the colour of a case.
const NOT_GOODS =
  /^\s*(avans|servicii|card de reducere|nr\.?\s+(orange|moldcell|unite)|(re)?[iî]nc[aă]rcare (orange|moldcell|unite|telefon)|aplicare\s)/i;
export const isGoods = (name) => Boolean(String(name || '').trim()) && !NOT_GOODS.test(name);

export const ensureStockTables = (db) =>
  ensureStructure(
    db,
    ['stock_products.price', 'stock_sales_daily', 'stock_rules', 'stock_orders', 'stock_order_lines'],
    () => createStockTables(db)
  );
async function createStockTables(db) {
  await db.batch(
    [
      // Current CloudShop product list with the stock of each store (NULL = never stocked there).
      "CREATE TABLE IF NOT EXISTS stock_products (product_id TEXT PRIMARY KEY, name TEXT NOT NULL, img TEXT NOT NULL DEFAULT '', m1 REAL, m2 REAL, gone INTEGER NOT NULL DEFAULT 0)",
      // Net pieces sold per day, store and CloudShop product ID (sales_lines only has the product name).
      'CREATE TABLE IF NOT EXISTS stock_sales_daily (date TEXT NOT NULL, store TEXT NOT NULL, product_id TEXT NOT NULL, qty REAL NOT NULL, PRIMARY KEY (date, store, product_id)) WITHOUT ROWID',
      // Manual minimum per product and store.
      'CREATE TABLE IF NOT EXISTS stock_rules (product_id TEXT PRIMARY KEY, min1 INTEGER NOT NULL DEFAULT 0, min2 INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)',
      // Generated orders; each line also keeps the analysis it was based on.
      "CREATE TABLE IF NOT EXISTS stock_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, order_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','received')), received_at TEXT, total1 INTEGER NOT NULL, total2 INTEGER NOT NULL, stock_at TEXT, warnings TEXT NOT NULL DEFAULT '')",
      'CREATE TABLE IF NOT EXISTS stock_order_lines (order_id INTEGER NOT NULL, product_id TEXT NOT NULL, name TEXT NOT NULL, qty1 INTEGER NOT NULL, qty2 INTEGER NOT NULL, rec1 INTEGER NOT NULL, rec2 INTEGER NOT NULL, need1 INTEGER NOT NULL, need2 INTEGER NOT NULL, stock1 REAL, stock2 REAL, sold1 REAL NOT NULL DEFAULT 0, sold2 REAL NOT NULL DEFAULT 0, PRIMARY KEY (order_id, product_id)) WITHOUT ROWID',
    ].map((sql) => db.prepare(sql))
  );
  // Added after the first release: the selling price.
  const columns = await db.prepare("SELECT name FROM pragma_table_info('stock_products')").all();
  if (!(columns.results || []).some((c) => c.name === 'price'))
    await db.prepare('ALTER TABLE stock_products ADD COLUMN price REAL NOT NULL DEFAULT 0').run();
}

// ---------- calculation (pure) ----------

// Pieces a store should have. sold = net pieces in the last 30 / 90 / 180 full days,
// activeDays = how long the store has been selling (MAGNET 2 is newer than 90 days).
export function needFor({ sold, activeDays, min = 0, config = STOCK_CONFIG }) {
  const [q30, q90, q180] = sold;
  const per = (q, days) => q / Math.max(1, Math.min(days, activeDays || days));
  const w = config.weights;
  const daily = Math.max(0, per(q30, 30) * w.d30 + per(q90, 90) * w.d90 + per(q180, 180) * w.d180);
  const cover = (days) => Math.ceil(daily * days - 1e-9);
  let cls, need;
  if (q30 >= config.classA) [cls, need] = ['A', cover(config.coverage.A)];
  else if (q30 >= config.classB) [cls, need] = ['B', cover(config.coverage.B)];
  else if (q30 >= 4) [cls, need] = ['C', Math.max(config.few, cover(config.coverage.C))];
  else if (q30 >= 2) [cls, need] = ['C', config.few];
  else if (q30 >= 1) [cls, need] = ['C', config.one];
  else if (q180 > 0)
    [cls, need] = ['R', 0]; // sold rarely: only on request
  else [cls, need] = ['D', 0];
  return { cls, daily, need: Math.max(need, min) };
}

// One product: needs, the transfer that comes first, then what is left to buy.
export function recommend({ stock, sold, activeDays, min = [0, 0], onOrder = [0, 0], config = STOCK_CONFIG }) {
  const have = stock.map((s) => Math.max(0, Math.floor(number(s)))); // negative stock counts as an empty shelf
  const parts = [0, 1].map((k) => needFor({ sold: sold[k], activeDays: activeDays[k], min: min[k], config }));
  const need = parts.map((p) => p.need);
  const lack = [0, 1].map((k) => Math.max(0, need[k] - have[k] - onOrder[k]));
  const extra = [0, 1].map((k) => Math.max(0, have[k] - need[k]));
  let move = null;
  for (const to of [0, 1]) {
    const qty = Math.min(lack[to], extra[1 - to]);
    if (qty > 0) move = { from: 1 - to, to, qty };
  }
  const order = lack.map((v, k) => v - (move?.to === k ? move.qty : 0));
  const urgent = [0, 1].some((k) => have[k] === 0 && order[k] > 0 && sold[k][0] >= 4);
  return { cls: parts.map((p) => p.cls), daily: parts.map((p) => p.daily), need, move, order, urgent };
}

// Pieces still on the way. lines: open order lines of one product and store, oldest first:
// { qty, stock, sold } = ordered, stock and pieces sold at that moment. Received goods are seen as
// stock that grew (stock now + sold since − stock then); CloudShop has no purchase documents here.
export function stillOnOrder(lines, stockNow, soldSince) {
  if (!lines.length) return 0;
  const ordered = lines.reduce((t, l) => t + l.qty, 0);
  const received = Math.max(0, number(stockNow) + soldSince - number(lines[0].stock));
  return Math.max(0, ordered - received);
}

// ---------- CloudShop → D1 ----------

const rowsOf = (payload) =>
  Array.isArray(payload) ? payload : Object.values(payload || {}).find((v) => Array.isArray(v)) || null;

async function fetchProducts(api, ids) {
  const out = new Map();
  for (let offset = 0; offset < 10000; offset += PRODUCT_PAGE) {
    const list = rowsOf(await api.get('/product', { limit: PRODUCT_PAGE, offset }));
    if (!list) throw new Error('CloudShop nu a trimis lista de produse.');
    for (const p of list) {
      if (!p?.id) continue;
      const qty = (id) => (p.stock && p.stock[id] !== undefined && p.stock[id] !== null ? number(p.stock[id]) : null);
      const img = (Array.isArray(p.img) ? p.img : [p.img]).find((i) => /^https:\/\//.test(i || '')) || '';
      const name = String(p.options?.name || p.name || p.title || '')
        .replace(/\s+/g, ' ')
        .trim();
      out.set(String(p.id), [
        String(p.id),
        name || 'Produs fără nume',
        img,
        qty(ids.M1),
        qty(ids.M2),
        Math.max(0, number(p.price)),
      ]);
    }
    if (list.length < PRODUCT_PAGE) break;
  }
  // An empty answer or one without any stock must never replace good data with zeros.
  if (!out.size) throw new Error('CloudShop a trimis o listă goală de produse.');
  if (![...out.values()].some((p) => p[3] !== null || p[4] !== null))
    throw new Error('CloudShop nu a trimis stocul produselor.');
  return [...out.values()];
}

async function saveProducts(db, products) {
  const statements = [];
  // Only changed rows are written (D1 counts every written row).
  for (let i = 0; i < products.length; i += 400)
    statements.push(
      db
        .prepare(
          'INSERT INTO stock_products (product_id, name, img, m1, m2, price, gone) ' +
            "SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'), 0 " +
            'FROM json_each(?) WHERE true ON CONFLICT(product_id) DO UPDATE SET name=excluded.name, img=excluded.img, m1=excluded.m1, m2=excluded.m2, price=excluded.price, gone=0 ' +
            'WHERE name <> excluded.name OR img <> excluded.img OR m1 IS NOT excluded.m1 OR m2 IS NOT excluded.m2 OR price <> excluded.price OR gone <> 0'
        )
        .bind(JSON.stringify(products.slice(i, i + 400)))
    );
  statements.push(
    db
      .prepare(
        'UPDATE stock_products SET gone = 1 WHERE gone = 0 AND product_id NOT IN (SELECT value FROM json_each(?))'
      )
      .bind(JSON.stringify(products.map((p) => p[0])))
  );
  await db.batch(statements);
}

// Net pieces per day for [from, to], replacing what was saved for those days.
async function syncSales(db, api, ids, from, to) {
  const range = { time_start: from + ' 00:00:00', time_end: to + ' 23:59:59' };
  const docs = await api.paged('/documents/sales', range);
  const returns = await api.paged('/documents/return', { type: 'sales', ...range });
  const returnIds = new Set(returns.flatMap((d) => [d.id, d.uuid].filter(Boolean).map(String)));
  const all = new Map([...docs, ...returns].map((d) => [String(d.id || d.uuid), d]));
  const sums = new Map();
  for (const doc of all.values()) {
    if (doc.deleted || doc.document_flags?.deleted === true) continue;
    const date = dateInZone(
      doc.processed_at || doc.timeline?.processed_at || doc.created_at || doc.timeline?.created_at
    );
    if (!date || date < from || date > to) continue;
    const storeId = String(doc.location_id || doc.references?.store?.id || doc.references?.store_id || '');
    const store = Object.keys(ids).find((k) => ids[k] === storeId);
    if (!store) continue;
    const sign = returnIds.has(String(doc.id || '')) || returnIds.has(String(doc.uuid || '')) ? -1 : 1;
    for (const line of Array.isArray(doc.line_items) ? doc.line_items : []) {
      if (!line.id) continue;
      const key = JSON.stringify([date, store, String(line.id)]);
      sums.set(key, (sums.get(key) || 0) + sign * Math.abs(number(line.quantity)));
    }
  }
  const rows = [...sums].filter(([, q]) => q !== 0).map(([k, q]) => [...JSON.parse(k), q]);
  const statements = [db.prepare('DELETE FROM stock_sales_daily WHERE date >= ? AND date <= ?').bind(from, to)];
  for (let i = 0; i < rows.length; i += 1000)
    statements.push(
      db
        .prepare(
          "INSERT INTO stock_sales_daily (date, store, product_id, qty) SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]') FROM json_each(?)"
        )
        .bind(JSON.stringify(rows.slice(i, i + 1000)))
    );
  await db.batch(statements);
}

const SYNC_KEY = 'stock_sync';
const isComplete = (s, today) => Boolean(s.sales_from && s.sales_from <= addDays(today, -HISTORY_DAYS));

// One step: current stock, the latest sales days and, until 180 days are covered, one older month.
// On an error the saved data and its timestamps stay as they were; the error is kept for the page.
export async function syncStock(env, api, { recheckDays = 3, now = new Date() } = {}) {
  const db = env.DB;
  await ensureStockTables(db);
  const today = dateInZone(now.toISOString());
  const state = await getSetting(db, SYNC_KEY, {});
  try {
    const ids = await zStoreIds(db);
    if (!ids.M1 || !ids.M2) throw new Error('Magazinele MAGNET 1 și MAGNET 2 nu sunt în baza de date.');
    await saveProducts(db, await fetchProducts(api, ids));
    state.stock_at = now.toISOString();
    // A gap longer than one chunk (sync off for a month) restarts the history.
    if (state.sales_to && state.sales_to < addDays(today, -CHUNK_DAYS)) delete state.sales_from;
    const start = state.sales_from
      ? [state.sales_to, addDays(today, -recheckDays)].sort()[0]
      : addDays(today, -CHUNK_DAYS);
    await syncSales(db, api, ids, start, today);
    if (!state.sales_from) state.sales_from = start;
    state.sales_to = today;
    state.sales_at = now.toISOString();
    if (!isComplete(state, today)) {
      const to = addDays(state.sales_from, -1);
      const from = [addDays(to, -(CHUNK_DAYS - 1)), addDays(today, -HISTORY_DAYS)].sort()[1];
      await syncSales(db, api, ids, from, to);
      state.sales_from = from;
    }
    state.error = '';
    await setSetting(db, SYNC_KEY, state);
    return { ...state, complete: isComplete(state, today) };
  } catch (error) {
    state.error = String(error.message || error).slice(0, 300);
    state.error_at = now.toISOString();
    await setSetting(db, SYNC_KEY, state);
    throw error;
  }
}

// ---------- reading ----------

// First sale of each store and the last sale of every product name. This reads the whole sales history,
// so it is done once a day and kept (D1 has a daily limit of rows read, shared with the sales sync).
async function salesHistory(db, today, all) {
  const saved = await getSetting(db, 'stock_history', null);
  if (saved?.date === today) return saved;
  const first = {};
  for (const [k, name] of Object.entries(Z_STORES)) {
    const row = await all(
      'SELECT MIN(d.document_date) AS first FROM sales_documents d WHERE d.store_id = (SELECT store_id FROM stores WHERE name = ?)',
      name
    );
    first[k] = row[0]?.first || null;
  }
  const names = {};
  for (const r of await all(
    'SELECT l.product_name AS name, MAX(d.document_date) AS last FROM sales_lines l JOIN sales_documents d ON d.document_id = l.document_id WHERE d.is_return = 0 GROUP BY l.product_name'
  )) {
    const name = r.name.replace(/\s+/g, ' ').trim();
    if (!(names[name] > r.last)) names[name] = r.last;
  }
  const history = { date: today, first, names };
  await setSetting(db, 'stock_history', history);
  return history;
}

async function analysis(db, now = new Date()) {
  await ensureStockTables(db);
  const today = dateInZone(now.toISOString());
  const saved = (await getSetting(db, 'stock_config', null)) || {};
  const config = { ...STOCK_CONFIG, ...saved, coverage: { ...STOCK_CONFIG.coverage, ...saved.coverage } };
  const state = await getSetting(db, SYNC_KEY, {});
  const all = (sql, ...args) =>
    db
      .prepare(sql)
      .bind(...args)
      .all()
      .then((r) => r.results || []);
  const since = (n) => addDays(today, -n);
  const products = await all('SELECT product_id, name, img, m1, m2, price FROM stock_products WHERE gone = 0');
  const sales = await all(
    // Full days only: today is still being sold.
    'SELECT product_id, store, SUM(CASE WHEN date >= ? THEN qty ELSE 0 END) AS q30, SUM(CASE WHEN date >= ? THEN qty ELSE 0 END) AS q90, SUM(qty) AS q180 ' +
      'FROM stock_sales_daily WHERE date >= ? AND date < ? GROUP BY product_id, store',
    since(30),
    since(90),
    since(HISTORY_DAYS),
    today
  );
  const { first, names: lastByName } = await salesHistory(db, today, all);
  // Last sale by ID, for the synced days.
  const lastById = new Map(
    (await all('SELECT product_id, MAX(date) AS last FROM stock_sales_daily WHERE qty > 0 GROUP BY product_id')).map(
      (r) => [r.product_id, r.last]
    )
  );
  const rules = new Map((await all('SELECT product_id, min1, min2 FROM stock_rules')).map((r) => [r.product_id, r]));
  const open = await all(
    "SELECT l.product_id, l.qty1, l.qty2, l.stock1, l.stock2, l.sold1, l.sold2, o.order_date FROM stock_order_lines l JOIN stock_orders o ON o.id = l.order_id WHERE o.status = 'open' AND o.order_date >= ? ORDER BY o.id",
    since(config.orderDays)
  );
  const daysByProduct = new Map();
  if (open.length)
    for (const r of await all(
      'SELECT date, store, product_id, qty FROM stock_sales_daily WHERE date >= ? AND product_id IN (SELECT value FROM json_each(?))',
      open.reduce((m, l) => (l.order_date < m ? l.order_date : m), today),
      JSON.stringify([...new Set(open.map((l) => l.product_id))])
    )) {
      if (!daysByProduct.has(r.product_id)) daysByProduct.set(r.product_id, []);
      daysByProduct.get(r.product_id).push(r);
    }
  const activeDays = ['M1', 'M2'].map((k) => {
    const date = first[k];
    return date ? Math.max(1, Math.round((Date.parse(today) - Date.parse(date)) / DAY)) : 1;
  });
  const sold = new Map();
  for (const r of sales) {
    if (!sold.has(r.product_id))
      sold.set(r.product_id, [
        [0, 0, 0],
        [0, 0, 0],
      ]);
    sold.get(r.product_id)[r.store === 'M2' ? 1 : 0] = [r.q30, r.q90, r.q180];
  }
  const items = [];
  for (const p of products) {
    if (!isGoods(p.name)) continue;
    const stock = [p.m1, p.m2];
    const q = sold.get(p.product_id) || [
      [0, 0, 0],
      [0, 0, 0],
    ];
    const rule = rules.get(p.product_id);
    const min = [rule?.min1 || 0, rule?.min2 || 0];
    const lines = open.filter((l) => l.product_id === p.product_id);
    const onOrder = [0, 1].map((k) => {
      const mine = lines
        .filter((l) => l['qty' + (k + 1)] > 0)
        .map((l) => ({
          qty: l['qty' + (k + 1)],
          stock: l['stock' + (k + 1)],
          sold: l['sold' + (k + 1)],
          date: l.order_date,
        }));
      if (!mine.length) return 0;
      const after = (daysByProduct.get(p.product_id) || [])
        .filter((d) => d.store === 'M' + (k + 1) && d.date >= mine[0].date)
        .reduce((t, d) => t + d.qty, 0);
      return stillOnOrder(mine, stock[k], after - mine[0].sold);
    });
    const r = recommend({ stock, sold: q, activeDays, min, onOrder, config });
    // The first 8 characters of a CloudShop ID are its creation time.
    const created = parseInt(p.product_id.slice(0, 8), 16) * 1000;
    const known = /^[0-9a-f]{24}$/i.test(p.product_id);
    const last = [lastById.get(p.product_id), lastByName[p.name]].filter(Boolean).sort().pop() || null;
    // Days on the shelf without a sale; a product never sold counts from the day it was created.
    const from = last ? Date.parse(last) : known ? created : null;
    const pieces = stock.reduce((t, s) => t + Math.max(0, number(s)), 0);
    items.push({
      id: p.product_id,
      name: p.name,
      img: p.img,
      stock,
      sold: q,
      min,
      on_order: onOrder,
      price: p.price,
      last,
      idle: pieces > 0 && from !== null ? Math.max(0, Math.floor((Date.parse(today) - from) / DAY)) : 0,
      fresh: known && now.getTime() - created < config.newDays * DAY,
      ...r,
      daily: r.daily.map((d) => Math.round(d * 1000) / 1000),
    });
  }
  const warnings = [];
  const age = state.stock_at ? now.getTime() - Date.parse(state.stock_at) : Infinity;
  if (!state.stock_at) warnings.push('Stocul nu a fost încă preluat din CloudShop.');
  else if (age > config.staleHours * 3600000)
    warnings.push(`Stocul este mai vechi de ${config.staleHours} de ore. Actualizează-l înainte de comandă.`);
  if (state.error) warnings.push('Ultima actualizare a eșuat: ' + state.error);
  if (!isComplete(state, today)) warnings.push('Istoricul de vânzări pe 180 de zile nu este complet.');
  else if (state.sales_to < addDays(today, -1)) warnings.push('Vânzările nu sunt la zi.');
  return { today, items, config, state, warnings, activeDays, complete: isComplete(state, today) };
}

// For Control: how many important products must be ordered ("Importante" in the page) and how many are urgent.
// The full analysis runs only when the stock, the sales, an order or a manual minimum changed since the last time.
export async function stockTodo(db, now = new Date()) {
  await ensureStockTables(db);
  const state = await getSetting(db, SYNC_KEY, {});
  if (!state.stock_at) return { order: 0, urgent: 0 };
  const v = await db
    .prepare(
      "SELECT (SELECT COUNT(*) || '/' || COALESCE(MAX(id), 0) FROM stock_orders WHERE status = 'open') AS orders, (SELECT COUNT(*) || '/' || COALESCE(MAX(updated_at), '') FROM stock_rules) AS rules"
    )
    .first();
  const key = [dateInZone(now.toISOString()), state.stock_at, v.orders, v.rules].join('|');
  const saved = await getSetting(db, 'stock_todo', null);
  if (saved?.key === key) return saved;
  const { items } = await analysis(db, now);
  const list = items.filter(
    (i) => i.order[0] + i.order[1] > 0 && (i.sold[0][0] + i.sold[1][0] >= 2 || i.min[0] + i.min[1] > 0)
  );
  const result = { key, order: list.length, urgent: list.filter((i) => i.urgent).length };
  await setSetting(db, 'stock_todo', result);
  return result;
}

const bad = (error, status = 400, extra = {}) => json({ error, ...extra }, status);
const wholeQty = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_QTY;
const pair = (v) => Array.isArray(v) && v.length === 2 && v.every(wholeQty);

async function createOrder(db, body, now) {
  const requestId = String(body?.request_id || '');
  if (!/^[\w-]{8,64}$/.test(requestId)) return bad('Cerere invalidă.');
  // A repeated click or a retry returns the same order instead of a second one.
  const existing = await db.prepare('SELECT id FROM stock_orders WHERE request_id = ?').bind(requestId).first();
  if (existing) return json({ order: await readOrder(db, existing.id) });
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length || lines.length > 2000) return bad('Comanda nu are niciun produs.');
  const a = await analysis(db, now);
  const byId = new Map(a.items.map((i) => [i.id, i]));
  const seen = new Set();
  for (const l of lines) {
    if (!byId.has(l?.product_id)) return bad('Un produs din comandă nu mai există în CloudShop. Actualizează lista.');
    if (seen.has(l.product_id)) return bad('Același produs apare de două ori în comandă.');
    if (!pair(l.qty)) return bad(`Cantitate greșită la „${byId.get(l.product_id).name}”.`);
    if (l.qty[0] + l.qty[1] === 0) return bad(`„${byId.get(l.product_id).name}” are cantitatea 0.`);
    seen.add(l.product_id);
  }
  if (!a.state.stock_at) return bad(a.warnings[0], 409, { warnings: a.warnings, blocked: true });
  if (a.warnings.length && body.accept_warnings !== true)
    return bad('Datele nu sunt complete sau la zi.', 409, { warnings: a.warnings });
  const soldToday = await db
    .prepare('SELECT store, product_id, qty FROM stock_sales_daily WHERE date = ?')
    .bind(a.today)
    .all()
    .then((r) => new Map((r.results || []).map((x) => [x.store + x.product_id, x.qty])));
  const rows = lines.map((l) => {
    const i = byId.get(l.product_id);
    return [
      i.id,
      i.name,
      ...l.qty,
      ...i.order,
      ...i.need,
      ...i.stock,
      soldToday.get('M1' + i.id) || 0,
      soldToday.get('M2' + i.id) || 0,
    ];
  });
  const total = [0, 1].map((k) => lines.reduce((t, l) => t + l.qty[k], 0));
  const pick = Array.from({ length: 12 }, (_, n) => `json_extract(value,'$[${n}]')`).join(', ');
  await db.batch([
    db
      .prepare(
        'INSERT INTO stock_orders (request_id, created_at, order_date, total1, total2, stock_at, warnings) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(requestId, now.toISOString(), a.today, total[0], total[1], a.state.stock_at, a.warnings.join(' ')),
    db
      .prepare(
        'INSERT INTO stock_order_lines (order_id, product_id, name, qty1, qty2, rec1, rec2, need1, need2, stock1, stock2, sold1, sold2) ' +
          `SELECT (SELECT id FROM stock_orders WHERE request_id = ?), ${pick} FROM json_each(?)`
      )
      .bind(requestId, JSON.stringify(rows)),
  ]);
  const created = await db.prepare('SELECT id FROM stock_orders WHERE request_id = ?').bind(requestId).first();
  return json({ order: await readOrder(db, created.id) });
}

async function readOrder(db, id) {
  const order = await db
    .prepare(
      'SELECT id, created_at, order_date, status, received_at, total1, total2, stock_at, warnings FROM stock_orders WHERE id = ?'
    )
    .bind(id)
    .first();
  if (!order) return null;
  const lines = await db
    .prepare(
      'SELECT product_id, name, qty1, qty2, rec1, rec2, need1, need2, stock1, stock2 FROM stock_order_lines WHERE order_id = ? ORDER BY name'
    )
    .bind(id)
    .all();
  return { ...order, lines: lines.results || [] };
}

// The dashboard password has already been checked by the router.
export async function handleStock(request, url, env, api, now = new Date()) {
  const db = env.DB;
  if (!db) return bad('Baza D1 nu este conectată la Worker (binding DB).', 503);
  const what = url.searchParams.get('do') || '';
  await ensureStockTables(db);
  if (request.method === 'GET') {
    if (what === 'orders') {
      const id = Number(url.searchParams.get('id'));
      if (id) {
        const order = await readOrder(db, id);
        return order ? json({ order }) : bad('Comanda nu există.', 404);
      }
      const rows = await db
        .prepare(
          'SELECT o.id, o.created_at, o.order_date, o.status, o.received_at, o.total1, o.total2, (SELECT COUNT(*) FROM stock_order_lines l WHERE l.order_id = o.id) AS products FROM stock_orders o ORDER BY o.id DESC LIMIT 200'
        )
        .all();
      return json({ orders: rows.results || [] });
    }
    if (what === 'product') {
      // When it was sold (latest days) and which open orders still contain it.
      const id = url.searchParams.get('id') || '';
      const sales = await db
        .prepare(
          'SELECT date, store, qty FROM stock_sales_daily WHERE product_id = ? ORDER BY date DESC, store LIMIT 8'
        )
        .bind(id)
        .all();
      const orders = await db
        .prepare(
          "SELECT o.id, o.order_date, l.qty1, l.qty2 FROM stock_order_lines l JOIN stock_orders o ON o.id = l.order_id WHERE l.product_id = ? AND o.status = 'open' ORDER BY o.id DESC LIMIT 5"
        )
        .bind(id)
        .all();
      return json({ sales: sales.results || [], orders: orders.results || [] });
    }
    if (what) return bad('Acțiune necunoscută.', 404);
    const a = await analysis(db, now);
    return json({
      items: a.items,
      warnings: a.warnings,
      complete: a.complete,
      stock_at: a.state.stock_at || null,
      sales_at: a.state.sales_at || null,
      active_days: a.activeDays,
      coverage: a.config.coverage,
      today: a.today,
    });
  }
  if (what === 'sync') {
    try {
      const s = await syncStock(env, api, { now });
      return json({ complete: s.complete, sales_from: s.sales_from, stock_at: s.stock_at });
    } catch (error) {
      return bad('Actualizarea din CloudShop a eșuat: ' + String(error.message || error).slice(0, 300), 502);
    }
  }
  const body = await request.json().catch(() => null);
  if (what === 'order') return createOrder(db, body, now);
  if (what === 'rule') {
    if (!pair(body?.min)) return bad('Minimul trebuie să fie un număr întreg între 0 și ' + MAX_QTY + '.');
    const product = await db
      .prepare('SELECT product_id FROM stock_products WHERE product_id = ?')
      .bind(String(body.product_id || ''))
      .first();
    if (!product) return bad('Produsul nu există.', 404);
    await db
      .prepare(
        'INSERT INTO stock_rules (product_id, min1, min2) VALUES (?, ?, ?) ON CONFLICT(product_id) DO UPDATE SET min1=excluded.min1, min2=excluded.min2, updated_at=CURRENT_TIMESTAMP'
      )
      .bind(product.product_id, body.min[0], body.min[1])
      .run();
    return json({ ok: true });
  }
  if (what === 'close') {
    const order = await readOrder(db, Number(body?.id) || 0);
    if (!order) return bad('Comanda nu există.', 404);
    await db
      .prepare("UPDATE stock_orders SET status = 'received', received_at = ? WHERE id = ? AND status = 'open'")
      .bind(now.toISOString(), order.id)
      .run();
    return json({ ok: true });
  }
  return bad('Acțiune necunoscută.', 404);
}
