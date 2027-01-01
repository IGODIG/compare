// Sfaturi: rules, no figures for the team, access, and the checks on AI wording.
// Run: node --test tests/tips.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { TIPS, handleTipsAdmin, storeFacts, wordingProblem } from '../worker/tips.js';
import { ensureStockTables } from '../worker/stock.js';
import { setSetting } from '../worker/core.js';
import { pinHash } from '../worker/auth.js';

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
const NOW = new Date('2027-01-01T10:00:00Z'); // a Friday
const TODAY = '2027-01-01';
const day = (n) => new Date(NOW.getTime() - n * 864e5).toISOString().slice(0, 10);

function setup() {
  const DB = fakeD1();
  DB.raw.exec("INSERT INTO stores (store_id, name) VALUES ('s1','MAGNET 1'),('s2','MAGNET 2')");
  let n = 0;
  const doc = DB.raw.prepare(
    'INSERT INTO sales_documents (document_id, document_date, document_time, store_id, total) VALUES (?,?,?,?,?)'
  );
  const line = DB.raw.prepare(
    'INSERT INTO sales_lines (document_id, line_no, product_name, quantity, line_total) VALUES (?,?,?,1,150)'
  );
  const sell = (date, names, time = '12:10', store = 's1') => {
    const id = 'd' + ++n;
    doc.run(id, date, time, store, 777);
    names.forEach((name, k) => line.run(id, k, name));
  };
  return { env: { DB, DASHBOARD_ACCESS_KEY: 'parola-test', CLOUDSHOP_API_TOKEN: 'x' }, sell };
}
const facts = (env, key = 'M1') => storeFacts(env.DB, key, TODAY);
const admin = async (env, params, body) => {
  const url = new URL('https://x/?' + new URLSearchParams(params));
  const r = await handleTipsAdmin(
    new Request(url, body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    url,
    env,
    NOW
  );
  return { status: r.status, ...(await r.json()) };
};

test('too few receipts: no tip at all', async () => {
  const { env, sell } = setup();
  for (let i = 1; i <= 15; i++) sell(day(i), ['Husa iPhone 15']);
  assert.deepEqual(await facts(env), {});
});

test('what sells together: cases without glass, chargers without cable, glass without camera', async () => {
  const { env, sell } = setup();
  for (let i = 1; i <= 25; i++) {
    sell(day(i), ['Husa iPhone 15']);
    sell(day(i), ['Sticla de protectie 4D iPhone 15']);
    sell(day(i), ['INCARCATOR HOCO C94A']);
  }
  const f = await facts(env);
  for (const id of ['husa_sticla', 'un_produs', 'incarcator_cablu', 'sticla_camera']) assert.ok(f[id], id);
  assert.deepEqual(await facts(env, 'M2'), {}); // the other store has its own data
});

test('already offered together (also film counts as protection): those tips do not appear', async () => {
  const { env, sell } = setup();
  for (let i = 1; i <= 25; i++) {
    sell(day(i), [
      'Husa iPhone 15',
      i % 2 ? 'Sticla de protectie 4D iPhone 15' : 'Pelicula bronata (MAT)',
      'Sticla protectie camera Apple',
    ]);
    sell(day(i), ['INCARCATOR HOCO C94A', 'Cablu HOCO X90']);
  }
  const f = await facts(env);
  for (const id of ['husa_sticla', 'un_produs', 'incarcator_cablu', 'sticla_camera'])
    assert.equal(f[id], undefined, id);
});

test('quiet and busy weekdays and hours; on the quiet day itself the tip speaks about today', async () => {
  const build = (quiet) => {
    const s = setup();
    for (let i = 1; i <= 84; i++) {
      const w = new Date(day(i) + 'T12:00:00Z').getUTCDay();
      const count = w === quiet ? 1 : w === 0 ? 6 : 4;
      for (let k = 0; k < count; k++) s.sell(day(i), ['Husa', 'Sticla'], ['11:05', '12:30', '13:40', '17:00'][k % 4]);
    }
    return s.env;
  };
  const f = await facts(build(6));
  assert.deepEqual([f.zi_slaba, f.zi_buna, f.zi_azi], [{ zi: 'Sâmbăta' }, { zi: 'Duminica' }, undefined]);
  assert.deepEqual(f.ora_varf, { de_la: 11, pana_la: 14 });
  const friday = await facts(build(5));
  assert.ok(friday.zi_azi);
  assert.equal(friday.zi_slaba, undefined);
});

test('season needs two full years; one year is not enough', async () => {
  const build = (years) => {
    const s = setup();
    for (const y of years)
      for (let m = 1; m <= 12; m++)
        for (let d = 1; d <= 28; d++)
          for (let k = 0; k < (m === 2 ? 1 : 3); k++)
            s.sell(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, ['Husa', 'Sticla']);
    return s.env;
  };
  assert.deepEqual((await facts(build([2025, 2026]))).luna_linistita, { luna: 'Februarie' });
  assert.equal((await facts(build([2026]))).luna_linistita, undefined);
});

test('products: wanted, standing for long and available in the other store; only with fresh stock', async () => {
  const { env } = setup();
  await ensureStockTables(env.DB);
  const old = (n) => '65a00000' + String(n).padStart(16, '0');
  env.DB.raw
    .exec(`INSERT INTO stock_products (product_id, name, m1, m2) VALUES ('${old(1)}','Cablu cautat',3,0),('${old(2)}','Husa veche',2,0),('${old(3)}','Sticla lipsa',0,4),('${old(4)}','AVANS',5,5);
    INSERT INTO stock_sales_daily (date, store, product_id, qty) VALUES ('${day(3)}','M1','${old(1)}',6),('${day(3)}','M1','${old(3)}',3),('${day(3)}','M1','${old(4)}',9)`);
  assert.equal((await facts(env)).cautat, undefined);
  await setSetting(env.DB, 'stock_sync', { stock_at: NOW.toISOString() });
  const f = await facts(env);
  assert.deepEqual(
    [f.cautat, f.stau_demult, f.celalalt_magazin],
    [{ produs: 'Cablu cautat' }, { produs: 'Husa veche' }, { produs: 'Sticla lipsa', magazin: 'MAGNET 2' }]
  );
});

test('the team gets sentences only: PIN required, no figures, nothing for administrators', async () => {
  const { env, sell } = setup();
  for (let i = 1; i <= 40; i++) for (let k = 0; k < 5; k++) sell(day(i), ['Husa iPhone'], '12:10');
  await setSetting(env.DB, 'staff', [{ code: 'M', name: 'Masha', role: 'consultant' }]);
  await setSetting(env.DB, 'staff_pins', { M: await pinHash(env, 'M', '1234') });
  await setSetting(env.DB, 'tips_message', { text: 'Mesaj', until: '2099-01-01' });
  const worker = (await import('../worker/worker.js?tips')).default;
  const call = (action, headers, init = {}) =>
    worker.fetch(
      new Request('https://w.dev/?action=' + action + '&store=M1', {
        ...init,
        headers: { 'CF-Connecting-IP': '8.8.8.8', ...headers },
      }),
      env
    );
  assert.equal((await call('tips', {})).status, 401);
  assert.equal((await call('tips', { 'X-Staff-Pin': '0000' })).status, 401);
  assert.equal((await call('tips-admin', { 'X-Staff-Pin': '1234' })).status, 401);
  assert.equal((await call('tips', { 'X-Staff-Pin': '1234' }, { method: 'POST' })).status, 405);
  const ok = await call('tips', { 'X-Staff-Pin': '1234' });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.deepEqual(Object.keys(data).sort(), ['message', 'store', 'tips']);
  assert.ok(data.tips.length);
  for (const t of data.tips) {
    assert.deepEqual(Object.keys(t).sort(), ['fraza', 'group', 'icon', 'id', 'sfat', 'titlu']);
    if (t.id !== 'ora_varf') assert.doesNotMatch(t.titlu + t.sfat + t.fraza, /\d|lei|%|\{/);
  }
});

test('own wording: every text of ours passes the same checks', () => {
  for (const [id, t] of Object.entries(TIPS)) assert.equal(wordingProblem(t, t), '', id);
});

test('AI wording that promises, adds numbers or loses data is refused', () => {
  const ok = {
    titlu: 'La husă, arată și sticla',
    sfat: 'Arată-i clientului și o sticlă.',
    fraza: 'Vă adaug o sticlă?',
  };
  const b = TIPS.husa_sticla;
  assert.equal(wordingProblem(b, ok), '');
  for (const fraza of [
    'O montez gratuit.',
    'Fără costuri suplimentare.',
    'Costă doar 150.',
    'Avem reducere.',
    'Cu garanție.',
    'Sigur!',
    '<b>x</b>',
    '',
  ])
    assert.notEqual(wordingProblem(b, { ...ok, fraza }), '', fraza);
  assert.notEqual(wordingProblem(b, { titlu: 'x', sfat: 'y' }), '');
  assert.equal(
    wordingProblem(TIPS.zi_slaba, { titlu: 'Sâmbăta e liniște', sfat: 'Fă ordine.', fraza: '' }),
    'date schimbate'
  );
});

test('AI proposals wait for approval; bad ones never reach the administrator', async () => {
  const { env } = setup();
  const reply = (v) => (env.AI = { run: async () => ({ response: 'Iată: ' + JSON.stringify({ variante: v }) }) });
  const good = {
    titlu: 'La husă, arată și sticla',
    sfat: 'Arată-i clientului și o sticlă.',
    fraza: 'Vă adaug o sticlă?',
  };
  assert.equal((await admin(env, { do: 'generate' }, { id: 'husa_sticla' })).status, 502); // AI not connected
  reply([good, { ...good, fraza: 'O pun gratuit.' }, good]);
  assert.deepEqual((await admin(env, { do: 'generate' }, { id: 'husa_sticla' })).pending, [good]);
  assert.deepEqual((await admin(env, {})).approved, {});
  assert.equal((await admin(env, { do: 'review' }, { id: 'husa_sticla', n: 0, ok: true })).status, 200);
  const a = await admin(env, {});
  assert.deepEqual([a.approved.husa_sticla, a.pending.husa_sticla], [[good], []]);
  assert.equal((await admin(env, { do: 'review' }, { id: 'husa_sticla', n: 0, ok: true })).status, 404);
  assert.equal((await admin(env, { do: 'generate' }, { id: 'constructor' })).status, 404);
  assert.equal((await admin(env, { do: 'drop' }, { id: 'husa_sticla', n: 0 })).status, 200);
  assert.deepEqual((await admin(env, {})).approved.husa_sticla, []);
  env.AI = { run: async () => ({ response: 'nu știu' }) };
  assert.equal((await admin(env, { do: 'generate' }, { id: 'husa_sticla' })).status, 502);
});

test('own message: needs a valid date, disappears after it, AI may not change its numbers', async () => {
  const { env } = setup();
  assert.equal((await admin(env, { do: 'message' }, { text: 'Huse', until: day(1) })).status, 400);
  assert.equal((await admin(env, { do: 'message' }, { text: 'x'.repeat(221), until: TODAY })).status, 400);
  assert.equal((await admin(env, { do: 'message' }, { text: 'Huse la 100 lei', until: TODAY })).status, 200);
  assert.equal((await admin(env, {})).message.text, 'Huse la 100 lei');
  await setSetting(env.DB, 'tips_message', { text: 'vechi', until: day(1) });
  assert.equal((await admin(env, {})).message, null);
  env.AI = { run: async () => ({ response: '{"text":"Husele costă 90 de lei."}' }) };
  assert.equal((await admin(env, { do: 'polish' }, { text: 'huse la 100 lei' })).status, 502);
  env.AI = { run: async () => ({ response: '{"text":"Husele costă 100 de lei."}' }) };
  assert.equal((await admin(env, { do: 'polish' }, { text: 'huse la 100 lei' })).text, 'Husele costă 100 de lei.');
});
