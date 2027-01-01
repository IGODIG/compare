// Shared helpers for every Worker module: HTTP JSON, dates, settings, Telegram, staff, schedule, login lock.
export const ALLOWED_ORIGIN = 'https://igodig.github.io';

export const TIME_ZONE = 'Europe/Chisinau';

export function json(data, status = 200, origin = ALLOWED_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'Accept, Content-Type, X-Dashboard-Key, X-Staff-Pin',
      vary: 'Origin',
    },
  });
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function addDays(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dateInZone(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day;
}

export function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// ---------- Telegram notifications ----------
// Chats that should receive sale notifications are kept in D1 (app_settings,
// key "telegram_chats"). Linking: the owner writes to the bot, then the
// dashboard calls ?action=telegram-link, which reads the bot's recent
// messages and stores those chats.
// ---------- database structure ----------
// One question per Worker start tells which tables, columns and indexes exist; the CREATE / ALTER
// statements run only when something is really missing (a new database or a new version).
// Kept per database: one isolate can serve several D1 bindings in tests.
const structures = new WeakMap();
function structure(db) {
  let s = structures.get(db);
  if (!s) {
    s = { ready: new Map(), objects: null };
    structures.set(db, s);
  }
  s.objects ||= db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger')")
    .all()
    .then((r) => new Map((r.results || []).map((o) => [o.name, o.sql || ''])))
    .catch((e) => {
      s.objects = null; // asked again next time
      throw e;
    });
  return s;
}
// needs: names of tables, indexes and triggers, or "table.column" for columns added later.
export function ensureStructure(db, needs, create) {
  const s = structure(db),
    key = needs[0];
  if (!s.ready.has(key))
    s.ready.set(
      key,
      s.objects
        .then((objects) => {
          const has = (need) => {
            const [table, column] = need.split('.');
            return objects.has(table) && (!column || new RegExp(`\\b${column}\\b`).test(objects.get(table)));
          };
          return needs.every(has) ? undefined : create();
        })
        .catch((e) => {
          s.ready.delete(key); // a failed attempt is repeated, not remembered
          throw e;
        })
    );
  return s.ready.get(key);
}

export const ensureSettings = (db) =>
  ensureStructure(db, ['app_settings'], () =>
    db
      .prepare(
        'CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
      )
      .run()
  );

export async function getSetting(db, key, fallback) {
  await ensureSettings(db);
  const row = await db.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first();
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch (_) {
    return fallback;
  }
}

export async function setSetting(db, key, value) {
  await ensureSettings(db);
  await db
    .prepare(
      'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP'
    )
    .bind(key, JSON.stringify(value))
    .run();
}

export async function telegram(env, method, body) {
  const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error('Telegram ' + method + ': ' + (data.description || res.status));
  return data.result;
}

export const escHtml = (v) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export const money = (v) =>
  Math.round(Number(v) || 0)
    .toLocaleString('ro-RO')
    .replace(/,/g, '.') + ' L';

// A 10-square progress bar for Telegram, e.g. 🟨🟨🟨🟨🟨⬜⬜⬜⬜⬜. `tone` picks the colour square.
export const bar = (part, whole, tone = '🟨') => {
  const n = whole > 0 ? Math.max(0, Math.min(10, Math.round((part / whole) * 10))) : 0;
  return tone.repeat(n) + '⬜'.repeat(10 - n);
};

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

// Pay per past shift, computed here so the rates themselves are not published.

// Login protection: 5 wrong PINs or passwords from the same IP lock that IP
// for one hour. A correct login clears the counter.
export const LOGIN_MAX_FAILS = 5;

export const LOGIN_LOCK_MS = 60 * 60 * 1000;

export const ensureLoginTable = (db) =>
  ensureStructure(db, ['login_failures'], () =>
    db
      .prepare(
        'CREATE TABLE IF NOT EXISTS login_failures (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, first_at INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0)'
      )
      .run()
  );

export function loginKey(request, scope) {
  return scope + ':' + (request.headers.get('CF-Connecting-IP') || 'local');
}

// Requests whose IP had no wrong tries when the lock was checked: nothing to clear after a good login.
const noFailures = new WeakMap();

// Minutes left on a lock, or 0 when the IP may try again.
export async function loginLockedMinutes(env, request, scope) {
  if (!env.DB) return 0;
  await ensureLoginTable(env.DB);
  const row = await env.DB.prepare('SELECT locked_until FROM login_failures WHERE key = ?')
    .bind(loginKey(request, scope))
    .first();
  if (!row) noFailures.set(request, scope);
  const left = Number(row?.locked_until || 0) - Date.now();
  return left > 0 ? Math.ceil(left / 60000) : 0;
}

export async function loginFailed(env, request, scope) {
  if (!env.DB) return 0;
  await ensureLoginTable(env.DB);
  const now = Date.now(),
    key = loginKey(request, scope);
  const row = await env.DB.prepare('SELECT fails, first_at FROM login_failures WHERE key = ?').bind(key).first();
  const fresh = !row || now - Number(row.first_at) > LOGIN_LOCK_MS;
  const fails = fresh ? 1 : Number(row.fails) + 1;
  const lockedUntil = fails >= LOGIN_MAX_FAILS ? now + LOGIN_LOCK_MS : 0;
  await env.DB.prepare(
    'INSERT INTO login_failures (key, fails, first_at, locked_until) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET fails=excluded.fails, first_at=excluded.first_at, locked_until=excluded.locked_until'
  )
    .bind(key, fails, fresh ? now : Number(row.first_at), lockedUntil)
    .run();
  return lockedUntil ? Math.ceil(LOGIN_LOCK_MS / 60000) : 0;
}

export async function loginSucceeded(env, request, scope) {
  if (!env.DB || noFailures.get(request) === scope) return;
  await ensureLoginTable(env.DB);
  await env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(loginKey(request, scope)).run();
}

export function lockedMessage(minutes) {
  return 'Prea multe încercări greșite. Încearcă din nou peste ' + minutes + (minutes === 1 ? ' minut.' : ' minute.');
}

// PIN check with the lock applied. Returns { code } on success, { locked: minutes } when
// blocked, { error } for a wrong PIN, or {} when no PIN was sent.
export async function checkStaffPin(env, request) {
  const pin = request.headers.get('X-Staff-Pin') || '';
  if (!pin.trim()) return {};
  const locked = await loginLockedMinutes(env, request, 'pin');
  if (locked) return { locked };
  const code = await staffFromPin(env, pin);
  if (code) {
    await loginSucceeded(env, request, 'pin');
    return { code };
  }
  const lockedNow = await loginFailed(env, request, 'pin');
  return lockedNow ? { locked: lockedNow } : { error: 'PIN greșit.' };
}

// Consultant passwords: stored hashed in app_settings "staff_pins" as { code: hash }.
export async function pinHash(env, code, pin) {
  const data = new TextEncoder().encode(`${code}:${pin}:${env.DASHBOARD_ACCESS_KEY || ''}`);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function staffFromPin(env, pin) {
  pin = String(pin || '').trim();
  if (!pin) return null;
  const [pins, staff] = await Promise.all([getSetting(env.DB, 'staff_pins', {}).catch(() => ({})), staffConfig(env)]);
  for (const code of Object.keys(consultantNames(staff)))
    if (pins[code] && pins[code] === (await pinHash(env, code, pin))) return code;
  return null;
}
