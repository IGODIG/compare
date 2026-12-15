// Estimates from past years: same date, same ISO week/weekday, same week,
// same month — scaled by the recent pace (last 8 weeks vs the same weeks in
// past years). Pure functions; dates are "YYYY-MM-DD" strings.

const DAY = 86400000;
const TREND_DAYS = 56;
const MAX_YEARS_BACK = 3;

export function addDays(iso, days) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isoWeek(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const year = d.getUTCFullYear();
  const jan1 = new Date(Date.UTC(year, 0, 1, 12));
  const week = Math.ceil(((d - jan1) / DAY + 1) / 7);
  return { year, week, weekday };
}

export function fromIsoWeek(year, week, weekday) {
  const jan4 = new Date(Date.UTC(year, 0, 4, 12));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + (week - 1) * 7);
  monday.setUTCDate(monday.getUTCDate() + weekday - 1);
  const iso = monday.toISOString().slice(0, 10);
  return isoWeek(iso).week === week ? iso : null;
}

function sameDate(iso, yearsBack) {
  const y = Number(iso.slice(0, 4)) - yearsBack;
  const candidate = y + iso.slice(4);
  return new Date(candidate + 'T12:00:00Z').toISOString().slice(0, 10) === candidate ? candidate : null;
}

function sameWeekday(iso, yearsBack) {
  const w = isoWeek(iso);
  return fromIsoWeek(w.year - yearsBack, w.week, w.weekday);
}

export function weekDates(iso) {
  const w = isoWeek(iso);
  return [1, 2, 3, 4, 5, 6, 7].map((d) => fromIsoWeek(w.year, w.week, d));
}

export function monthDates(iso) {
  const y = Number(iso.slice(0, 4)),
    m = Number(iso.slice(5, 7));
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${iso.slice(0, 7)}-${String(i + 1).padStart(2, '0')}`);
}

/**
 * Builds the estimator.
 * @param {Map<string, number>} netByDate  net sales per date (history before today)
 * @param {string} today
 * @param {number} todayNet  live net so far today
 */
export function createEstimator(netByDate, today, todayNet = 0) {
  const dates = [...netByDate.keys()].sort();
  const firstDate = dates[0] || today;
  const covered = (iso) => iso && iso >= firstDate && iso < today;
  const net = (iso) => (covered(iso) ? netByDate.get(iso) || 0 : null);

  // Pace: last 8 weeks vs the same 8 weeks one/two/three years ago (shifted by
  // 52 weeks so weekdays line up).
  const windowEnd = addDays(today, -1),
    windowStart = addDays(today, -TREND_DAYS);
  const sumRange = (from, to) => {
    let s = 0,
      n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const v = net(d);
      if (v != null) {
        s += v;
        n++;
      }
    }
    return n === TREND_DAYS ? s : null;
  };
  const current = sumRange(windowStart, windowEnd);
  const past = [];
  for (let k = 1; k <= MAX_YEARS_BACK; k++) {
    const v = sumRange(addDays(windowStart, -364 * k), addDays(windowEnd, -364 * k));
    if (v != null && v > 0) past.push(v);
  }
  const pastAvg = past.length ? past.reduce((a, b) => a + b, 0) / past.length : null;
  const trend = current != null && pastAvg ? Math.min(2, Math.max(0.5, current / pastAvg)) : 1;

  function dayBasis(iso) {
    const refs = [];
    for (let k = 1; k <= MAX_YEARS_BACK; k++) {
      const a = sameDate(iso, k),
        b = sameWeekday(iso, k);
      if (net(a) != null) refs.push({ kind: 'date', date: a, net: net(a) });
      if (net(b) != null && b !== a) refs.push({ kind: 'weekday', date: b, net: net(b) });
    }
    return refs;
  }

  function estimateDay(iso) {
    const refs = dayBasis(iso);
    if (!refs.length) return null;
    return (refs.reduce((s, r) => s + r.net, 0) / refs.length) * trend;
  }

  // Actual for past days, live for today, estimate for future days.
  function estimatePeriod(list) {
    let actual = 0,
      expected = 0,
      missing = 0;
    for (const d of list) {
      if (d < today) {
        const v = net(d);
        if (v != null) actual += v;
      } else if (d === today) {
        const e = estimateDay(d);
        actual += todayNet;
        expected += Math.max(0, (e ?? todayNet) - todayNet);
      } else {
        const e = estimateDay(d);
        if (e == null) missing++;
        else expected += e;
      }
    }
    return { actual, estimate: actual + expected, missing };
  }

  // Same period in past years (week by ISO week, month by calendar month).
  function pastWeeks(iso) {
    const w = isoWeek(iso),
      out = [];
    for (let k = 1; k <= MAX_YEARS_BACK; k++) {
      const days = [1, 2, 3, 4, 5, 6, 7].map((d) => fromIsoWeek(w.year - k, w.week, d)).filter(Boolean);
      if (days.length === 7 && days.every((d) => covered(d)))
        out.push({ year: w.year - k, net: days.reduce((s, d) => s + net(d), 0) });
    }
    return out;
  }
  function pastMonths(iso) {
    const out = [];
    for (let k = 1; k <= MAX_YEARS_BACK; k++) {
      const y = Number(iso.slice(0, 4)) - k,
        days = monthDates(`${y}${iso.slice(4, 7)}-01`);
      if (days.every((d) => covered(d))) out.push({ year: y, net: days.reduce((s, d) => s + net(d), 0) });
    }
    return out;
  }

  return {
    trend,
    trendKnown: current != null && pastAvg != null,
    dayBasis,
    estimateDay,
    estimatePeriod,
    pastWeeks,
    pastMonths,
    net,
    firstDate,
  };
}

/**
 * Estimator for a store without past-year history (e.g. a store opened this
 * year): each future day = average of the same weekday over the last 8 weeks
 * of that store, falling back to its average day.
 */
export function createRecentEstimator(netByDate, today, todayNet = 0) {
  const dates = [...netByDate.keys()].filter((d) => d < today).sort();
  const firstDate = dates[0] || today;
  const recent = dates.filter((d) => d >= addDays(today, -56));
  const mean = (list) => (list.length ? list.reduce((s, d) => s + (netByDate.get(d) || 0), 0) / list.length : null);
  const overall = mean(recent);
  const weekdayOf = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
  function estimateDay(iso) {
    const same = recent.filter((d) => weekdayOf(d) === weekdayOf(iso));
    return same.length >= 2 ? mean(same) : overall;
  }
  function estimatePeriod(list) {
    let actual = 0,
      expected = 0;
    for (const d of list) {
      if (d < today) {
        if (d >= firstDate) actual += netByDate.get(d) || 0;
      } else if (d === today) {
        const e = estimateDay(d);
        actual += todayNet;
        expected += Math.max(0, (e ?? todayNet) - todayNet);
      } else {
        const e = estimateDay(d);
        if (e != null) expected += e;
      }
    }
    return { actual, estimate: actual + expected, missing: 0 };
  }
  return { kind: 'recent', trend: null, firstDate, estimateDay, estimatePeriod };
}

/** Sum of several estimators (one per store). */
export function combineEstimators(parts) {
  return {
    parts,
    estimatePeriod(list) {
      return parts.reduce(
        (acc, p) => {
          const r = p.est.estimatePeriod(list);
          return {
            actual: acc.actual + r.actual,
            estimate: acc.estimate + r.estimate,
            missing: acc.missing + (r.missing || 0),
          };
        },
        { actual: 0, estimate: 0, missing: 0 }
      );
    },
  };
}
