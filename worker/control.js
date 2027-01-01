// Control: "De făcut azi" for the person who is logged in. Only reads; every item leads to the page where it is done.
//   ?action=control  GET → { role, name, today, todo: [{ id, title, note, bad }], failed: [module names] }
// Administrator: dashboard password, already checked by the router. Consultant: PIN.
import { addDays, checkStaffPin, dateInZone, json, lockedMessage, readSchedule, staffConfig } from './core.js';
import { ensureRepairTables } from './repairs.js';
import { stockTodo } from './stock.js';
import { ensureTaxTables } from './taxes.js';
import { Z_STORES, ensureZTables, zMissingStores } from './z.js';

const Z_DAYS = 7; // how far back a missing Z report is searched
const TAX_DAYS = 7; // a deadline appears this many days before
const QUIET_DAYS = 7; // a phone in repair without any change for this long

// 1 produs / 2 produse / 20 de produse
export const count = (n, one, many) =>
  n === 1 ? '1 ' + one : n + (n % 100 === 0 || n % 100 > 19 ? ' de ' : ' ') + many;
const short = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
const ago = (n) => (n <= 0 ? 'de azi' : n === 1 ? 'de ieri' : 'de ' + count(n, 'zi', 'zile'));
const rows = (db, sql, ...args) =>
  db
    .prepare(sql)
    .bind(...args)
    .all()
    .then((r) => r.results || []);

// Days that had sales but have no Z report. Today is left out: the store is still open.
async function missingZ({ DB: db }, today) {
  await ensureZTables(db);
  const list = await rows(
    db,
    'SELECT DISTINCT s.name AS store, d.document_date AS date FROM sales_documents d JOIN stores s ON s.store_id = d.store_id ' +
      'WHERE d.document_date >= ? AND d.document_date < ? AND s.name IN (?, ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM z_reports z WHERE z.store_id = d.store_id AND z.report_date = d.document_date) ORDER BY s.name, d.document_date',
    addDays(today, -Z_DAYS),
    today,
    Z_STORES.M1,
    Z_STORES.M2
  );
  return Object.values(Z_STORES).flatMap((store) => {
    const dates = list.filter((r) => r.store === store).map((r) => r.date);
    if (!dates.length) return [];
    const when = dates.map((d) => (d === addDays(today, -1) ? 'ieri' : short(d))).join(', ');
    return [{ id: 'z', title: 'Raport Z lipsește', note: store + ' · ' + when, bad: true }];
  });
}

// The consultant who works today enters today's report.
async function todayZ(env, today, code) {
  const mine = (await readSchedule(env, today.slice(0, 7)))
    .filter((s) => s.date === today && s.code === code)
    .map((s) => s.store);
  if (!mine.length) return [];
  return (await zMissingStores(env, today))
    .filter((store) => mine.includes(store))
    .map((store) => ({ id: 'z', title: 'Introdu raportul Z', note: store + ' · azi, la închidere' }));
}

async function taxes(env, today) {
  if (env.TAXES_ENABLED !== 'true') return [];
  await ensureTaxTables(env.DB);
  const list = await rows(
    env.DB,
    "SELECT due_date, submit_due_date AS submit, payment_due_date AS pay, submitted_at, paid_at FROM tax_obligations WHERE status <> 'paid'"
  );
  const last = addDays(today, TAX_DAYS);
  const dates = list
    .map((t) => {
      const open = [t.submit && !t.submitted_at && t.submit, t.pay && !t.paid_at && t.pay].filter(Boolean);
      return t.submit || t.pay ? open.sort()[0] : t.due_date;
    })
    .filter((d) => d && d <= last)
    .sort();
  const late = dates.filter((d) => d < today);
  const soon = dates.slice(late.length);
  const out = [];
  if (soon.length) {
    const left = daysBetween(today, soon[0]);
    const when = left === 0 ? 'termen: azi' : left === 1 ? 'termen: mâine' : `termen: în ${left} zile`;
    out.push({ id: 'tax', title: count(soon.length, 'termen la taxe', 'termene la taxe'), note: when, bad: left <= 1 });
  }
  if (late.length)
    out.push({
      id: 'tax',
      title: count(late.length, 'taxă nebifată', 'taxe nebifate'),
      note: 'termen trecut din ' + short(late[0]),
      bad: true,
    });
  return out;
}

async function stock(env, now) {
  const s = await stockTodo(env.DB, now);
  if (!s.order) return [];
  return [
    {
      id: 'stock',
      title: count(s.order, 'produs de comandat', 'produse de comandat'),
      note: s.urgent ? count(s.urgent, 'urgent', 'urgente') : 'nimic urgent',
      bad: s.urgent > 0,
    },
  ];
}

async function repairs({ DB: db }, now) {
  await ensureRepairTables(db);
  const list = await rows(
    db,
    "SELECT status, updated_at FROM repair_tickets WHERE status NOT IN ('Predat', 'Anulat', 'Arhivat') ORDER BY updated_at"
  );
  const age = (t) => Math.floor((now.getTime() - Date.parse(t.updated_at)) / 86400000);
  const done = list.filter((t) => t.status === 'Gata');
  const quiet = list.filter((t) => t.status !== 'Gata' && age(t) >= QUIET_DAYS);
  const out = [];
  if (done.length)
    out.push({
      id: 'repair',
      title: count(done.length, 'telefon gata', 'telefoane gata'),
      note: 'așteaptă clientul ' + ago(age(done[0])),
    });
  if (quiet.length)
    out.push({
      id: 'repair',
      title: count(quiet.length, 'reparație fără noutăți', 'reparații fără noutăți'),
      note: ago(age(quiet[0])),
    });
  return out;
}

// One module that fails must not hide the others, and must not look like "nothing to do".
async function collect(parts) {
  const todo = [],
    failed = [];
  for (const [name, run] of parts) {
    try {
      todo.push(...(await run()));
    } catch (e) {
      console.error('control', name, e);
      failed.push(name);
    }
  }
  return { todo, failed };
}

export async function handleControl(request, env, { admin = false, now = new Date() } = {}) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  if (request.method !== 'GET') return json({ error: 'Metodă nepermisă.' }, 405);
  const today = dateInZone(now.toISOString());
  if (admin) {
    const r = await collect([
      ['Raport Z', () => missingZ(env, today)],
      ['Taxe', () => taxes(env, today)],
      ['Stocuri', () => stock(env, now)],
      ['Reparații', () => repairs(env, now)],
    ]);
    return json({ role: 'admin', name: 'Administrator', today, ...r });
  }
  const pin = await checkStaffPin(env, request);
  if (pin.locked) return json({ error: lockedMessage(pin.locked) }, 429);
  if (!pin.code) return json({ error: pin.error || 'Introdu PIN-ul.' }, 401);
  const me = (await staffConfig(env)).find((p) => p.code === pin.code);
  const r = await collect([
    ['Raport Z', () => todayZ(env, today, pin.code)],
    ['Reparații', () => repairs(env, now)],
  ]);
  return json({ role: 'consultant', name: me?.name || pin.code, today, ...r });
}
