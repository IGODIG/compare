// Control: what each role sees under "De făcut azi", and who gets in.
// Run: node --test tests/control.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../worker/worker.js';
import { count, handleControl } from '../worker/control.js';
import { ensureSchedule } from '../worker/staff.js';
import { pinHash } from '../worker/auth.js';
import { setSetting } from '../worker/core.js';
import { ensureRepairTables } from '../worker/repairs.js';
import { ensureStockTables } from '../worker/stock.js';
import { ensureTaxTables } from '../worker/taxes.js';
import { ensureZTables } from '../worker/z.js';

const SCHEMA = readFileSync(new URL('../worker/migrations/0001_sales.sql', import.meta.url), 'utf8');
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const wrap = (sql, args = []) => ({
    bind: (...a) => wrap(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ success: Boolean(db.prepare(sql).run(...args)) }),
    _exec: () => db.prepare(sql).run(...args),
  });
  return { raw: db, prepare: (sql) => wrap(sql), batch: async (list) => list.map((s) => s._exec()) };
}
const NOW = new Date('2027-01-06T10:00:00Z');
const TODAY = '2027-01-06';

async function setup() {
  const DB = fakeD1();
  const env = { DB, DASHBOARD_ACCESS_KEY: 'parola-test', CLOUDSHOP_API_TOKEN: 'x', TAXES_ENABLED: 'true' };
  DB.raw.exec("INSERT INTO stores (store_id, name) VALUES ('s1','MAGNET 1'),('s2','MAGNET 2')");
  await setSetting(DB, 'staff', [
    { code: 'D', name: 'DUMITRITA', role: 'consultant' },
    { code: 'M', name: 'MASHA', role: 'consultant' },
    { code: 'A', name: 'ALINA', role: 'admin' },
  ]);
  await setSetting(DB, 'staff_pins', { M: await pinHash(env, 'M', '1234'), A: await pinHash(env, 'A', '5555') });
  for (const f of [ensureZTables, ensureTaxTables, ensureRepairTables, ensureStockTables]) await f(DB);
  await ensureSchedule(env);
  const day = (date, m1, m2) =>
    DB.raw.exec(
      `INSERT INTO work_schedule (date, store, code) VALUES ('${date}','MAGNET 1','${m1}'),('${date}','MAGNET 2','${m2}')`
    );
  let n = 0;
  const sale = (date, store) =>
    DB.raw.exec(
      `INSERT INTO sales_documents (document_id, document_date, document_time, store_id, total) VALUES ('d${++n}','${date}','12:00','${store}',10)`
    );
  const z = (date, store) =>
    DB.raw.exec(
      `INSERT INTO z_reports (report_id, store_id, report_number, report_date, amount, source_file) VALUES ('z${++n}','${store}',${n},'${date}',10,'x')`
    );
  const ticket = (status, updated) =>
    DB.raw.exec(
      `INSERT INTO repair_tickets (id, ticket_code, client_name, client_phone, brand, model, imei, issue, price_estimate, status, created_at, updated_at, created_by, updated_by) VALUES ('t${++n}','MAG-${n}','Ion Secret','069111222','Apple','X','1','ecran',1,'${status}','${updated}','${updated}','M','M')`
    );
  const tax = (submit, pay, extra = '') =>
    DB.raw.exec(
      `INSERT INTO tax_obligations (id, title, category, due_date, submit_due_date, payment_due_date, status, submitted_at, paid_at) VALUES ('x${++n}','TVA','F','${pay || submit}','${submit}','${pay}',${extra || "'todo',NULL,NULL"})`
    );
  return { env, DB, day, sale, z, ticket, tax };
}
const ask = async (env, { pin, admin } = {}) => {
  const r = await handleControl(
    new Request('https://x/?action=control', { headers: pin ? { 'X-Staff-Pin': pin } : {} }),
    env,
    { admin, now: NOW }
  );
  return { status: r.status, ...(await r.json()) };
};
const lines = (r) => r.todo.map((t) => `${t.title} | ${t.note}`);

test('nothing to do: an empty list for the administrator, no failed module', async () => {
  const { env } = await setup();
  const r = await ask(env, { admin: true });
  assert.deepEqual([r.role, r.todo, r.failed], ['admin', [], []]);
});

test('a day with sales and no Z report is missing; today, closed days and entered reports are not', async () => {
  const { env, sale, z } = await setup();
  sale('2027-01-05', 's2');
  sale('2027-01-05', 's2');
  sale('2027-01-04', 's2');
  sale('2027-01-04', 's1');
  z('2027-01-04', 's1');
  sale(TODAY, 's1');
  sale('2026-12-20', 's1');
  assert.deepEqual(lines(await ask(env, { admin: true })), ['Raport Z lipsește | MAGNET 2 · 04.01, ieri']);
});

test('taxes: soon and overdue are separate; submitted or paid parts no longer count', async () => {
  const { env, tax } = await setup();
  tax('2027-01-09', '2027-01-09');
  tax('2027-01-25', '2027-01-25');
  tax('2026-02-25', '2026-02-25');
  tax('2026-03-25', '2027-02-25', "'submitted','2026-03-20',NULL");
  tax('2026-04-25', '2026-04-25', "'paid','2026-04-20','2026-04-20'");
  assert.deepEqual(lines(await ask(env, { admin: true })), [
    '1 termen la taxe | termen: în 3 zile',
    '1 taxă nebifată | termen trecut din 25.02',
  ]);
  env.TAXES_ENABLED = 'false';
  assert.deepEqual((await ask(env, { admin: true })).todo, []);
});

test('stock: important products only, recalculated after an order, never a wrong zero from an old answer', async () => {
  const { env, DB } = await setup();
  const add = DB.raw.prepare('INSERT INTO stock_products (product_id, name, m1, m2) VALUES (?,?,0,0)');
  const sold = DB.raw.prepare("INSERT INTO stock_sales_daily VALUES ('2027-01-03','M1',?,?)");
  for (const [id, qty] of [
    ['p1', 6],
    ['p2', 2],
    ['p3', 1],
  ]) {
    add.run(id, 'Husa ' + id);
    sold.run(id, qty);
  }
  await setSetting(DB, 'stock_sync', { stock_at: '2027-01-06T09:00:00Z' });
  const first = (await ask(env, { admin: true })).todo;
  assert.deepEqual(
    first.map((t) => [t.title, t.note]),
    [['2 produse de comandat', '1 urgent']]
  );
  DB.raw.exec("INSERT INTO stock_rules (product_id, min1, updated_at) VALUES ('p3', 3, '2027-01-06 09:30:00')");
  assert.equal((await ask(env, { admin: true })).todo[0].title, '3 produse de comandat');
});

test('a consultant sees her own store, repairs without client data, and nothing about money or stock', async () => {
  const { env, day, tax, sale, ticket } = await setup();
  day(TODAY, 'D', 'M');
  tax('2027-01-06', '2027-01-06');
  sale('2027-01-05', 's1');
  ticket('Gata', '2027-01-03T09:00:00Z');
  ticket('Primit', '2026-12-20T09:00:00Z');
  ticket('Primit', '2027-01-05T09:00:00Z');
  ticket('Predat', '2026-12-01T09:00:00Z');
  const r = await ask(env, { pin: '1234' });
  assert.equal(r.role, 'consultant');
  assert.deepEqual(lines(r), [
    'Introdu raportul Z | MAGNET 2 · azi, la închidere',
    '1 telefon gata | așteaptă clientul de 3 zile',
    '1 reparație fără noutăți | de 17 zile',
  ]);
  assert.doesNotMatch(JSON.stringify(r), /Secret|069111222|taxe|comandat/);
});

test('today’s Z is asked only from the person on shift and only until it is entered', async () => {
  const { env, day, z } = await setup();
  day(TODAY, 'D', 'X');
  assert.deepEqual((await ask(env, { pin: '1234' })).todo, []);
  env.DB.raw.exec(`UPDATE work_schedule SET code = 'M' WHERE store = 'MAGNET 1'`);
  assert.equal((await ask(env, { pin: '1234' })).todo.length, 1);
  z(TODAY, 's1');
  assert.deepEqual((await ask(env, { pin: '1234' })).todo, []);
});

test('a module that fails is named, the others still answer', async () => {
  const { env, DB, ticket } = await setup();
  ticket('Gata', '2027-01-06T09:00:00Z');
  DB.raw.exec('DROP TABLE tax_obligations');
  const r = await ask(env, { admin: true });
  assert.deepEqual(r.failed, ['Taxe']);
  assert.equal(r.todo.length, 1);
});

test('access: no PIN, wrong PIN, an administrator PIN or a wrong password do not get in', async () => {
  const { env } = await setup();
  const call = async (headers, method = 'GET') =>
    (await worker.fetch(new Request('https://w.dev/?action=control', { method, headers }), env)).status;
  assert.equal(await call({}), 401);
  assert.equal(await call({ 'X-Staff-Pin': '9999' }), 401);
  assert.equal(await call({ 'X-Staff-Pin': '5555' }), 401);
  assert.equal(await call({ 'X-Dashboard-Key': 'gresit' }), 401);
  assert.equal(await call({ 'X-Dashboard-Key': 'gresit', 'X-Staff-Pin': '1234' }), 401);
  assert.equal(await call({ 'X-Dashboard-Key': 'parola-test' }, 'POST'), 405);
  const ok = await worker.fetch(
    new Request('https://w.dev/?action=control', { headers: { 'X-Staff-Pin': '1234', 'X-Extra': 'admin' } }),
    env
  );
  assert.equal((await ok.json()).role, 'consultant');
});

test('administrator cards: sales of today and of the month with returns, goal, yesterday’s Z', async () => {
  const { env, DB, sale, z } = await setup();
  sale(TODAY, 's1');
  sale(TODAY, 's1');
  sale('2027-01-05', 's1');
  sale('2027-01-05', 's2');
  sale('2026-12-31', 's1');
  DB.raw.exec(
    `INSERT INTO sales_documents (document_id, document_date, document_time, store_id, total, is_return) VALUES ('ret','${TODAY}','13:00','s1',4,1)`
  );
  z('2027-01-05', 's1');
  let r = await ask(env, { admin: true });
  assert.deepEqual(r.sales, {
    stores: [
      { store: 'MAGNET 1', net: 16, receipts: 2 },
      { store: 'MAGNET 2', net: 0, receipts: 0 },
    ],
    month: 36,
    goal: 0,
  });
  assert.deepEqual(r.zYesterday, { total: 2, missing: ['MAGNET 2'] });
  DB.raw.exec(
    "CREATE TABLE sales_goals (period TEXT PRIMARY KEY, amount REAL); INSERT INTO sales_goals VALUES ('default@MAGNET 1',100),('2027-01@MAGNET 1',90),('default@MAGNET 2',50),('2026-12@MAGNET 2',70)"
  );
  r = await ask(env, { admin: true });
  assert.equal(r.sales.goal, 140);
});

test('consultant cards: her next shifts over the month end, tips, and no sales figures', async () => {
  const { env, day, sale } = await setup();
  day('2027-01-05', 'M', 'D');
  day(TODAY, 'D', 'M');
  day('2027-01-31', 'M', 'D');
  day('2027-02-01', 'D', 'M');
  sale(TODAY, 's2');
  const r = await ask(env, { pin: '1234' });
  assert.deepEqual(r.shifts, [
    { date: TODAY, store: 'MAGNET 2' },
    { date: '2027-01-31', store: 'MAGNET 1' },
    { date: '2027-02-01', store: 'MAGNET 2' },
  ]);
  assert.ok(r.tips.length <= 3 && r.tips.every((t) => Object.keys(t).join() === 'titlu,sfat'));
  assert.ok(!('sales' in r) && !('zYesterday' in r));
});

test('speed: the database structure is checked with one question per start, and tables are not created again', async () => {
  const { env, day } = await setup();
  day(TODAY, 'D', 'M');
  const counted = () => {
    const sql = [];
    const DB = { prepare: (q) => (sql.push(q), env.DB.prepare(q)), batch: (l) => (sql.push('batch'), env.DB.batch(l)) };
    return { sql, env: { ...env, DB } };
  };
  for (const who of [{ admin: true }, { pin: '1234' }]) {
    await ask(env, who);
    const c = counted(); // a new object = a new Worker start
    const r = await ask(c.env, who);
    assert.deepEqual(r.failed, []);
    assert.equal(c.sql.filter((q) => /sqlite_master/.test(q)).length, 1);
    assert.deepEqual(
      c.sql.filter((q) => /^\s*(CREATE|ALTER)/.test(q) || q === 'batch'),
      []
    );
  }
});

test('an older database gets the missing column, once, without losing data', async () => {
  const DB = fakeD1();
  DB.raw.exec(
    "CREATE TABLE repair_tickets (id TEXT PRIMARY KEY, ticket_code TEXT, client_phone TEXT, imei TEXT, condition_notes TEXT); INSERT INTO repair_tickets (id, ticket_code) VALUES ('1', 'MAG-1')"
  );
  await Promise.all([ensureRepairTables(DB), ensureRepairTables(DB)]);
  const row = DB.raw.prepare('SELECT ticket_code, notes FROM repair_tickets').get();
  assert.deepEqual([row.ticket_code, row.notes], ['MAG-1', '']);
});

test('a structure check that fails is tried again at the next request', async () => {
  const DB = fakeD1();
  let broken = true;
  const flaky = {
    ...DB,
    prepare: (q) => {
      if (broken && /sqlite_master/.test(q)) return { all: async () => Promise.reject(new Error('D1 oprit')) };
      return DB.prepare(q);
    },
  };
  await assert.rejects(ensureRepairTables(flaky), /D1 oprit/);
  broken = false;
  await ensureRepairTables(flaky);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) n FROM repair_tickets').get().n, 0);
});

test('Romanian numbers', () => {
  assert.deepEqual(
    [1, 2, 19, 20, 101, 120].map((n) => count(n, 'zi', 'zile')),
    ['1 zi', '2 zile', '19 zile', '20 de zile', '101 zile', '120 de zile']
  );
});
