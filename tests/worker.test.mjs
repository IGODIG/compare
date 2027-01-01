// Worker tests against an in-memory SQLite database that behaves like D1.
// Run: node --test tests/worker.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { readFileSync } from 'node:fs';
import { setSetting } from '../worker/core.js';
const SCHEMA = readFileSync(new URL('../worker/migrations/0001_sales.sql', import.meta.url), 'utf8');

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const wrap = (sql, args = []) => ({
    bind: (...a) => wrap(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      db.prepare(sql).run(...args);
      return { success: true };
    },
    _exec: () => db.prepare(sql).run(...args),
  });
  return {
    raw: db,
    prepare: (sql) => wrap(sql),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        stmts.forEach((s) => s._exec());
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return [];
    },
  };
}

const API = 'https://magnet-sales-api.igdigori.workers.dev/';
async function makeEnv() {
  const env = { DB: fakeD1(), DASHBOARD_ACCESS_KEY: 'parola-test', CLOUDSHOP_API_TOKEN: 'x' };
  await setSetting(env.DB, 'salary_rules', {
    'MAGNET 1': { daily: 100, percent: 3 },
    'MAGNET 2': { daily: 100, percent: 3 },
  });
  // a fresh module per test = a fresh Worker isolate (per-isolate caches start empty)
  const worker = (await import('../worker/worker.js?isolate=' + Math.random())).default;
  // one consultant with PIN 1234
  const staff = [{ code: 'M', name: 'Masha', role: 'junior', stores: ['MAGNET 2'], cloudshop: 'MASHA' }];
  const call = (params, init = {}, ip = '1.1.1.1') =>
    worker.fetch(
      new Request(API + '?' + new URLSearchParams(params), {
        ...init,
        headers: { 'CF-Connecting-IP': ip, Origin: 'https://igodig.github.io', ...(init.headers || {}) },
      }),
      env
    );
  await call(
    { action: 'staff' },
    {
      method: 'POST',
      headers: { 'X-Dashboard-Key': 'parola-test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ staff }),
    }
  );
  const r = await call(
    { action: 'staff-pins' },
    {
      method: 'POST',
      headers: { 'X-Dashboard-Key': 'parola-test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'M', pin: '1234' }),
    }
  );
  assert.equal(r.status, 200, await r.clone().text());
  return { env, call, worker };
}

test('5 wrong PINs lock the IP for an hour; other IPs still work', async () => {
  const { call } = await makeEnv();
  for (let i = 0; i < 4; i++) {
    const r = await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '0000' } });
    assert.equal(r.status, 401);
  }
  const fifth = await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '0000' } });
  assert.equal(fifth.status, 429);
  assert.match((await fifth.json()).error, /60 minute/);
  // even the right PIN is refused while locked
  assert.equal((await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '1234' } })).status, 429);
  // another IP is not affected
  assert.equal((await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '1234' } }, '2.2.2.2')).status, 200);
});

test('salary page shows the lock message after 5 wrong PINs', async () => {
  const { call } = await makeEnv();
  let body;
  for (let i = 0; i < 5; i++)
    body = await (await call({ action: 'salary' }, { headers: { 'X-Staff-Pin': '9999' } })).json();
  assert.equal(body.locked, true);
  assert.match(body.pinError, /Prea multe încercări/);
});

test('salary: last month has total, shifts and best shift, only for her and only after the PIN', async () => {
  const { env, call } = await makeEnv();
  const get = async (pin) => (await call({ action: 'salary' }, { headers: pin ? { 'X-Staff-Pin': pin } : {} })).json();
  assert.equal((await get('1234')).lastMonth, null);
  const first = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Chisinau' }).slice(0, 8) + '01';
  const before = (n) => new Date(Date.parse(first) - n * 864e5).toISOString().slice(0, 10);
  env.DB.raw.exec("INSERT INTO stores (store_id, name) VALUES ('s2','MAGNET 2')");
  const add = env.DB.raw.prepare(
    "INSERT INTO sales_documents (document_id, document_date, document_time, store_id, employee_name, total) VALUES (?,?,'12:00','s2',?,?)"
  );
  add.run('a', before(1), 'MASHA', 1000);
  add.run('b', before(2), 'MASHA', 3000);
  add.run('c', before(3), 'ALTCINEVA', 9000);
  add.run('d', before(40), 'MASHA', 9000);
  const m = (await get('1234')).lastMonth;
  assert.equal(m.month, before(1).slice(0, 7));
  assert.equal(m.shifts, 2);
  assert.equal(m.best.date, before(2));
  assert.ok(m.best.pay > 0 && m.total > m.best.pay && m.total < 2 * m.best.pay);
  assert.ok(!('lastMonth' in (await get())));
});

test('salary before the PIN: opening days only, no names, letters or pay', async () => {
  const { env, call } = await makeEnv();
  const { ensureSchedule } = await import('../worker/staff.js');
  await ensureSchedule(env);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Chisinau' });
  env.DB.raw.exec(
    `INSERT INTO work_schedule (date, store, code) VALUES ('${today}','MAGNET 1','X'),('${today}','MAGNET 2','M')`
  );
  for (const pin of ['', '9999']) {
    const r = await (await call({ action: 'salary' }, { headers: pin ? { 'X-Staff-Pin': pin } : {} })).json();
    assert.equal(r.locked, true);
    assert.deepEqual(
      r.schedule.map((e) => e.code),
      ['X']
    );
    assert.doesNotMatch(JSON.stringify(r), /masha|"M"|percent|levels/i);
  }
  const mine = await (await call({ action: 'salary' }, { headers: { 'X-Staff-Pin': '1234' } })).json();
  assert.equal(mine.schedule.length, 2);
  assert.match(mine.staff.M, /masha/i);
});

test('salary amounts missing from the database: a clear error, never a zero pay', async () => {
  const { env, call } = await makeEnv();
  await setSetting(env.DB, 'salary_rules', null);
  const r = await call({ action: 'salary' }, { headers: { 'X-Staff-Pin': '1234' } });
  assert.ok(r.status >= 500);
  assert.match((await r.json()).error, /lipsesc din baza/);
  // before the PIN the opening hours still work
  assert.equal((await call({ action: 'salary' })).status, 200);
});

test('5 wrong dashboard passwords lock the IP', async () => {
  const { call } = await makeEnv();
  for (let i = 0; i < 4; i++)
    assert.equal((await call({ action: 'goals' }, { headers: { 'X-Dashboard-Key': 'gresit' } })).status, 401);
  assert.equal((await call({ action: 'goals' }, { headers: { 'X-Dashboard-Key': 'gresit' } })).status, 429);
  assert.equal((await call({ action: 'goals' }, { headers: { 'X-Dashboard-Key': 'parola-test' } })).status, 429);
});

test('a correct PIN clears earlier mistakes', async () => {
  const { call } = await makeEnv();
  for (let i = 0; i < 4; i++) await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '0000' } });
  assert.equal((await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '1234' } })).status, 200);
  for (let i = 0; i < 4; i++)
    assert.equal((await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '0000' } })).status, 401);
});

const ticket = {
  clientName: 'Ion',
  clientPhone: '069000000',
  brand: 'Samsung',
  model: 'A54',
  imei: '35000',
  issue: 'Ecran',
  priceEstimate: 100,
  unlockCode: '2580',
};
const post = (call, body) =>
  call(
    { action: 'repairs' },
    {
      method: 'POST',
      headers: { 'X-Staff-Pin': '1234', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );

test('unlock codes are encrypted in D1, readable in the app and erased on hand-over', async () => {
  const { env, call } = await makeEnv();
  const created = (await (await post(call, { action: 'create', ...ticket })).json()).ticket;
  assert.equal(created.unlockCode, '2580');
  const stored = env.DB.raw.prepare('SELECT unlock_code FROM repair_tickets WHERE id = ?').get(created.id).unlock_code;
  assert.match(stored, /^enc:v1:/);
  assert.ok(!stored.includes('2580'));
  // changing it keeps it encrypted and the audit shows dots, not the code
  await post(call, { action: 'update', id: created.id, unlockCode: '1111' });
  const audit = env.DB.raw
    .prepare("SELECT old_value, new_value FROM repair_audit WHERE field_name = 'unlockCode'")
    .all();
  assert.deepEqual(
    audit.map((a) => [a.old_value, a.new_value]),
    [['••••', '••••']]
  );
  // saving the same code again is not a change
  const same = await (await post(call, { action: 'update', id: created.id, unlockCode: '1111' })).json();
  assert.equal(same.changed, 0);
  const done = (await (await post(call, { action: 'status', id: created.id, status: 'Predat' })).json()).ticket;
  assert.equal(done.unlockCode, '');
});

test('old plain-text unlock codes are encrypted on the next request', async () => {
  const { env, call } = await makeEnv();
  const created = (await (await post(call, { action: 'create', ...ticket })).json()).ticket;
  env.DB.raw.prepare("UPDATE repair_tickets SET unlock_code = '7777' WHERE id = ?").run(created.id);
  // a fresh isolate would run the sealing again; simulate it with a new handle on the same database
  const mod = await import('../worker/worker.js?fresh=' + Date.now());
  const r = await mod.default.fetch(
    new Request(API + '?action=repairs', { headers: { 'X-Staff-Pin': '1234', 'CF-Connecting-IP': '3.3.3.3' } }),
    { ...env, DB: { ...env.DB } }
  );
  const list = (await r.json()).tickets;
  assert.equal(list[0].unlockCode, '7777');
  assert.match(env.DB.raw.prepare('SELECT unlock_code FROM repair_tickets').get().unlock_code, /^enc:v1:/);
});

test('ticket numbers are consecutive per year and never repeat', async () => {
  const { call } = await makeEnv();
  const codes = [];
  for (let i = 0; i < 3; i++)
    codes.push((await (await post(call, { action: 'create', ...ticket })).json()).ticket.ticketCode);
  const year = new Date().getFullYear();
  assert.deepEqual(
    codes,
    [1, 2, 3].map((n) => `MAG-${year}-0000${n}`)
  );
});

test('the repairs list says who is logged in', async () => {
  const { call } = await makeEnv();
  const data = await (await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '1234' } })).json();
  assert.equal(data.me.name, 'MASHA');
});

test('internal notes: saved, changed, kept when not sent, and never shown to the client', async () => {
  const { call, env } = await makeEnv();
  // the table as it is on the live site, before notes existed
  env.DB.raw.exec(
    "CREATE TABLE repair_tickets (id TEXT PRIMARY KEY, ticket_code TEXT NOT NULL UNIQUE, client_name TEXT NOT NULL, client_phone TEXT NOT NULL, brand TEXT NOT NULL, model TEXT NOT NULL, imei TEXT NOT NULL, serial TEXT NOT NULL DEFAULT '', unlock_code TEXT NOT NULL DEFAULT '', accessories TEXT NOT NULL DEFAULT '', condition_notes TEXT NOT NULL DEFAULT '', issue TEXT NOT NULL, price_estimate REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Primit', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by TEXT NOT NULL, updated_by TEXT NOT NULL, cancelled_at TEXT, archived_at TEXT); INSERT INTO repair_tickets (id,ticket_code,client_name,client_phone,brand,model,imei,issue,created_by,updated_by) VALUES ('vechi','MAG-2026-00001','Ana','069111111','Apple','X','1','ecran','M','M')"
  );
  const send = async (body) => (await (await post(call, body)).json()).ticket;
  const made = await send({ action: 'create', ...ticket, clientPhone: '069123456', notes: 'Clientul revine luni' });
  assert.equal(made.notes, 'Clientul revine luni');
  assert.equal((await send({ action: 'update', id: made.id, notes: 'Sună după 15' })).notes, 'Sună după 15');
  assert.equal((await send({ action: 'update', id: made.id, model: 'A55' })).notes, 'Sună după 15');
  assert.equal((await send({ action: 'update', id: 'vechi', model: 'XS' })).clientName, 'Ana');
  const open = await call({ action: 'repair-status', ticket: made.ticketCode, phone: '069123456' });
  assert.doesNotMatch(await open.text(), /notes|Sună/);
});

test('repairs are found by client name, brand and ticket; a miss and a wrong PIN give nothing', async () => {
  const { call } = await makeEnv();
  await post(call, { action: 'create', ...ticket, clientName: 'Ion Popescu', brand: 'Samsung' });
  const find = async (q, pin = '1234') => {
    const r = await call({ action: 'repairs', q }, { headers: { 'X-Staff-Pin': pin } });
    return (await r.json()).tickets?.length;
  };
  assert.deepEqual([await find('popescu'), await find('samsung'), await find('MAG-'), await find('zzz')], [1, 1, 1, 0]);
  assert.equal(await find('popescu', '0000'), undefined);
});

test('customers find their repair by ticket and phone in any format', async () => {
  const { call } = await makeEnv();
  const created = (await (await post(call, { action: 'create', ...ticket, clientPhone: '069 123 456' })).json()).ticket;
  for (const phone of ['069123456', '+37369123456', '69-123-456']) {
    const r = await call({ action: 'repair-status', ticket: created.ticketCode.toLowerCase(), phone });
    assert.equal(r.status, 200, phone);
    const body = await r.json();
    assert.equal(body.ticket.status, 'Primit');
    assert.equal(body.ticket.unlockCode, undefined);
    assert.equal(body.ticket.clientPhone, undefined);
  }
  assert.equal((await call({ action: 'repair-status', ticket: created.ticketCode, phone: '079000000' })).status, 404);
});

test('SMS to the client goes through sms.md with the status, once a minute at most', async () => {
  const { env, call } = await makeEnv();
  const created = (await (await post(call, { action: 'create', ...ticket, clientPhone: '069 123 456' })).json()).ticket;
  // not configured yet
  let r = await post(call, { action: 'sms', id: created.id });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).notConfigured, true);
  env.SMS_MD_TOKEN = 'tok';
  env.SMS_MD_SENDER = 'MAGNET';
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.sms.md/')) {
      sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ status: 'success', httpCode: 200, data: { id: 'm1', cost: '0.30' } }), {
        status: 200,
      });
    }
    return realFetch(url, init);
  };
  try {
    const list = await (await call({ action: 'repairs' }, { headers: { 'X-Staff-Pin': '1234' } })).json();
    assert.equal(list.sms, true);
    await post(call, { action: 'status', id: created.id, status: 'Gata' });
    r = await post(call, { action: 'sms', id: created.id });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://api.sms.md/v3/messages');
    assert.equal(sent[0].headers['X-Api-Token'], 'tok');
    assert.deepEqual([sent[0].body.from, sent[0].body.to], ['MAGNET', '+37369123456']);
    assert.equal(
      sent[0].body.text,
      'MAGNET Orhei\nBuna ziua, Ion!\nSamsung A54 e gata, il puteti ridica.\nNr. ticket: ' +
        created.ticketCode +
        '\nVa asteptam la MAGNET.\nTel: 069669900'
    );
    assert.match(sent[0].body.text, /^[\x20-\x7E\n]+$/);
    assert.ok(sent[0].body.text.length <= 160, sent[0].body.text);
    // edited text from the pop-up: Romanian letters become plain Latin, the number stays the client's
    const db = env.DB;
    await db.prepare("DELETE FROM repair_audit WHERE action = 'SMS trimis'").run();
    r = await post(call, {
      action: 'sms',
      id: created.id,
      text: 'Bună ziua! Telefonul e gata, vă așteptăm.',
      to: '+37360000000',
    });
    assert.equal(r.status, 200);
    assert.equal(sent[1].body.text, 'Buna ziua! Telefonul e gata, va asteptam.');
    assert.equal(sent[1].body.to, '+37369123456');
    // a second tap right away is refused, nothing sent
    assert.equal((await post(call, { action: 'sms', id: created.id })).status, 429);
    assert.equal(sent.length, 2);
    const audit = await (
      await call({ action: 'repairs', mode: 'audit', id: created.id }, { headers: { 'X-Staff-Pin': '1234' } })
    ).json();
    assert.ok(audit.audit.some((item) => item.action === 'SMS trimis'));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('service part costs are given only with the dashboard password', async () => {
  const { env, call } = await makeEnv();
  assert.equal((await call({ action: 'service-costs' })).status, 401);
  assert.equal((await call({ action: 'service-costs' }, { headers: { 'X-Dashboard-Key': 'gresit' } })).status, 401);
  const empty = await call({ action: 'service-costs' }, { headers: { 'X-Dashboard-Key': 'parola-test' } });
  assert.deepEqual(await empty.json(), { costs: {} });
  env.DB.raw.exec('INSERT INTO service_costs (id, cost) VALUES (28310, 1889.6), (235, 148.4)');
  const r = await call({ action: 'service-costs' }, { headers: { 'X-Dashboard-Key': 'parola-test' } });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).costs, { 235: 148.4, 28310: 1889.6 });
});

// A receipt today in both stores: they are open, so these tests pass on a day off too.
function openToday(env) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Chisinau' });
  for (const s of ['s1', 's2'])
    env.DB.raw.exec(
      `INSERT INTO sales_documents (document_id, document_date, document_time, store_id, total) VALUES ('open-${s}','${today}','10:00','${s}',10)`
    );
}

test('rapoarte Z: consultant saves today with PIN, sees the month; admin corrects with history', async () => {
  const { env, call } = await makeEnv();
  env.DB.raw.exec("INSERT OR IGNORE INTO stores (store_id, name) VALUES ('s1','MAGNET 1'),('s2','MAGNET 2')");
  openToday(env);
  const pin = { 'X-Staff-Pin': '1234', 'Content-Type': 'application/json' };
  const admin = { 'X-Dashboard-Key': 'parola-test', 'Content-Type': 'application/json' };
  // no PIN: locked
  assert.equal((await call({ action: 'z', store: 'M2' })).status, 401);
  // save
  let r = await call(
    { action: 'z' },
    { method: 'POST', headers: pin, body: JSON.stringify({ store: 'M2', number: 57, amount: '1250,5' }) }
  );
  assert.equal(r.status, 200, await r.clone().text());
  const saved = (await r.json()).report;
  assert.match(saved.consultant_name, /masha/i);
  assert.equal(saved.amount, 1250.5);
  // same Z number again: refused
  r = await call(
    { action: 'z' },
    { method: 'POST', headers: pin, body: JSON.stringify({ store: 'M2', number: 57, amount: 10 }) }
  );
  assert.equal(r.status, 409);
  // bad input
  r = await call(
    { action: 'z' },
    { method: 'POST', headers: pin, body: JSON.stringify({ store: 'M2', number: 'x', amount: 10 }) }
  );
  assert.equal(r.status, 400);
  // the month of the chosen store
  const list = await (await call({ action: 'z', store: 'M2' }, { headers: pin })).json();
  assert.equal(list.reports.length, 1);
  assert.match(list.me.name, /masha/i);
  assert.equal((await (await call({ action: 'z', store: 'M1' }, { headers: pin })).json()).reports.length, 0);
  // admin needs the dashboard password
  assert.equal((await call({ action: 'z-admin' }, { headers: pin })).status, 401);
  const all = await (await call({ action: 'z-admin' }, { headers: admin })).json();
  assert.equal(all.reports.length, 1);
  r = await call(
    { action: 'z-admin' },
    {
      method: 'POST',
      headers: admin,
      body: JSON.stringify({
        report_id: saved.report_id,
        report_date: saved.report_date,
        report_number: 57,
        amount: 1300,
        consultant_name: 'Masha',
        role: 'CONSULTANT',
        verification_status: 'verified',
        note: 'corectat după bon',
      }),
    }
  );
  assert.equal(r.status, 200, await r.clone().text());
  const h = await (await call({ action: 'z-admin', history: saved.report_id }, { headers: admin })).json();
  assert.equal(h.history.length, 2);
  assert.match(h.history[0].old_json, /1250\.5/);
  assert.match(h.history[0].new_json, /1300/);
});

test('rapoarte Z: each person only for her stores; other stores are neither shown nor saved', async () => {
  const { env, call } = await makeEnv();
  env.DB.raw.exec("INSERT INTO stores (store_id, name) VALUES ('s1','MAGNET 1'),('s2','MAGNET 2')");
  openToday(env);
  const admin = (action, body) =>
    call({ action }, { method: 'POST', headers: { 'X-Dashboard-Key': 'parola-test' }, body: JSON.stringify(body) });
  const staff = (stores) => admin('staff', { staff: [{ code: 'M', name: 'MASHA', stores }] });
  const pin = { 'X-Staff-Pin': '1234' };
  const see = async (store) => (await call({ action: 'z', store }, { headers: pin })).json();
  const save = async (store, number) =>
    (await call({ action: 'z' }, { method: 'POST', headers: pin, body: JSON.stringify({ store, number, amount: 10 }) }))
      .status;
  // nothing chosen: both stores
  assert.deepEqual(Object.keys((await see('M1')).stores), ['M1', 'M2']);
  assert.equal(await save('M1', 1), 200);
  // only MAGNET 2
  await staff(['M2', 'altul']);
  const r = await see('M1');
  assert.deepEqual([r.store, Object.keys(r.stores), r.reports], ['M2', ['M2'], []]);
  assert.doesNotMatch(JSON.stringify(r), /MAGNET 1/);
  assert.equal(await save('M1', 2), 403);
  assert.equal(await save('M2', 2), 200);
  // a page that does not know the field keeps the choice; an empty choice means both again
  await staff(undefined);
  assert.equal(await save('M1', 3), 403);
  await staff([]);
  assert.equal(await save('M1', 3), 200);
});

test('closed stores: no Z reminder and no Z report, unless something was sold', async () => {
  const { env, call } = await makeEnv();
  env.DB.raw.exec("INSERT INTO stores (store_id, name) VALUES ('s1','MAGNET 1'),('s2','MAGNET 2')");
  const { ensureSchedule } = await import('../worker/staff.js');
  const { zMissingStores } = await import('../worker/z.js');
  await ensureSchedule(env);
  // 1 and 7 January are free every year, without any schedule
  assert.deepEqual(await zMissingStores(env, '2028-01-01'), []);
  assert.deepEqual(await zMissingStores(env, '2028-01-07'), []);
  assert.deepEqual(await zMissingStores(env, '2028-01-08'), ['MAGNET 1', 'MAGNET 2']);
  // closed in the schedule: only that store is left out
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Chisinau' });
  env.DB.raw.exec(
    `INSERT INTO work_schedule (date, store, code) VALUES ('2028-03-10','MAGNET 2','X'),('${today}','MAGNET 2','X')`
  );
  assert.deepEqual(await zMissingStores(env, '2028-03-10'), ['MAGNET 1']);
  const headers = { 'X-Staff-Pin': '1234' };
  const save = () =>
    call({ action: 'z' }, { method: 'POST', headers, body: JSON.stringify({ store: 'M2', number: 5, amount: 0 }) });
  assert.equal((await (await call({ action: 'z', store: 'M2' }, { headers })).json()).closed, true);
  const refused = await save();
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /închis azi/);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM z_reports').get().n, 0);
  // it was open after all: a receipt exists
  env.DB.raw.exec(
    `INSERT INTO sales_documents (document_id, document_date, document_time, store_id, total) VALUES ('d','${today}','12:00','s2',10)`
  );
  assert.equal((await save()).status, 200);
});

test('Z milestones: 1.000.000 lei, then every 50.000 lei', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../worker/z.js', import.meta.url), 'utf8');
  const code = src
    .slice(src.indexOf('export const Z_FIRST_MILESTONE'), src.indexOf('export async function checkZMilestone'))
    .replace(/export /g, '');
  const m = new Function(code + 'return zMilestone;')();
  assert.equal(m(841536), 0);
  assert.equal(m(1000000), 1000000);
  assert.equal(m(1049999), 1000000);
  assert.equal(m(1050000), 1050000);
  assert.equal(m(1234567), 1200000);
});

test('21:00 reminder: names only the stores without a Z report today, once a day', async () => {
  const { env } = await makeEnv();
  env.TELEGRAM_BOT_TOKEN = 't';
  env.DB.raw.exec("INSERT OR IGNORE INTO stores (store_id, name) VALUES ('s1','MAGNET 1'),('s2','MAGNET 2')");
  const z = await import('../worker/z.js');
  const core = await import('../worker/core.js');
  await core.setSetting(env.DB, 'telegram_chats', [{ id: 1 }, { id: 2 }]);
  await z.ensureZTables(env.DB);
  env.DB.raw.exec(
    "INSERT INTO z_reports (report_id, store_id, report_number, report_date, amount, source_file) VALUES ('z1','s1',1,'2026-12-17',100,'test')"
  );
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response('{"ok":true,"result":{}}');
  };
  try {
    const r = await z.sendZReminder(env, '2026-12-17');
    assert.deepEqual(r.missing, ['MAGNET 2']);
    assert.equal(sent.length, 2);
    assert.match(sent[0].text, /17\.12/);
    assert.doesNotMatch(sent[0].text, /MAGNET 1/);
    assert.equal((await z.sendZReminder(env, '2026-12-17')).already, true);
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
