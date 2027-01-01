// Shared basics: answers, dates, database structure, settings, Telegram calls, text and money formatting.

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
      'access-control-allow-headers': 'Accept, Content-Type, X-Dashboard-Key, X-Staff-Auth, X-Staff-Pin',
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

export function timeInZone(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ro-MD', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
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
