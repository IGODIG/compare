// Who is asking: dashboard password, staff PINs and the lock after 5 wrong tries from the same address.
import { ensureStructure, getSetting } from './core.js';
import { consultantNames, staffConfig } from './staff.js';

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

export async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const u = new Uint8Array(x),
    v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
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
