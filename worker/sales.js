// Sales: import from CloudShop into D1 and the reports of the dashboard (Vânzări, Plan).
import { TIME_ZONE, addDays, json, number, validDate } from './core.js';
import { fetchPaged, fetchStores, normalizeDocument } from './cloudshop.js';
import { notifyNewSales } from './messages.js';

const MAX_RANGE_DAYS = 120;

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

// Totals of a period and of each day in it, the same for live and for saved receipts.
function summarize(documents, from, to) {
  const empty = (date) => ({
    date,
    gross_sales: 0,
    returns: 0,
    net_sales: 0,
    receipts: 0,
    return_count: 0,
    items: 0,
  });
  const byDay = new Map();
  for (let date = from; date <= to; date = addDays(date, 1)) byDay.set(date, empty(date));
  const sum = empty();
  for (const doc of documents)
    for (const t of [sum, byDay.get(doc.date)]) {
      if (doc.isReturn) {
        t.returns += doc.total;
        t.return_count += 1;
      } else {
        t.gross_sales += doc.total;
        t.receipts += 1;
        t.items += doc.items;
      }
      t.net_sales = t.gross_sales - t.returns;
    }
  const { gross_sales, returns, net_sales, receipts, return_count, items } = sum;
  return {
    summary: { gross_sales, returns, net_sales, total_sales: net_sales, receipts, return_count, items },
    days: [...byDay.values()],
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
  const documents = (docs.results || []).map((d) => ({
    date: d.document_date,
    total: number(d.total),
    isReturn: Boolean(d.is_return),
    items: number(d.item_quantity),
  }));
  return {
    ...summarize(documents, from, to),
    transactions,
    meta: { from, to, timezone: TIME_ZONE, source: 'Cloudflare D1' },
  };
}

// Lines that are not goods: discount cards and prepaid SIM numbers.
const NON_PRODUCT_SQL =
  "AND lower(l.product_name) NOT LIKE '%card de reducere%' AND lower(l.product_name) NOT LIKE 'nr orange%' " +
  "AND lower(l.product_name) NOT LIKE 'nr moldcell%' AND lower(l.product_name) NOT LIKE 'nr unite%' ";

// Reads the receipts of a period from CloudShop, saves them in D1 and announces the new ones.
export async function importSales(env, from, to) {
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

  return {
    ...summarize(normalized, from, to),
    transactions,
    meta: { from, to, timezone: TIME_ZONE, source: 'CloudShop', storageError },
  };
}

// The reports of the dashboard: ?from=&to= live from CloudShop, or ?action=database|daily|products|employees from D1.
export async function handleSales(url, env) {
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
    return json(await importSales(env, from, to));
  } catch (error) {
    return json({ error: error.message || 'Eroare la citirea datelor CloudShop.' }, 502);
  }
}
