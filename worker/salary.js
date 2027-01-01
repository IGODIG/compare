// Salaries: pay rules, the consultants' page (?action=salary) and the administrator's payroll (?action=payroll).
import { addDays, dateInZone, getSetting, json } from './core.js';
import { checkStaffPin, lockedMessage } from './auth.js';
import {
  adminRoles,
  consultantNames,
  normName,
  readSchedule,
  staffByName,
  staffConfig,
  staffNames,
  unpaid,
} from './staff.js';

// ---------- Public salary page ----------
// Pay per store: fixed amount for every day worked + a share of the month's
// sales. A day counts as worked when the store has at least one sale that
// day (CloudShop opens a shift with the first receipt; the API has no list
// of shifts). Daily levels are the sales thresholds shown as bonus steps.
export const SALARY_STORES = ['MAGNET 1', 'MAGNET 2'];

// The amounts live only in D1 (app_settings "salary_rules": { store: { daily, percent } }), never in the code.
// Without them the pay must not come out as zero, so the page says what is missing.
export async function salaryRules(db) {
  const saved = await getSetting(db, 'salary_rules', null);
  if (!SALARY_STORES.every((st) => saved?.[st]))
    throw Object.assign(new Error('Sumele pentru salarii lipsesc din baza de date.'), { show: true });
  return saved;
}

export const SALARY_LEVELS = [2000, 3000, 4000, 5000];

export const SALARY_LEVEL_BONUS = 25;

// lei per level reached in a day (level 3 = 75 lei)
// Bonus system is configurable from the dashboard (app_settings "salary_bonus").
export const BONUS_DEFAULT = { enabled: true, levels: SALARY_LEVELS, amount: SALARY_LEVEL_BONUS };

export async function bonusConfig(env) {
  const c = await getSetting(env.DB, 'salary_bonus', null).catch(() => null);
  const levels = Array.isArray(c?.levels)
    ? c.levels
        .map(Number)
        .filter((v) => v > 0)
        .sort((a, b) => a - b)
        .slice(0, 8)
    : BONUS_DEFAULT.levels;
  return {
    enabled: c?.enabled ?? BONUS_DEFAULT.enabled,
    levels: levels.length ? levels : BONUS_DEFAULT.levels,
    amount: Number(c?.amount ?? BONUS_DEFAULT.amount) || 0,
  };
}

// Everything needed to compute the pay: bonus levels and the amounts per store.
export async function payConfig(env) {
  const [bonus, rules] = await Promise.all([bonusConfig(env), salaryRules(env.DB)]);
  return { ...bonus, rules };
}

// Pay per store day, by who actually sold (the CloudShop account on the receipts).
// A shared till account (shared: true, e.g. the CONSULTANT account) is used by
// whoever stands there, so its days go to the person in the schedule for that store.
// Fixed + her percent of the store's day sales + level bonus (split if several).
export function dayPays(rows, staff, cfg, today, schedule = []) {
  const idx = staffByName(staff),
    days = new Map();
  const sched = new Map(schedule.map((e) => [e.date + '|' + e.store, e.code]));
  const byCode = new Map(staff.map((p) => [p.code, p]));
  for (const r of rows) {
    if (r.date > today) continue;
    const k = r.date + '|' + r.store;
    if (!days.has(k)) days.set(k, { date: r.date, store: r.store, net: 0, sellers: new Set() });
    const d = days.get(k);
    d.net += Number(r.net) || 0;
    let p = idx.get(normName(r.employee));
    if (p?.shared) {
      const planned = byCode.get(sched.get(k));
      if (planned) p = planned;
    }
    if (p && !unpaid(p) && Number(r.receipts) > 0) d.sellers.add(p.code);
  }
  const r2 = (v) => Math.round(v * 100) / 100,
    out = {};
  for (const [k, d] of days) {
    const rule = cfg.rules[d.store];
    if (!rule || !d.sellers.size) continue;
    const lvl = cfg.enabled ? cfg.levels.filter((v) => d.net >= v).length : 0,
      n = d.sellers.size;
    for (const code of d.sellers) {
      const p = staff.find((x) => x.code === code),
        pct = p?.percent ?? rule.percent;
      (out[code] ||= {})[k] = {
        bonus: r2((lvl * cfg.amount) / n),
        pay: r2((rule.daily + (d.net * pct) / 100 + lvl * cfg.amount) / n),
        shared: n > 1,
      };
    }
  }
  return out;
}

// Net sales and receipts per day, store and seller.
const sellerDays = async (db, from, to) =>
  (
    await db
      .prepare(
        "SELECT d.document_date AS date, COALESCE(st.name, '') AS store, COALESCE(d.employee_name, '') AS employee, " +
          'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, ' +
          'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts ' +
          'FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
          'WHERE d.document_date >= ? AND d.document_date <= ? GROUP BY d.document_date, d.store_id, d.employee_name ORDER BY d.document_date'
      )
      .bind(from, to)
      .all()
  ).results || [];

// Her previous month, with the same rules as this one: total, shifts and the best shift. null = she did not work.
async function previousMonth(env, staff, cfg, today, code) {
  const end = addDays(today.slice(0, 8) + '01', -1),
    month = end.slice(0, 7);
  const [schedule, days] = await Promise.all([
    readSchedule(env, month).catch(() => []),
    sellerDays(env.DB, month + '-01', end),
  ]);
  const pay = dayPays(days, staff, cfg, today, schedule)[code];
  const list = Object.entries(pay || {}).map(([k, v]) => ({ date: k.slice(0, 10), pay: v.pay }));
  if (!list.length) return null;
  const best = list.reduce((a, b) => (b.pay > a.pay ? b : a));
  return { month, shifts: list.length, total: Math.round(list.reduce((s, x) => s + x.pay, 0) * 100) / 100, best };
}

export async function handleSalary(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const today = dateInZone(new Date().toISOString());
  const from = today.slice(0, 8) + '01';
  // Next month's schedule, read-only for the consultants (no pay).
  const nm = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 7);
  const [pinCheck, schedule, nextSchedule, staff] = await Promise.all([
    checkStaffPin(env, request),
    readSchedule(env, today.slice(0, 7)).catch(() => []),
    readSchedule(env, nm).catch(() => []),
    staffConfig(env),
  ]);
  const base = {
    nextMonth: nm,
    nextSchedule,
    month: today.slice(0, 7),
    today,
    staff: { ...consultantNames(staff) },
    roles: adminRoles(staff),
    schedule,
  };
  // Each consultant sees only her own pay, after her own password.
  const code = pinCheck.code;
  if (!code)
    return json({
      ...base,
      // Before the PIN only the closed days, for the opening hours: no names and no schedule.
      staff: {},
      roles: {},
      schedule: schedule.filter((e) => e.code === 'X'),
      nextSchedule: nextSchedule.filter((e) => e.code === 'X'),
      locked: true,
      pinError: pinCheck.locked ? lockedMessage(pinCheck.locked) : pinCheck.error || '',
    });
  const cfg = await payConfig(env);
  const [sellerRows, updated, lastMonth] = await Promise.all([
    sellerDays(env.DB, from, today),
    env.DB.prepare('SELECT MAX(synced_at) AS at FROM sales_documents WHERE document_date = ?')
      .bind(today)
      .first()
      .catch(() => null),
    previousMonth(env, staff, cfg, today, code).catch(() => null),
  ]);
  // Store day totals (all sellers together).
  const totals = new Map();
  for (const r of sellerRows) {
    const k = r.date + '|' + r.store,
      t = totals.get(k) || { date: r.date, store: r.store, net: 0, receipts: 0 };
    t.net += Number(r.net) || 0;
    t.receipts += Number(r.receipts) || 0;
    totals.set(k, t);
  }
  const rows = { results: [...totals.values()] };
  const stores = SALARY_STORES.map((name) => {
    const days = (rows.results || [])
      .filter((r) => r.store === name)
      .map((r) => ({
        date: r.date,
        net: Number(r.net) || 0,
        worked: Number(r.receipts) > 0,
      }));
    const monthNet = days.reduce((s, d) => s + d.net, 0);
    const daysWorked = days.filter((d) => d.worked).length;
    return {
      store: name,
      days,
      monthNet,
      daysWorked,
    };
  });
  // Her days = days she actually sold (CloudShop) + her planned shifts from the schedule.
  const pay = dayPays(sellerRows, staff, cfg, today, schedule)[code] || {};
  const mine = new Set([
    ...Object.keys(pay),
    ...schedule.filter((e) => e.code === code).map((e) => e.date + '|' + e.store),
  ]);
  const myStores = stores.map((st) => ({
    store: st.store,
    days: st.days.filter((d) => mine.has(d.date + '|' + st.store)),
  }));
  return json({
    ...base,
    me: code,
    worked: Object.keys(pay),
    levels: cfg.levels,
    levelBonus: cfg.enabled ? cfg.amount : 0,
    bonusEnabled: cfg.enabled,
    pay,
    updatedAt: updated?.at || null,
    lastMonth,
    stores: myStores,
  });
}

// Protected payroll: per store and day, who sold (pontaj) with first/last receipt
// time, so the owner can calculate salaries for any month.
export async function handlePayroll(url, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const today = dateInZone(new Date().toISOString());
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '')
    ? url.searchParams.get('month')
    : today.slice(0, 7);
  const from = month + '-01',
    to = month + '-31';
  const rows = await env.DB.prepare(
    "SELECT d.document_date AS date, COALESCE(st.name, '') AS store, COALESCE(d.employee_name, '') AS employee, " +
      'ROUND(SUM(CASE WHEN d.is_return = 1 THEN -d.total ELSE d.total END), 2) AS net, ' +
      'SUM(CASE WHEN d.is_return = 1 THEN 0 ELSE 1 END) AS receipts, MIN(d.document_time) AS first, MAX(d.document_time) AS last ' +
      'FROM sales_documents d LEFT JOIN stores st ON st.store_id = d.store_id ' +
      'WHERE d.document_date >= ? AND d.document_date <= ? GROUP BY d.document_date, d.store_id, d.employee_name ORDER BY d.document_date'
  )
    .bind(from, to)
    .all();
  const schedule = await readSchedule(env, month).catch(() => []);
  const cfg = await payConfig(env);
  const staff = await staffConfig(env);
  return json({
    month,
    today,
    rules: cfg.rules,
    levels: cfg.levels,
    levelBonus: cfg.enabled ? cfg.amount : 0,
    bonusEnabled: cfg.enabled,
    staff: staffNames(staff),
    staffList: staff,
    roles: adminRoles(staff),
    schedule,
    rows: rows.results || [],
  });
}
