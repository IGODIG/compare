import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = {
  d: {},
  getItem(k) {
    return this.d[k] ?? null;
  },
  setItem(k, v) {
    this.d[k] = String(v);
  },
  removeItem(k) {
    delete this.d[k];
  },
};
const { forgetOldLogins, joinPins, request, esc } = await import('../assets/js/common.mjs');
const DAY = 86400000;

test('a remembered PIN or password is forgotten after 30 days', () => {
  localStorage.d = { 'salary-pin': '1234', 'magnet-dashboard-key': 'secret' };
  forgetOldLogins(0);
  forgetOldLogins(29 * DAY);
  assert.equal(localStorage.getItem('salary-pin'), '1234');
  forgetOldLogins(31 * DAY);
  assert.equal(localStorage.getItem('salary-pin'), null);
  assert.equal(localStorage.getItem('magnet-dashboard-key'), null);
  assert.deepEqual(localStorage.d, {});
});

test('logging in again starts a new 30 days', () => {
  localStorage.d = {};
  forgetOldLogins(0);
  localStorage.setItem('salary-pin', '4321');
  forgetOldLogins(40 * DAY);
  forgetOldLogins(69 * DAY);
  assert.equal(localStorage.getItem('salary-pin'), '4321');
});

test('the PIN saved by the old Reparații page moves to the common one, without replacing a newer PIN', () => {
  localStorage.d = { 'magnet-repair-pin': '4321', 'magnet-repair-pin:since': '5' };
  joinPins();
  assert.deepEqual(localStorage.d, { 'salary-pin': '4321', 'salary-pin:since': '5' });
  localStorage.d = { 'magnet-repair-pin': '4321', 'salary-pin': '1234' };
  joinPins();
  assert.deepEqual(localStorage.d, { 'salary-pin': '1234' });
});

test('no internet: a Romanian message marked as offline; a timeout stays a timeout', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    request('https://x'),
    (e) => e.offline && !e.status && /Încearcă din nou|Nu este internet/.test(e.message)
  );
  globalThis.fetch = async () => {
    throw new DOMException('late', 'TimeoutError');
  };
  await assert.rejects(request('https://x'), { name: 'TimeoutError' });
  globalThis.fetch = real;
});

test('esc makes text safe for HTML', () => {
  assert.equal(esc(`<b>"Ion" & 'Ana'</b>`), '&lt;b&gt;&quot;Ion&quot; &amp; &#39;Ana&#39;&lt;/b&gt;');
});

test('shared helpers: lei, niceName, dates', async () => {
  const c = await import('../assets/js/common.mjs');
  assert.match(c.lei(1234.567), /^1\D?235 lei$/);
  assert.equal(c.niceName('ALINA DIGORI'), 'Alina Digori');
  assert.equal(c.niceName('ana-maria pop'), 'Ana-Maria Pop');
  assert.equal(c.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(c.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(c.fmtDate('2026-12-17'), '17.12.2026');
  assert.equal(c.todayLocal(new Date('2026-12-17T22:30:00Z')), '2026-12-18');
});

test('the old address points to the same page on the new one; other addresses show nothing', async () => {
  const c = await import('../assets/js/common.mjs');
  assert.equal(
    c.movedTo('https://igodig.github.io/compare/reparatii/status/?ticket=MAG-1#x'),
    c.NEW_SITE + 'reparatii/status/?ticket=MAG-1#x'
  );
  assert.equal(c.movedTo('https://igodig.github.io/compare/?plan=1'), c.NEW_SITE + '?plan=1');
  for (const other of [c.NEW_SITE + 'echipa/', 'http://localhost:8123/echipa/', 'https://igodig.github.io/altceva/'])
    assert.equal(c.movedTo(other), '');
});
