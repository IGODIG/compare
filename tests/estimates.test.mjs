import test from 'node:test';
import assert from 'node:assert/strict';
import { isoWeek, fromIsoWeek, createEstimator, weekDates, monthDates, addDays } from '../vanzari/estimates.mjs';

function history(from, to, valueFor) {
  const m = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) m.set(d, valueFor(d));
  return m;
}

test('ISO weeks round-trip', () => {
  assert.deepEqual(isoWeek('2026-12-06'), { year: 2026, week: 49, weekday: 7 });
  assert.deepEqual(isoWeek('2024-12-30'), { year: 2025, week: 1, weekday: 1 });
  assert.equal(fromIsoWeek(2025, 49, 7), '2025-12-07');
  assert.equal(fromIsoWeek(2026, 53, 1), '2026-12-28');
  assert.equal(fromIsoWeek(2025, 53, 1), null);
  assert.equal(weekDates('2026-12-06').length, 7);
  assert.equal(monthDates('2024-02-10').length, 29);
});

test('flat history gives flat estimates and pace 1', () => {
  const h = history('2024-01-01', '2026-12-05', () => 1000);
  const e = createEstimator(h, '2026-12-06', 400);
  assert.equal(e.trend, 1);
  assert.equal(Math.round(e.estimateDay('2026-12-07')), 1000);
  const month = e.estimatePeriod(monthDates('2026-12-06'));
  assert.equal(Math.round(month.actual), 5 * 1000 + 400);
  assert.equal(Math.round(month.estimate), 31 * 1000);
  assert.deepEqual(
    e.pastMonths('2026-12-06').map((x) => x.year),
    [2025, 2024]
  );
});

test('pace scales estimates when this year sells more', () => {
  const h = history('2024-01-01', '2026-12-05', (d) => (d >= '2026-01-01' ? 1200 : 1000));
  const e = createEstimator(h, '2026-12-06', 0);
  assert.ok(Math.abs(e.trend - 1.2) < 1e-9);
  assert.equal(Math.round(e.estimateDay('2026-12-20')), 1200);
});

test('today never estimates below what is already sold', () => {
  const h = history('2024-01-01', '2026-12-05', () => 1000);
  const e = createEstimator(h, '2026-12-06', 5000);
  assert.equal(Math.round(e.estimatePeriod(['2026-12-06']).estimate), 5000);
});

import { createRecentEstimator, combineEstimators } from '../vanzari/estimates.mjs';

test('new store uses its own recent weekday average', () => {
  const h = history('2026-10-16', '2026-12-05', (d) => (new Date(d + 'T12:00:00Z').getUTCDay() === 0 ? 500 : 200));
  const e = createRecentEstimator(h, '2026-12-06', 100);
  assert.equal(Math.round(e.estimateDay('2026-12-13')), 500); // Sunday
  assert.equal(Math.round(e.estimateDay('2026-12-08')), 200); // Tuesday
  assert.equal(Math.round(e.estimatePeriod(['2026-12-06']).estimate), 500);
});

test('combined estimate is the sum of the stores', () => {
  const a = createEstimator(
    history('2024-01-01', '2026-12-05', () => 1000),
    '2026-12-06',
    0
  );
  const b = createRecentEstimator(
    history('2026-10-16', '2026-12-05', () => 300),
    '2026-12-06',
    0
  );
  const c = combineEstimators([
    { store: 'A', est: a },
    { store: 'B', est: b },
  ]);
  assert.equal(Math.round(c.estimatePeriod(['2026-12-07']).estimate), 1300);
});
