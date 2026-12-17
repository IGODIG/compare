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
const { forgetOldLogins, esc } = await import('../assets/js/common.mjs');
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
  localStorage.setItem('magnet-repair-pin', '4321');
  forgetOldLogins(40 * DAY);
  forgetOldLogins(69 * DAY);
  assert.equal(localStorage.getItem('magnet-repair-pin'), '4321');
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
