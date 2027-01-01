// The team: names, letters, roles and the work schedule.
import { ensureStructure, getSetting } from './core.js';

// Staff: one entry per person, linked to the CloudShop seller account that is
// on every receipt (name + aliases, e.g. an old "CONSULTANT" account).
// code = letter in the schedule; percent = her share of the store's day sales;
// role admin = never paid as a consultant. Editable in Setări (app_settings "staff").
export const unpaid = (p) => p.role === 'admin' || p.role === 'extra';

export const normName = (s) =>
  String(s || '')
    .trim()
    .toUpperCase();

// The staff list follows CloudShop: every seller account seen on receipts in the
// last 120 days is a consultant automatically (store percent, own letter).
// Saved settings only add what CloudShop does not know: percent, level, admin, old names.
export async function staffConfig(env) {
  // An error must not look like "no staff saved": it would give other letters and roles.
  const [saved, sellers] = await Promise.all([
    getSetting(env.DB, 'staff', null),
    env.DB.prepare(
      "SELECT employee_name AS name, MAX(document_date) AS last FROM sales_documents WHERE document_date >= ? AND employee_name IS NOT NULL AND employee_name <> '' AND employee_name <> '—' GROUP BY employee_name ORDER BY last DESC"
    )
      .bind(new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10))
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
  ]);
  const staff = (Array.isArray(saved) ? saved : []).map((p) => ({ ...p }));
  if (!staff.some((p) => p.code === 'I'))
    staff.push({ code: 'I', name: 'OPȚIONAL', percent: 0, level: '', role: 'extra', aliases: [] });
  const known = staffByName(staff),
    used = new Set(staff.map((p) => p.code).concat('X'));
  for (const s of sellers) {
    const name = normName(s.name);
    if (known.has(name)) continue;
    const code = [...name.replace(/[^A-Z]/g, ''), ...'ABCDEFGHIJKLMNOPQRSTUVWYZ'].find((c) => !used.has(c));
    if (!code) continue;
    used.add(code);
    const p = { code, name, percent: null, level: '', role: 'consultant', aliases: [], auto: true };
    staff.push(p);
    known.set(name, p);
  }
  return staff;
}

export function staffByName(staff) {
  const m = new Map();
  for (const p of staff) for (const n of [p.name, ...(p.aliases || [])]) if (n) m.set(normName(n), p);
  return m;
}

export const staffNames = (staff) => Object.fromEntries(staff.map((p) => [p.code, p.name]));

export const consultantNames = (staff) =>
  Object.fromEntries(staff.filter((p) => !unpaid(p)).map((p) => [p.code, p.name]));

export const adminRoles = (staff) =>
  Object.fromEntries(staff.filter(unpaid).map((p) => [p.code, p.role === 'admin' ? 'Admin' : 'Opțional']));

// Work schedule (grafic): one consultant code per store and day, or "X" = closed.
export const ensureSchedule = (env) =>
  ensureStructure(env.DB, ['work_schedule'], () =>
    env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS work_schedule (date TEXT NOT NULL, store TEXT NOT NULL, code TEXT NOT NULL, ' +
        'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (date, store))'
    ).run()
  );

export async function readSchedule(env, month) {
  await ensureSchedule(env);
  const r = await env.DB.prepare(
    'SELECT date, store, code FROM work_schedule WHERE date >= ? AND date <= ? ORDER BY date'
  )
    .bind(month + '-01', month + '-31')
    .all();
  return r.results || [];
}
