// Sales: CloudShop import (live view and cron), reports from D1, Telegram messages, settings.
// CloudShop and Telegram are replaced by fakes; nothing leaves the computer.
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/worker.js';
import { setSetting } from '../worker/core.js';
import { fakeD1 } from './helpers/d1.mjs';

const KEY = 'parola-test';
const NOW = '2027-01-06T10:30:00Z'; // Wednesday, 12:30 in Chișinău
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

const receipt = (id, created_at, total, more = {}) => ({
  id,
  created_at,
  order_number: 'B-' + id,
  location_id: 's1',
  total_price: total,
  actor: { name: 'ANA' },
  line_items: [{ title: 'Husa', price: total, quantity: 1 }],
  ...more,
});

// One Worker with a CloudShop that returns `sales` / `returns`, and a Telegram that records the messages.
function start({ sales = [], returns = [], now = NOW, telegram = false } = {}) {
  mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const calls = [],
    messages = [];
  const shop = { sales, returns, broken: false };
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'api.telegram.org') {
      const method = url.pathname.split('/').pop();
      const body = init?.body ? JSON.parse(init.body) : {};
      if (method === 'sendMessage') messages.push(body);
      const result = {
        getMe: { username: 'magnet_bot' },
        getUpdates: [{ message: { chat: { id: 7, first_name: 'Ion' } } }],
      };
      return Response.json({ ok: true, result: result[method] ?? {} });
    }
    assert.equal(url.hostname, 'connect-api.cloudshop.ru');
    assert.ok(!init.method || init.method === 'GET', 'CloudShop is only read');
    calls.push(url.pathname.replace('/api/v4', '') + url.search);
    if (shop.broken) return Response.json({ error: 'limită depășită' }, { status: 429 });
    if (url.pathname.endsWith('/stores'))
      return Response.json({
        shops: [
          { id: 's1', name: 'MAGNET 1' },
          { id: 's2', name: 'MAGNET 2' },
        ],
      });
    const from = url.searchParams.get('time_start').slice(0, 10),
      to = url.searchParams.get('time_end').slice(0, 10);
    const list = (url.pathname.endsWith('/return') ? shop.returns : shop.sales).filter(
      (d) => d.created_at.slice(0, 10) >= from && d.created_at.slice(0, 10) <= to
    );
    const offset = Number(url.searchParams.get('offset'));
    return Response.json({ data: list.slice(offset, offset + Number(url.searchParams.get('limit'))) });
  };
  const env = { DB: fakeD1(), DASHBOARD_ACCESS_KEY: KEY, CLOUDSHOP_API_TOKEN: 'x' };
  if (telegram) env.TELEGRAM_BOT_TOKEN = 't';
  const call = async (params, { body, key = KEY } = {}) => {
    const r = await worker.fetch(
      new Request('https://w.dev/?' + new URLSearchParams(params), {
        method: body ? 'POST' : 'GET',
        headers: { 'X-Dashboard-Key': key },
        body: body && JSON.stringify(body),
      }),
      env
    );
    return { status: r.status, ...(await r.json()) };
  };
  const cron = async (expression) => {
    const waiting = [];
    await worker.scheduled({ cron: expression }, env, { waitUntil: (p) => waiting.push(p) });
    await Promise.all(waiting);
  };
  const count = (table) => env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return { env, call, cron, calls, messages, shop, count };
}
const range = { from: '2027-01-05', to: '2027-01-06' };

test('live sales: totals, returns, discount spread over the lines, deleted receipts left out', async () => {
  const s = start({
    sales: [
      receipt('a', '2027-01-06T08:00:00Z', 180, {
        line_items: [
          { title: 'Husa', price: 100, quantity: 1 },
          { title: 'Sticla', price: 50, quantity: 2 },
        ],
      }),
      receipt('b', '2027-01-05T09:00:00Z', 50, { location_id: 's2' }),
      receipt('r', '2027-01-06T09:00:00Z', 30),
      receipt('x', '2027-01-06T09:30:00Z', 999, { deleted: true }),
    ],
    returns: [receipt('r', '2027-01-06T09:00:00Z', 30)],
  });
  const r = await s.call(range);
  assert.equal(r.status, 200);
  assert.deepEqual(r.summary, {
    gross_sales: 230,
    returns: 30,
    net_sales: 200,
    total_sales: 200,
    receipts: 2,
    return_count: 1,
    items: 4,
  });
  assert.deepEqual(
    r.days.map((d) => [d.date, d.net_sales, d.receipts, d.return_count]),
    [
      ['2027-01-05', 50, 1, 0],
      ['2027-01-06', 150, 1, 1],
    ]
  );
  const lines = r.transactions.filter((t) => t.receipt === 'B-a');
  assert.deepEqual(
    lines.map((t) => [t.product, t.price, t.time, t.store, t.employee]),
    [
      ['Husa', 90, '10:00', 'MAGNET 1', 'ANA'],
      ['Sticla', 90, '10:00', 'MAGNET 1', 'ANA'],
    ]
  );
  assert.equal(r.transactions.find((t) => t.type === 'return').price, -30);
  // the same figures come back from the database
  const db = await s.call({ ...range, action: 'database' });
  assert.deepEqual(db.summary, r.summary);
  assert.deepEqual(db.days, r.days);
});

test('import: the same receipts are not written twice, a corrected receipt replaces its lines', async () => {
  const s = start({ sales: [receipt('a', '2027-01-06T08:00:00Z', 100), receipt('b', '2027-01-06T08:10:00Z', 60)] });
  await s.call(range);
  await s.call(range);
  assert.deepEqual([s.count('sales_documents'), s.count('sales_lines')], [2, 2]);
  s.shop.sales[0] = receipt('a', '2027-01-06T08:00:00Z', 70, {
    line_items: [
      { title: 'Cablu', price: 40, quantity: 1 },
      { title: 'Suport', price: 30, quantity: 1 },
    ],
  });
  await s.call(range);
  assert.deepEqual([s.count('sales_documents'), s.count('sales_lines')], [2, 3]);
  const a = s.env.DB.raw.prepare("SELECT total FROM sales_documents WHERE document_id = 'a'").get();
  assert.equal(a.total, 70);
});

test('import reads every page and long periods in pieces', async () => {
  const many = Array.from({ length: 230 }, (_, i) => receipt('m' + i, '2027-01-06T08:00:00Z', 1));
  const s = start({ sales: many });
  const r = await s.call({ from: '2026-11-01', to: '2027-01-06' });
  assert.equal(r.summary.receipts, 230);
  assert.equal(
    new Set(s.calls.filter((c) => c.startsWith('/documents/sales')).map((c) => c.match(/time_start=[^&]+/)[0])).size,
    3
  );
});

test('a CloudShop error is passed on and is recorded by the cron, with the sales already saved kept', async () => {
  const s = start({ sales: [receipt('a', '2027-01-05T08:00:00Z', 100)] });
  await s.cron('0 * * * *');
  const state = () =>
    s.env.DB.raw
      .prepare(
        "SELECT status, last_error, last_completed_date FROM sync_state WHERE sync_key = 'cron:cloudshop:hourly'"
      )
      .get();
  assert.deepEqual({ ...state() }, { status: 'ok', last_error: null, last_completed_date: '2027-01-05' });
  s.shop.broken = true;
  const r = await s.call(range);
  assert.equal(r.status, 502);
  assert.match(r.error, /HTTP 429: limită depășită/);
  await s.cron('0 * * * *');
  assert.equal(state().status, 'error');
  assert.match(state().last_error, /limită depășită/);
  assert.equal(s.count('sales_documents'), 1);
});

test('the minute import runs only in working hours; the night one takes the month, and the previous one at its start', async () => {
  const night = start({ now: '2027-01-06T22:30:00Z' });
  await night.cron('* * * * *');
  assert.deepEqual(night.calls, []);
  mock.timers.reset();
  const live = start({ sales: [receipt('a', '2027-01-06T10:00:00Z', 100), receipt('b', '2027-01-05T10:00:00Z', 1)] });
  await live.cron('* * * * *');
  assert.equal(live.count('sales_documents'), 1);
  assert.equal(live.count('sync_state'), 0, 'a quiet minute writes no state');
  mock.timers.reset();
  const month = start({ now: '2027-01-02T01:00:00Z' });
  await month.cron('0 1 * * *');
  assert.ok(month.calls.some((c) => c.includes('time_start=2026-12-01')));
});

test('reports: products without cards and SIM numbers, employees, daily totals, store filter', async () => {
  const line = (title, price) => ({ line_items: [{ title, price, quantity: 1 }] });
  const s = start({
    sales: [
      receipt('a', '2027-01-06T08:00:00Z', 100, line('Husa', 100)),
      receipt('b', '2027-01-06T08:00:00Z', 20, line('Card de reducere', 20)),
      receipt('c', '2027-01-06T08:00:00Z', 40, { ...line('Husa', 40), location_id: 's2', actor: { name: 'MARIA' } }),
      receipt('r', '2027-01-06T09:00:00Z', 40, { ...line('Husa', 40), location_id: 's2', actor: { name: 'MARIA' } }),
    ],
    returns: [receipt('r', '2027-01-06T09:00:00Z', 40)],
  });
  await s.call(range);
  const products = await s.call({ ...range, action: 'products' });
  assert.deepEqual(products.rows, [{ name: 'Husa', qty: 1, net: 100, receipts: 2 }]);
  const people = await s.call({ ...range, action: 'employees', store: 'MAGNET 2' });
  assert.deepEqual(
    people.rows.map((p) => [p.name, p.net, p.gross, p.receipts, p.returns]),
    [['MARIA', 0, 40, 1, 1]]
  );
  const daily = await s.call({ ...range, action: 'daily' });
  assert.deepEqual(
    daily.days.map((d) => [d.store, d.net, d.receipts]),
    [
      ['MAGNET 1', 120, 2],
      ['MAGNET 2', 0, 1],
    ]
  );
});

test('dates are checked before anything is read', async () => {
  const s = start();
  for (const bad of [
    {},
    { from: '2027-01-06', to: '2027-01-05' },
    { from: '2027-02-30', to: '2027-03-01' },
    { from: 'x', to: 'y' },
  ])
    assert.equal((await s.call(bad)).status, 400);
  assert.equal((await s.call({ from: '2026-01-01', to: '2027-01-01' })).status, 400);
  assert.equal((await s.call({ from: '2015-01-01', to: '2027-01-01', action: 'daily' })).status, 400);
  assert.deepEqual(s.calls, []);
});

test('without the password no dashboard action answers, and nothing is read from CloudShop', async () => {
  const actions = ['', 'daily', 'products', 'employees', 'database', 'goals', 'payroll', 'schedule', 'bonus', 'staff'];
  actions.push(
    'staff-pins',
    'service-costs',
    'taxes',
    'stock',
    'z-admin',
    'tips-admin',
    'telegram-summary',
    'telegram-link'
  );
  for (const action of actions) {
    const s = start({ telegram: true });
    const r = await s.call({ ...range, action }, { key: '' });
    assert.equal(r.status, 401, action);
    assert.deepEqual([s.calls, s.messages], [[], []], action);
    mock.timers.reset();
  }
});

test('Telegram: only new receipts of the last hour are announced, once', async () => {
  const s = start({
    telegram: true,
    sales: [
      receipt('old', '2027-01-06T07:00:00Z', 10),
      receipt('new', '2027-01-06T10:20:00Z', 250, { actor: { name: 'A<b>' } }),
    ],
  });
  await setSetting(s.env.DB, 'telegram_chats', [{ id: 7, name: 'Ion' }]);
  await s.cron('* * * * *');
  await s.cron('* * * * *');
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0].text, /MAGNET 1 · 250/);
  assert.match(s.messages[0].text, /Azi: <b>260/);
  assert.match(s.messages[0].text, /A&lt;b&gt;/);
});

test('Telegram: the evening summary goes at 20:00 local time only, with stores, people and the month goal', async () => {
  const sales = [
    receipt('a', '2027-01-06T08:00:00Z', 600),
    receipt('b', '2027-01-06T08:00:00Z', 400, { location_id: 's2', actor: { name: 'MARIA POP' } }),
    receipt('c', '2026-12-30T08:00:00Z', 500),
  ];
  const s = start({ telegram: true, sales, now: '2027-01-06T18:00:00Z' });
  await s.call({ from: '2026-12-30', to: '2027-01-06' });
  await setSetting(s.env.DB, 'telegram_chats', [{ id: 7, name: 'Ion' }]);
  await s.call({ action: 'goals' }, { body: { period: 'default', store: 'MAGNET 1', amount: 4000 } });
  await s.call({ action: 'goals' }, { body: { period: '2027-01', store: 'MAGNET 2', amount: 1000 } });
  await s.cron('0 17 * * *'); // 20:00 local in summer, but now it is winter: the clock decides
  await s.cron('0 18 * * *');
  assert.equal(s.messages.length, 2);
  const text = s.messages[0].text;
  for (const part of [
    /Azi: <b>1\D?000/,
    /\+100% vs miercurile trecute/,
    /M1/,
    /M2/,
    /Ana 600/,
    /Maria 400/,
    /20% din plan/,
  ])
    assert.match(text, part);
  mock.timers.reset();
  const early = start({ telegram: true, now: '2027-01-06T17:00:00Z' });
  await setSetting(early.env.DB, 'telegram_chats', [{ id: 7, name: 'Ion' }]);
  await early.cron('0 17 * * *');
  assert.deepEqual(early.messages, []);
});

test('Telegram: linking saves the chat once', async () => {
  const s = start({ telegram: true });
  assert.deepEqual((await s.call({ action: 'telegram-link' })).chats, ['Ion']);
  assert.deepEqual((await s.call({ action: 'telegram-link' })).chats, ['Ion']);
});

test('settings: staff, bonus, goals and schedule refuse wrong values and keep good ones', async () => {
  const s = start();
  const staff = (list) => s.call({ action: 'staff' }, { body: { staff: list } });
  assert.equal((await staff([])).status, 400);
  assert.equal(
    (
      await staff([
        { code: 'A', name: 'Ana' },
        { code: 'A', name: 'Maria' },
      ])
    ).status,
    400
  );
  const saved = await staff([
    { code: 'a', name: ' ana ', percent: 80, role: 'sef' },
    { code: 'X', name: 'nu' },
  ]);
  assert.deepEqual(
    saved.staff.filter((p) => p.code === 'A').map((p) => [p.name, p.percent, p.role]),
    [['ANA', 50, 'consultant']]
  );
  assert.ok(!saved.staff.some((p) => p.code === 'X'));
  assert.equal((await s.call({ action: 'bonus' }, { body: { levels: [], amount: 5 } })).status, 400);
  const bonus = await s.call({ action: 'bonus' }, { body: { enabled: true, levels: [3000, -1, 2000], amount: 30 } });
  assert.deepEqual([bonus.enabled, bonus.levels, bonus.amount], [true, [2000, 3000], 30]);
  for (const bad of [{ amount: 0 }, { amount: 5, period: '2027-13' }, { amount: 5, store: '<b>' }])
    assert.equal((await s.call({ action: 'goals' }, { body: bad })).status, 400);
  const entries = [
    { date: '2027-01-04', store: 'MAGNET 1', code: 'A' },
    { date: '2027-01-05', store: 'MAGNET 1', code: 'Q' },
    { date: '2027-02-01', store: 'MAGNET 1', code: 'A' },
    { date: '2027-01-06', store: 'ALTUL', code: 'A' },
  ];
  const plan = await s.call({ action: 'schedule' }, { body: { month: '2027-01', entries } });
  assert.deepEqual(plan.schedule, [entries[0]]);
  const diagnostics = await s.call({ action: 'diagnostics' });
  assert.deepEqual([diagnostics.ok, diagnostics.checks.database_schema_ready], [true, true]);
});

test('payroll for the administrator: who sold, the amounts and the schedule of that month', async () => {
  const s = start({ sales: [receipt('a', '2027-01-06T08:00:00Z', 100), receipt('b', '2027-01-06T09:00:00Z', 50)] });
  await setSetting(s.env.DB, 'salary_rules', {
    'MAGNET 1': { daily: 1, percent: 2 },
    'MAGNET 2': { daily: 3, percent: 4 },
  });
  await s.call(range);
  const r = await s.call({ action: 'payroll', month: '2027-01' });
  assert.deepEqual(r.rows, [
    { date: '2027-01-06', store: 'MAGNET 1', employee: 'ANA', net: 150, receipts: 2, first: '10:00', last: '11:00' },
  ]);
  assert.equal(r.rules['MAGNET 2'].daily, 3);
});

test('pages on the two allowed addresses may call; any other site may not', async () => {
  const s = start();
  const from = async (origin) => {
    const r = await worker.fetch(new Request('https://w.dev/?action=salary', { headers: { Origin: origin } }), s.env);
    return [r.status, r.headers.get('access-control-allow-origin')];
  };
  for (const site of ['https://igodig.github.io', 'https://magnet-compare.igdigori.workers.dev'])
    assert.deepEqual(await from(site), [200, site]);
  assert.equal((await from('https://alt-site.example'))[0], 403);
});
