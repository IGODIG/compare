// Stocuri & Aprovizionare: rules, transfers, CloudShop sync and orders, on an in-memory D1.
// Run: node --test tests/stock.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handleStock, isGoods, needFor, recommend, stillOnOrder } from '../worker/stock.js';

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
  return {
    raw: db,
    prepare: (sql) => wrap(sql),
    batch: async (list) => {
      db.exec('BEGIN');
      try {
        list.forEach((s) => s._exec());
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return [];
    },
  };
}

const NOW = new Date('2027-01-01T10:00:00Z');
const day = (n) => new Date(NOW.getTime() - n * 864e5).toISOString().slice(0, 10);
const ID = (n) => '65a00000' + String(n).padStart(16, '0');
const S1 = 'shop-1',
  S2 = 'shop-2';

// A small CloudShop: products, sales and returns that can be edited between syncs.
function shop() {
  const data = { products: [], sales: [], returns: [], fail: '', calls: [] };
  let n = 0;
  const inRange = (list, p) =>
    list.filter(
      (d) => d.created_at >= p.time_start.slice(0, 10) && d.created_at.slice(0, 10) <= p.time_end.slice(0, 10)
    );
  return {
    data,
    product(id, name, m1, m2) {
      data.products = data.products.filter((p) => p.id !== ID(id));
      data.products.push({
        id: ID(id),
        sku: '',
        options: { name },
        img: ['https://img.example/' + id + '.jpg'],
        stock: { [S1]: m1, [S2]: m2 },
      });
    },
    sell(id, store, ago, quantity = 1, { back = false } = {}) {
      const doc = {
        id: 'd' + ++n,
        created_at: day(ago) + 'T09:00:00+00:00',
        location_id: store,
        line_items: [{ id: ID(id), title: 'x', quantity: back ? quantity : -quantity }],
      };
      data.sales.push(doc);
      if (back) data.returns.push(doc);
    },
    api: {
      get: async (path, { limit, offset }) => {
        data.calls.push(path);
        if (data.fail) throw new Error(data.fail);
        return { products: data.products.slice(offset, offset + limit) };
      },
      paged: async (path, p) => {
        data.calls.push(path);
        if (data.fail) throw new Error(data.fail);
        return inRange(path.endsWith('return') ? data.returns : data.sales, p);
      },
    },
  };
}

function setup() {
  const env = { DB: fakeD1() };
  env.DB.raw.exec(
    `INSERT INTO stores (store_id, name) VALUES ('${S1}','MAGNET 1'),('${S2}','MAGNET 2');
     INSERT INTO sales_documents (document_id, document_date, store_id) VALUES ('a','2024-01-11','${S1}'),('b','${day(77)}','${S2}')`
  );
  const s = shop();
  const call = async (params = {}, body, now = NOW) => {
    const url = new URL('https://x/?' + new URLSearchParams({ action: 'stock', ...params }));
    const r = await handleStock(
      new Request(url, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      url,
      env,
      s.api,
      now
    );
    return { status: r.status, ...(await r.json()) };
  };
  const sync = async (now) => {
    for (let i = 0; i < 9; i++) {
      const r = await call({ do: 'sync' }, {}, now);
      if (r.status !== 200 || r.complete) return r;
    }
    throw new Error('sync never completes');
  };
  const item = async (id, now) => (await call({}, undefined, now)).items.find((i) => i.id === ID(id));
  return { env, s, call, sync, item };
}
const order = (id, qty, extra = {}) => ({
  request_id: 'req-' + Math.random().toString(36).slice(2, 12),
  lines: [{ product_id: ID(id), qty }],
  ...extra,
});

test('need per store: the agreed table', () => {
  const need = (sold) => needFor({ sold, activeDays: 400 });
  assert.deepEqual([need([0, 0, 0]).cls, need([0, 0, 0]).need], ['D', 0]);
  assert.deepEqual([need([0, 1, 5]).cls, need([0, 1, 5]).need], ['R', 0]); // sold in 180 days, not in 30
  assert.equal(need([1, 1, 1]).need, 1);
  assert.equal(need([2, 2, 2]).need, 2);
  assert.equal(need([3, 9, 18]).need, 2);
  assert.equal(need([4, 4, 4]).need, 2); // at least 2
  assert.equal(need([7, 21, 42]).need, 3); // 7/30 a day × 10
  assert.deepEqual([need([8, 24, 48]).cls, need([8, 24, 48]).need], ['B', 3]);
  assert.deepEqual([need([30, 90, 180]).cls, need([30, 90, 180]).need], ['A', 10]);
  // the formula: 50% · 30 days, 30% · 90 days, 20% · 180 days
  assert.ok(Math.abs(need([30, 45, 90]).daily - (1 * 0.5 + 0.5 * 0.3 + 0.5 * 0.2)) < 1e-9);
});

test('a store open for 77 days is not diluted over 90 and 180 days', () => {
  assert.ok(Math.abs(needFor({ sold: [30, 77, 77], activeDays: 77 }).daily - 1) < 1e-9);
  assert.ok(needFor({ sold: [30, 77, 77], activeDays: 400 }).daily < 0.9);
});

test('manual minimum wins when it is higher, also for products that do not sell', () => {
  assert.equal(needFor({ sold: [1, 1, 1], activeDays: 400, min: 3 }).need, 3);
  assert.equal(needFor({ sold: [30, 90, 180], activeDays: 400, min: 3 }).need, 10);
  assert.equal(needFor({ sold: [0, 0, 0], activeDays: 400, min: 2 }).need, 2);
});

test('transfer first: the example from the brief (2/7 and 12/5 → move 5, buy 0)', () => {
  const r = recommend({
    stock: [2, 12],
    sold: [
      [0, 0, 0],
      [0, 0, 0],
    ],
    activeDays: [400, 400],
    min: [7, 5],
  });
  assert.deepEqual(r.move, { from: 1, to: 0, qty: 5 });
  assert.deepEqual(r.order, [0, 0]);
});

test('partial transfer: the rest is bought; a store never gives away what it needs', () => {
  const r = recommend({
    stock: [0, 4],
    sold: [
      [0, 0, 0],
      [0, 0, 0],
    ],
    activeDays: [400, 400],
    min: [5, 2],
  });
  assert.deepEqual(r.move, { from: 1, to: 0, qty: 2 });
  assert.deepEqual(r.order, [3, 0]);
});

test('enough stock in both → nothing; negative or missing stock counts as an empty shelf', () => {
  const sold = [
    [2, 2, 2],
    [2, 2, 2],
  ];
  assert.deepEqual(recommend({ stock: [2, 3], sold, activeDays: [400, 400] }).order, [0, 0]);
  assert.deepEqual(recommend({ stock: [-5, null], sold, activeDays: [400, 400] }).order, [2, 2]);
});

test('what is on the way is not ordered again', () => {
  const sold = [
    [3, 3, 3],
    [0, 0, 0],
  ];
  assert.deepEqual(recommend({ stock: [0, 0], sold, activeDays: [400, 400], onOrder: [2, 0] }).order, [0, 0]);
  const line = { qty: 5, stock: 1, sold: 0 };
  assert.equal(stillOnOrder([line], 1, 0), 5);
  assert.equal(stillOnOrder([line], 0, 1), 5); // sold one, nothing received
  assert.equal(stillOnOrder([line], 5, 1), 0); // 1 − 1 + 5 received
  assert.equal(stillOnOrder([line], 3, 0), 3); // 2 of 5 received
  assert.equal(stillOnOrder([line, { qty: 2, stock: 0, sold: 0 }], 6, 0), 2);
  assert.equal(stillOnOrder([], 3, 0), 0);
});

test('services, advances and SIM numbers are left out; ORANGE as a colour is a product', () => {
  for (const n of [
    'AVANS',
    'SERVICII',
    'NR ORANGE PREPAY',
    'NR MOLDCELL',
    'Card de reducere -30%',
    'Aplicare sticla de protectie (TELEFON)',
    '',
  ])
    assert.equal(isGoods(n), false, n);
  for (const n of [
    'Husa iPhone 17 PRO (POLO ORANGE)',
    'Incarcator auto HOCO DZ3',
    'Pelicula bronata (MAT)',
    'Sticla de protectie 4D iPhone 15 /16',
  ])
    assert.equal(isGoods(n), true, n);
});

test('sync: 180 days by product ID, returns subtracted, similar names kept apart, stores apart', async () => {
  const { s, sync, call, item } = setup();
  s.product(1, 'Sticla iPhone 15', 0, 5);
  s.product(2, 'Sticla iPhone 15 (SPION)', 1, 0);
  s.product(3, 'AVANS', -31, 0);
  s.sell(1, S1, 2, 3);
  s.sell(1, S1, 1, 1, { back: true });
  s.sell(1, S1, 60);
  s.sell(1, S1, 170);
  s.sell(1, S1, 200); // older than the window
  s.sell(1, S1, 0, 9); // today is not a full day yet
  s.sell(2, S2, 5);
  const r = await sync();
  assert.equal(r.complete, true);
  const a = await item(1);
  assert.deepEqual(a.sold, [
    [2, 3, 4],
    [0, 0, 0],
  ]);
  assert.deepEqual((await item(2)).sold, [
    [0, 0, 0],
    [1, 1, 1],
  ]);
  const all = await call();
  assert.equal(all.items.length, 2);
  assert.deepEqual(all.warnings, []);
  // syncing again does not double anything
  await sync();
  assert.deepEqual((await item(1)).sold, a.sold);
});

test('a renamed product keeps its history; a product removed from CloudShop disappears', async () => {
  const { s, sync, item } = setup();
  s.product(1, 'Nume vechi', 0, 0);
  s.product(2, 'Alt produs', 0, 0);
  s.sell(1, S1, 2, 2);
  await sync();
  s.product(1, 'Nume nou', 1, 0);
  s.data.products = s.data.products.filter((p) => p.id !== ID(2));
  await sync();
  const a = await item(1);
  assert.equal(a.name, 'Nume nou');
  assert.equal(a.sold[0][0], 2);
  assert.equal(await item(2), undefined);
});

test('a new product is marked as new', async () => {
  const { s, sync, item, env } = setup();
  const id = Math.floor(Date.parse('2026-12-20') / 1000).toString(16) + '0'.repeat(16);
  s.product(1, 'Vechi', 1, 1);
  s.data.products.push({ id, options: { name: 'Nou' }, stock: { [S1]: 1 } });
  await sync();
  assert.equal((await item(1)).fresh, false);
  const list = env.DB.raw.prepare('SELECT m2 FROM stock_products WHERE product_id = ?').get(id);
  assert.equal(list.m2, null); // unknown stays unknown, not zero
});

test('CloudShop down or sending nothing: old stock and its time stay, the page is warned', async () => {
  const { s, sync, call, item } = setup();
  s.product(1, 'Husa', 4, 2);
  await sync();
  const before = (await call()).stock_at;
  const later = new Date(NOW.getTime() + 3600000);
  s.data.fail = 'CloudShop /product — HTTP 500';
  const r = await call({ do: 'sync' }, {}, later);
  assert.equal(r.status, 502);
  s.data.fail = '';
  const keep = s.data.products;
  for (const broken of [[], [{ id: ID(1), options: { name: 'Husa' } }]]) {
    s.data.products = broken;
    assert.equal((await call({ do: 'sync' }, {}, later)).status, 502);
  }
  const now = await call({}, undefined, later);
  assert.equal(now.stock_at, before);
  assert.deepEqual((await item(1)).stock, [4, 2]);
  assert.match(now.warnings.join(), /a eșuat/);
  s.data.products = keep;
  await sync(later);
  assert.deepEqual((await call({}, undefined, later)).warnings, []);
});

test('no inventory at all: no order can be made, even when warnings are accepted', async () => {
  const { call } = setup();
  const a = await call();
  assert.equal(a.stock_at, null);
  assert.match(a.warnings[0], /nu a fost încă preluat/);
  assert.equal((await call({ do: 'order' }, order(1, [1, 0], { accept_warnings: true }))).status, 400);
});

test('old stock: the order needs an explicit confirmation', async () => {
  const { s, sync, call } = setup();
  s.product(1, 'Husa', 0, 0);
  await sync();
  const tomorrow = new Date(NOW.getTime() + 25 * 3600000);
  const refused = await call({ do: 'order' }, order(1, [1, 0]), tomorrow);
  assert.equal(refused.status, 409);
  assert.match(refused.warnings.join(), /24 de ore/);
  const ok = await call({ do: 'order' }, order(1, [1, 0], { accept_warnings: true }), tomorrow);
  assert.equal(ok.status, 200);
  assert.match(ok.order.warnings, /24 de ore/); // kept in the history
});

test('order: manual quantities are kept, total = M1 + M2, then counted as on the way until received', async () => {
  const { s, sync, call, item } = setup();
  s.product(1, 'Husa Samsung A56', 0, 1);
  s.product(2, 'Cablu Type-C', 0, 0);
  s.sell(1, S1, 3, 3);
  s.sell(2, S2, 3, 3);
  await sync();
  assert.deepEqual((await item(1)).order, [1, 0]); // needs 2, the free one comes from MAGNET 2
  const body = {
    request_id: 'req-12345678',
    lines: [
      { product_id: ID(1), qty: [5, 0] },
      { product_id: ID(2), qty: [4, 6] },
    ],
  };
  const r = await call({ do: 'order' }, body);
  assert.equal(r.status, 200);
  assert.deepEqual([r.order.total1, r.order.total2], [9, 6]);
  assert.equal(
    r.order.lines.reduce((t, l) => t + l.qty1 + l.qty2, 0),
    r.order.total1 + r.order.total2
  );
  assert.deepEqual([r.order.lines[1].qty1, r.order.lines[1].rec1], [5, 1]); // confirmed and calculated
  // the same click twice = the same order
  assert.equal((await call({ do: 'order' }, body)).order.id, r.order.id);
  assert.equal((await call({ do: 'orders' })).orders.length, 1);
  let a = await item(1);
  assert.deepEqual(
    [a.on_order, a.order],
    [
      [5, 0],
      [0, 0],
    ]
  );
  // 3 of 5 arrive and 1 is sold
  s.sell(1, S1, -1);
  s.product(1, 'Husa Samsung A56', 2, 1);
  const two = new Date(NOW.getTime() + 2 * 864e5);
  await sync(two);
  a = await item(1, two);
  assert.deepEqual(a.on_order, [2, 0]);
  // closing it by hand: nothing is on the way any more
  assert.equal((await call({ do: 'close' }, { id: r.order.id }, two)).status, 200);
  assert.deepEqual((await item(1, two)).on_order, [0, 0]);
  assert.equal((await call({ do: 'orders', id: r.order.id })).order.status, 'received');
});

test('bad orders are refused', async () => {
  const { s, sync, call } = setup();
  s.product(1, 'Husa', 0, 0);
  await sync();
  const line = (qty) => ({ product_id: ID(1), qty });
  for (const lines of [
    [],
    [line([0, 0])],
    [line([-1, 2])],
    [line([1.5, 0])],
    [line(['2', 0])],
    [line([1000, 0])],
    [line([1])],
    [line([1, 0]), line([1, 0])],
    [{ product_id: 'x', qty: [1, 0] }],
  ])
    assert.equal(
      (await call({ do: 'order' }, { request_id: 'req-12345678', lines })).status,
      400,
      JSON.stringify(lines)
    );
  assert.equal((await call({ do: 'order' }, { lines: [line([1, 0])] })).status, 400);
  assert.equal((await call({ do: 'orders' })).orders.length, 0);
});

test('manual minimum is saved, changes the recommendation and refuses bad values', async () => {
  const { s, sync, call, item } = setup();
  s.product(1, 'Pelicula', 1, 0);
  await sync();
  assert.deepEqual((await item(1)).order, [0, 0]);
  assert.equal((await call({ do: 'rule' }, { product_id: ID(1), min: [3, 2] })).status, 200);
  assert.deepEqual((await item(1)).order, [2, 2]);
  for (const min of [[-1, 0], [1], 'x', [1.2, 0]])
    assert.equal((await call({ do: 'rule' }, { product_id: ID(1), min })).status, 400);
  assert.equal((await call({ do: 'rule' }, { product_id: 'nu', min: [1, 1] })).status, 404);
});

test('goods that stay: last sale by ID or by old name; new or sold-out products are not listed', async () => {
  const { env, s, sync, item, call } = setup();
  for (const [n, name, m1] of [
    [1, 'Vandut recent', 2],
    [2, 'Vandut demult', 3],
    [3, 'Niciodata vandut', 1],
    [4, 'Fara stoc', 0],
  ])
    s.product(n, name, m1, -1);
  s.data.products[1].price = '120';
  const fresh = Math.floor(Date.parse('2026-12-20') / 1000).toString(16) + '0'.repeat(16);
  s.data.products.push({ id: fresh, options: { name: 'Adus acum' }, stock: { [S1]: 4 } });
  s.sell(1, S1, 10);
  env.DB.raw.exec(
    "INSERT INTO sales_documents (document_id, document_date, store_id) VALUES ('v','2026-01-01','shop-1'); INSERT INTO sales_lines (document_id, line_no, product_name, quantity) VALUES ('v',0,'Vandut  demult',1)"
  );
  await sync();
  assert.deepEqual([(await item(1)).idle, (await item(1)).last], [10, day(10)]);
  const old = await item(2);
  assert.deepEqual([old.idle, old.last, old.price], [365, '2026-01-01', 120]);
  assert.ok((await item(3)).idle > 180);
  assert.equal((await item(3)).last, null);
  assert.equal((await item(4)).idle, 0);
  assert.equal((await call()).items.find((i) => i.id === fresh).idle, 12);
});

test('a database from the first release gets the price column and keeps its data', async () => {
  const { env, s, sync, item } = setup();
  env.DB.raw.exec(
    "CREATE TABLE stock_products (product_id TEXT PRIMARY KEY, name TEXT NOT NULL, img TEXT NOT NULL DEFAULT '', m1 REAL, m2 REAL, gone INTEGER NOT NULL DEFAULT 0); INSERT INTO stock_products (product_id, name, m1, m2) VALUES ('" +
      ID(1) +
      "','Husa',2,1)"
  );
  assert.deepEqual([(await item(1)).stock, (await item(1)).price], [[2, 1], 0]);
  s.product(1, 'Husa', 2, 1);
  s.data.products[0].price = 99.5;
  await sync();
  assert.equal((await item(1)).price, 99.5);
});

test('details of one product: its latest sale days and the open orders that contain it', async () => {
  const { s, sync, call } = setup();
  s.product(1, 'Husa', 0, 0);
  s.product(2, 'Alta', 0, 0);
  for (let n = 1; n <= 10; n++) s.sell(1, S1, n);
  s.sell(1, S2, 1, 2);
  s.sell(2, S1, 1);
  await sync();
  const made = await call({ do: 'order' }, order(1, [3, 1]));
  const r = await call({ do: 'product', id: ID(1) });
  assert.equal(r.sales.length, 8);
  assert.deepEqual(
    r.sales.slice(0, 2).map((x) => [x.date, x.store, x.qty]),
    [
      [day(1), 'M1', 1],
      [day(1), 'M2', 2],
    ]
  );
  assert.deepEqual(
    r.orders.map((o) => [o.id, o.qty1, o.qty2]),
    [[made.order.id, 3, 1]]
  );
  await call({ do: 'close' }, { id: made.order.id });
  assert.deepEqual((await call({ do: 'product', id: ID(1) })).orders, []);
  const none = await call({ do: 'product', id: "x' OR 1=1" });
  assert.deepEqual([none.sales, none.orders], [[], []]);
});

test('the whole sales history is read once a day, not at every opening', async () => {
  const { env, s, sync, call } = setup();
  s.product(1, 'Husa', 1, 1);
  await sync();
  await call();
  let full = 0;
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    if (/FROM sales_(lines|documents)/.test(sql)) full++;
    return prepare(sql);
  };
  await call();
  await call();
  assert.equal(full, 0);
  await call({}, undefined, new Date(NOW.getTime() + 864e5));
  assert.ok(full > 0);
});

test('only GET calls to the expected CloudShop lists', async () => {
  const { s, sync } = setup();
  s.product(1, 'Husa', 1, 1);
  await sync();
  assert.deepEqual([...new Set(s.data.calls)].sort(), ['/documents/return', '/documents/sales', '/product']);
});

test('the dashboard password is required; a consultant PIN is not enough', async () => {
  const worker = (await import('../worker/worker.js')).default;
  const env = { DB: fakeD1(), DASHBOARD_ACCESS_KEY: 'parola-test', CLOUDSHOP_API_TOKEN: 'x' };
  const call = (headers, params = '', init = {}) =>
    worker.fetch(
      new Request('https://w.dev/?action=stock' + params, {
        ...init,
        headers: { 'CF-Connecting-IP': '9.9.9.9', ...headers },
      }),
      env
    );
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ 'X-Staff-Pin': '1234' })).status, 401);
  assert.equal((await call({ 'X-Dashboard-Key': 'gresit' }, '&do=sync', { method: 'POST' })).status, 401);
  assert.equal((await call({ 'X-Dashboard-Key': 'parola-test' })).status, 200);
  const site = await call({ 'X-Dashboard-Key': 'parola-test', Origin: 'https://magnet-compare.igdigori.workers.dev' });
  assert.equal(site.headers.get('access-control-allow-origin'), 'https://magnet-compare.igdigori.workers.dev');
  assert.equal((await call({ 'X-Dashboard-Key': 'parola-test', Origin: 'https://alt-site.example' })).status, 403);
});
