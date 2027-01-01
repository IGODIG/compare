// Who is asking: dashboard password, staff PINs and the lock after 5 wrong tries from the same address.
import { ensureStructure, getSetting } from './core.js';
import { consultantNames, staffConfig } from './staff.js';

// Pay per past shift, computed here so the rates themselves are not published.

// Login protection: 5 wrong PINs or passwords from the same IP lock that IP
// for one hour. A correct login clears the counter.
export const LOGIN_MAX_FAILS = 5;

export const LOGIN_LOCK_MS = 60 * 60 * 1000;

export const ensureLoginTable = (db) =>
  ensureStructure(db, ['login_failures', 'login_pending'], () =>
    db.batch([
      db.prepare(
        'CREATE TABLE IF NOT EXISTS login_failures (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, first_at INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0)'
      ),
      // Attempts being checked right now, one row per different secret.
      db.prepare(
        'CREATE TABLE IF NOT EXISTS login_pending (key TEXT NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (key, hash))'
      ),
    ])
  );

// A check that never finished (the Worker stopped) is forgotten after this long.
const PENDING_MS = 60 * 1000;

export function loginKey(request, scope) {
  return scope + ':' + (request.headers.get('CF-Connecting-IP') || 'local');
}

// Requests whose IP had no wrong tries when the lock was checked: nothing to clear after a good login.
const noFailures = new WeakMap();

// The attempt each request is checking, until it is reported as failed or passed.
const pending = new WeakMap();

async function secretHash(env, secret) {
  const data = new TextEncoder().encode(`${secret}:${env.DASHBOARD_ACCESS_KEY || ''}`);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function releaseAttempt(env, request) {
  const a = pending.get(request);
  if (!a) return;
  pending.delete(request);
  await env.DB.prepare('DELETE FROM login_pending WHERE key = ? AND hash = ?').bind(a.key, a.hash).run();
}

// Counted before the secret is verified, so that requests sent all at once cannot pass the limit.
// The same secret sent many times (a page loading) counts once.
async function reserveAttempt(env, request, key, secret) {
  const now = Date.now(),
    hash = await secretHash(env, secret);
  await env.DB.prepare('DELETE FROM login_pending WHERE key = ? AND at < ?')
    .bind(key, now - PENDING_MS)
    .run();
  await env.DB.prepare('INSERT OR IGNORE INTO login_pending (key, hash, at) VALUES (?, ?, ?)')
    .bind(key, hash, now)
    .run();
  pending.set(request, { key, hash });
  const row = await env.DB.prepare(
    'SELECT (SELECT COUNT(*) FROM login_pending WHERE key = ?) + COALESCE((SELECT fails FROM login_failures WHERE key = ? AND first_at >= ?), 0) AS tries'
  )
    .bind(key, key, now - LOGIN_LOCK_MS)
    .first();
  if (Number(row.tries) <= LOGIN_MAX_FAILS) return true;
  await releaseAttempt(env, request);
  return false;
}

// Minutes the IP must wait, or 0 when this secret may be verified. After a 0,
// report the result with loginFailed, loginSucceeded or loginPassed.
export async function loginLockedMinutes(env, request, scope, secret) {
  if (!env.DB) return 0;
  await ensureLoginTable(env.DB);
  const key = loginKey(request, scope);
  const row = await env.DB.prepare('SELECT locked_until FROM login_failures WHERE key = ?').bind(key).first();
  if (!row) noFailures.set(request, scope);
  const left = Number(row?.locked_until || 0) - Date.now();
  if (left > 0) return Math.ceil(left / 60000);
  if (secret !== undefined && !(await reserveAttempt(env, request, key, secret))) return 1;
  return 0;
}

export async function loginFailed(env, request, scope) {
  if (!env.DB) return 0;
  await ensureLoginTable(env.DB);
  const now = Date.now(),
    old = now - LOGIN_LOCK_MS;
  // One statement, so that failures arriving together are all counted.
  const row = await env.DB.prepare(
    'INSERT INTO login_failures (key, fails, first_at, locked_until) VALUES (?, 1, ?, 0) ON CONFLICT(key) DO UPDATE SET fails = CASE WHEN first_at < ? THEN 1 ELSE fails + 1 END, first_at = CASE WHEN first_at < ? THEN excluded.first_at ELSE first_at END, locked_until = CASE WHEN first_at >= ? AND fails + 1 >= ? THEN ? ELSE 0 END RETURNING locked_until'
  )
    .bind(loginKey(request, scope), now, old, old, old, LOGIN_MAX_FAILS, now + LOGIN_LOCK_MS)
    .first();
  await releaseAttempt(env, request);
  return Number(row.locked_until) ? Math.ceil(LOGIN_LOCK_MS / 60000) : 0;
}

// A right secret that should not clear the wrong tries counted before it.
export async function loginPassed(env, request) {
  if (env.DB) await releaseAttempt(env, request);
}

export async function loginSucceeded(env, request, scope) {
  if (!env.DB) return;
  await releaseAttempt(env, request);
  if (noFailures.get(request) === scope) return;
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
  // "Auth" in the name makes Cloudflare hide the value in its logs. The old name is
  // still read for pages opened before the change.
  const pin = request.headers.get('X-Staff-Auth') || request.headers.get('X-Staff-Pin') || '';
  if (!pin.trim()) return {};
  const locked = await loginLockedMinutes(env, request, 'pin', pin.trim());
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
