// Taxe: saving and checking obligations, payroll taxes, Telegram reminders.
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setSetting } from '../worker/core.js';
import { handleTaxes, sendTaxReminders } from '../worker/taxes.js';
import { fakeD1 } from './helpers/d1.mjs';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});
async function start() {
  const DB = fakeD1();
  const env = { DB, TAXES_ENABLED: 'true', TELEGRAM_BOT_TOKEN: 't' };
  DB.raw.exec("INSERT INTO stores (store_id, name) VALUES ('s1', 'MAGNET 1')");
  await setSetting(DB, 'staff', [{ code: 'A', name: 'ANA', role: 'consultant' }]);
  const call = async (body) => {
    const r = await handleTaxes(
      new Request('https://w.dev/?action=taxes', body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      new URL('https://w.dev/?action=taxes'),
      env
    );
    return { status: r.status, ...(await r.json()) };
  };
  return { env, call };
}
const vat = {
  action: 'save',
  id: 'tva',
  title: 'TVA',
  category: 'Declarații fiscale',
  frequency: 'monthly',
  fiscal_period: 'dec 2026',
  submit_due_date: '2027-01-25',
  payment_due_date: '2027-01-26',
  amount: 1500,
  store: 'MAGNET 1',
};

test('an obligation is saved, changed and deleted', async () => {
  const { call } = await start();
  let r = await call(vat);
  assert.deepEqual(
    r.obligations.map((o) => [o.id, o.title, o.due_date, o.amount, o.store, o.status]),
    [['tva', 'TVA', '2027-01-26', 1500, 'MAGNET 1', 'todo']]
  );
  r = await call({ ...vat, status: 'paid', paid_at: '2027-01-20', document_ref: 'OP 15' });
  assert.deepEqual(
    r.obligations.map((o) => [o.status, o.paid_at, o.document_ref]),
    [['paid', '2027-01-20', 'OP 15']]
  );
  r = await call({ action: 'delete', id: 'tva' });
  assert.deepEqual(r.obligations, []);
});

test('wrong values are refused and nothing is saved', async () => {
  const { call } = await start();
  const bad = [
    { title: '' },
    { fiscal_period: '' },
    { submit_due_date: '', payment_due_date: '' },
    { submit_due_date: '2027-02-31' },
    { amount: -1 },
    { amount: 'mult' },
    { status: 'paid' }, // no document
  ];
  for (const change of bad) assert.equal((await call({ ...vat, ...change })).status, 400, JSON.stringify(change));
  assert.deepEqual((await call()).obligations, []);
});

test('unknown store, category and frequency fall back to safe values', async () => {
  const { call } = await start();
  const [o] = (await call({ ...vat, store: 'ALTUL', category: 'x', frequency: 'zilnic' })).obligations;
  assert.deepEqual([o.store, o.category, o.frequency], ['all', 'Cheltuieli', 'once']);
});

test('payroll: only people from the staff list, amounts kept within limits', async () => {
  const { call } = await start();
  const r = await call({
    action: 'payroll',
    people: [
      { id: 'A', gross: 9000 },
      { id: 'Q', gross: 5000 },
    ],
  });
  assert.deepEqual(r.people, [{ id: 'A', name: 'ANA', gross: 9000, personal_exemption: 29700 }]);
  assert.equal((await call({ action: 'payroll', people: [{ id: 'A', gross: -5 }] })).people[0].gross, 0);
});

test('the module stays closed until it is enabled', async () => {
  const { env, call } = await start();
  env.TAXES_ENABLED = '';
  assert.equal((await call()).status, 503);
});

test('reminders: today and tomorrow only, submitted or paid parts left out, once a day per chat', async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-25T08:00:00Z') });
  const { env, call } = await start();
  const sent = [];
  let down = true;
  globalThis.fetch = async (url, init) => {
    if (down) return Response.json({ ok: false, description: 'oprit' }, { status: 502 });
    sent.push(JSON.parse(init.body));
    return Response.json({ ok: true, result: {} });
  };
  await setSetting(env.DB, 'telegram_chats', [{ id: 7, name: 'Ion' }]);
  await call({ ...vat, title: 'TVA <dec>' });
  await call({
    ...vat,
    id: 'later',
    title: 'Mai târziu',
    submit_due_date: '2027-01-28',
    payment_due_date: '2027-01-28',
  });
  await call({
    ...vat,
    id: 'done',
    title: 'Plătit',
    status: 'paid',
    paid_at: '2027-01-20',
    document_ref: 'x',
    submit_due_date: '',
  });
  await sendTaxReminders(env); // Telegram is down: tried again at the next hour
  down = false;
  await sendTaxReminders(env);
  await sendTaxReminders(env);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /DEPUNERE · ASTĂZI · TVA &lt;dec&gt;/);
  assert.match(sent[0].text, /ACHITARE · MÂINE · TVA &lt;dec&gt;.*1\D?500/);
  assert.doesNotMatch(sent[0].text, /Mai târziu|Plătit/);
});
