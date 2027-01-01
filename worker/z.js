// Rapoarte Z: consultant entry (PIN), admin overview and corrections, Telegram summary and milestone alerts.
import {
  addDays,
  bar,
  dateInZone,
  ensureStructure,
  escHtml,
  getSetting,
  json,
  money,
  setSetting,
  telegram,
  validDate,
} from './core.js';
import { checkStaffPin, lockedMessage } from './auth.js';
import { readSchedule, staffConfig } from './staff.js';

// ---------- Rapoarte Z ----------
// One row per Z report (store + Z number), entered daily by the consultant or corrected by the admin.
// Consultant: PIN (X-Staff-Auth), adds today's report, sees the current month of the chosen store.
// Admin: dashboard password (X-Dashboard-Key), sees everything, corrects rows (history kept by trigger).
export const Z_STORES = { M1: 'MAGNET 1', M2: 'MAGNET 2' };

export const ensureZTables = (db) =>
  ensureStructure(
    db,
    ['z_reports', 'z_reports_history', 'ux_z_reports_store_number', 'ix_z_reports_date', 'trg_z_reports_history'],
    () => createZTables(db)
  );
async function createZTables(db) {
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS z_reports (report_id TEXT PRIMARY KEY, store_id TEXT NOT NULL, report_number INTEGER, report_date TEXT NOT NULL, consultant_name TEXT NOT NULL DEFAULT 'DE VERIFICAT', role TEXT NOT NULL DEFAULT 'CONSULTANT' CHECK (role IN ('ADMIN','CONSULTANT','REVIEW')), amount REAL NOT NULL CHECK (amount >= 0), source_file TEXT NOT NULL, source_page INTEGER, source_row INTEGER, verification_status TEXT NOT NULL DEFAULT 'verified' CHECK (verification_status IN ('verified','needs_review')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by TEXT NOT NULL DEFAULT 'import', updated_at TEXT, signed_by TEXT, person_source TEXT, note TEXT, cumulative_register INTEGER, locked_manual INTEGER NOT NULL DEFAULT 0)"
    ),
    db.prepare(
      'CREATE TABLE IF NOT EXISTS z_reports_history (id INTEGER PRIMARY KEY AUTOINCREMENT, report_id TEXT NOT NULL, changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, changed_by TEXT, old_json TEXT, new_json TEXT)'
    ),
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS ux_z_reports_store_number ON z_reports(store_id, report_number)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_z_reports_date ON z_reports(store_id, report_date)'),
    db.prepare(
      "CREATE TRIGGER IF NOT EXISTS trg_z_reports_history AFTER UPDATE ON z_reports BEGIN INSERT INTO z_reports_history (report_id, changed_by, old_json, new_json) VALUES (OLD.report_id, NEW.created_by, json_object('report_date',OLD.report_date,'report_number',OLD.report_number,'amount',OLD.amount,'consultant_name',OLD.consultant_name,'role',OLD.role,'verification_status',OLD.verification_status,'note',OLD.note), json_object('report_date',NEW.report_date,'report_number',NEW.report_number,'amount',NEW.amount,'consultant_name',NEW.consultant_name,'role',NEW.role,'verification_status',NEW.verification_status,'note',NEW.note)); END"
    ),
  ]);
}

export async function zStoreIds(db) {
  const rows = await db
    .prepare('SELECT store_id, name FROM stores WHERE name IN (?, ?)')
    .bind(Z_STORES.M1, Z_STORES.M2)
    .all()
    .then((r) => r.results || []);
  const out = {};
  for (const [k, name] of Object.entries(Z_STORES)) {
    const row = rows.find((r) => r.name === name);
    if (row) out[k] = row.store_id;
  }
  return out;
}

export const Z_COLS =
  'z.report_id, z.store_id, s.name AS store, z.report_number, z.report_date, z.consultant_name, z.role, z.amount, z.source_file, z.source_page, z.source_row, z.verification_status, z.signed_by, z.note, z.created_by, z.updated_at';

export function zText(v, max) {
  return String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function zAmount(v) {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 1000000 ? Math.round(n * 100) / 100 : null;
}

export function zNumber(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 1000000 ? n : null;
}

export async function zHistoryRow(db, reportId, by, oldRow, newRow) {
  const pick = (r) =>
    r
      ? JSON.stringify({
          report_date: r.report_date,
          report_number: r.report_number,
          amount: r.amount,
          consultant_name: r.consultant_name,
          role: r.role,
          verification_status: r.verification_status,
          note: r.note ?? null,
        })
      : null;
  await db
    .prepare('INSERT INTO z_reports_history (report_id, changed_by, old_json, new_json) VALUES (?, ?, ?, ?)')
    .bind(reportId, by, pick(oldRow), pick(newRow))
    .run();
}

// Consultant side (PIN).
// The stores a person enters Z reports for (Setări → Consultanți). Nothing chosen = all stores.
export const zStoresOf = (person) => {
  const own = Object.entries(Z_STORES).filter(([k]) => person?.stores?.includes(k));
  return own.length ? Object.fromEntries(own) : Z_STORES;
};

export async function handleZConsultant(request, url, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  await ensureZTables(env.DB);
  const pinCheck = await checkStaffPin(env, request);
  if (!pinCheck.code)
    return json(
      { locked: true, pinError: pinCheck.locked ? lockedMessage(pinCheck.locked) : pinCheck.error || '' },
      pinCheck.locked ? 429 : 401
    );
  const staff = await staffConfig(env);
  const me = staff.find((p) => p.code === pinCheck.code) || { code: pinCheck.code, name: pinCheck.code };
  const role = me.role === 'admin' ? 'ADMIN' : 'CONSULTANT';
  const today = dateInZone(Date.now());
  const from = addDays(today, -2); // consultant: today and the 2 days before
  const ids = await zStoreIds(env.DB);
  const allowed = zStoresOf(me);
  if (request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const key = b.store in Z_STORES ? b.store : '';
    const storeId = ids[key];
    if (!storeId) return json({ error: 'Alege magazinul.' }, 400);
    if (!allowed[key]) return json({ error: `Nu introduci rapoarte pentru ${Z_STORES[key]}.` }, 403);
    if ((await zClosedStores(env, today)).includes(key))
      return json({ error: `${Z_STORES[key]} e închis azi. Nu e nevoie de Raport Z.` }, 400);
    const number = zNumber(b.number);
    if (!number) return json({ error: 'Scrie numărul raportului Z (doar cifre).' }, 400);
    const amount = zAmount(b.amount);
    if (amount == null) return json({ error: 'Scrie suma din raportul Z (coloana „total”).' }, 400);
    const exists = await env.DB.prepare(
      'SELECT report_date, amount FROM z_reports WHERE store_id = ? AND report_number = ?'
    )
      .bind(storeId, number)
      .first();
    if (exists)
      return json(
        {
          error: `Raportul Z nr. ${number} este deja salvat pentru ${Z_STORES[key]} (${exists.report_date}, ${exists.amount} lei).`,
        },
        409
      );
    const row = {
      report_id: `z-${key.toLowerCase()}-${String(number).padStart(4, '0')}`,
      report_date: today,
      report_number: number,
      amount,
      consultant_name: me.name,
      role,
      verification_status: 'verified',
    };
    await env.DB.prepare(
      "INSERT INTO z_reports (report_id, store_id, report_number, report_date, consultant_name, role, amount, source_file, verification_status, created_by, updated_at, person_source) VALUES (?, ?, ?, ?, ?, ?, ?, 'introdus în pagină', 'verified', ?, CURRENT_TIMESTAMP, 'logare PIN')"
    )
      .bind(row.report_id, storeId, number, today, me.name, role, amount, 'consultant:' + me.code)
      .run();
    await zHistoryRow(env.DB, row.report_id, 'consultant:' + me.code, null, row);
    await checkZMilestone(env).catch(() => {});
    return json({ ok: true, report: row });
  }
  // Another store than hers is never answered: she gets her own.
  const asked = url.searchParams.get('store') || '';
  const key = asked && !Object.hasOwn(allowed, asked) ? Object.keys(allowed)[0] : asked;
  const reports = key
    ? await env.DB.prepare(
        `SELECT ${Z_COLS} FROM z_reports z LEFT JOIN stores s ON s.store_id = z.store_id WHERE z.store_id = ? AND z.report_date >= ? AND z.report_date <= ? ORDER BY z.report_date DESC, z.report_number DESC`
      )
        .bind(ids[key] || '', from, today)
        .all()
        .then((r) => r.results || [])
    : [];
  return json({
    me: { code: me.code, name: me.name, role },
    today,
    from,
    stores: allowed,
    store: key,
    reports,
    closed: (await zClosedStores(env, today)).includes(key),
  });
}

// Admin side (dashboard password, already checked by the caller).
export async function handleZAdmin(request, url, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  await ensureZTables(env.DB);
  const ids = await zStoreIds(env.DB);
  if (request.method === 'POST' && url.searchParams.get('telegram') === '1') return json(await sendZSummary(env));
  if (request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const id = zText(b.report_id, 40);
    const old = id ? await env.DB.prepare('SELECT * FROM z_reports WHERE report_id = ?').bind(id).first() : null;
    if (id && !old) return json({ error: 'Raportul nu mai există.' }, 404);
    const date = validDate(b.report_date) ? b.report_date : null;
    const number = zNumber(b.report_number);
    const amount = zAmount(b.amount);
    const name = zText(b.consultant_name, 60).toUpperCase();
    const role = ['ADMIN', 'CONSULTANT', 'REVIEW'].includes(b.role) ? b.role : 'CONSULTANT';
    const status = b.verification_status === 'needs_review' ? 'needs_review' : 'verified';
    const note = zText(b.note, 300) || null;
    if (!date || !number || amount == null || !name)
      return json({ error: 'Completează data, numărul Z, suma și persoana.' }, 400);
    if (old) {
      const clash = await env.DB.prepare(
        'SELECT report_id FROM z_reports WHERE store_id = ? AND report_number = ? AND report_id <> ?'
      )
        .bind(old.store_id, number, id)
        .first();
      if (clash) return json({ error: `Numărul Z ${number} există deja în acest magazin.` }, 409);
      await env.DB.prepare(
        "UPDATE z_reports SET report_date = ?, report_number = ?, amount = ?, consultant_name = ?, role = ?, verification_status = ?, note = ?, locked_manual = 1, created_by = 'admin', updated_at = CURRENT_TIMESTAMP WHERE report_id = ?"
      )
        .bind(date, number, amount, name, role, status, note, id)
        .run();
      await checkZMilestone(env).catch(() => {});
      return json({ ok: true });
    }
    const key = b.store in Z_STORES ? b.store : '';
    if (!ids[key]) return json({ error: 'Alege magazinul.' }, 400);
    const exists = await env.DB.prepare('SELECT 1 FROM z_reports WHERE store_id = ? AND report_number = ?')
      .bind(ids[key], number)
      .first();
    if (exists) return json({ error: `Numărul Z ${number} există deja în acest magazin.` }, 409);
    const rid = `z-${key.toLowerCase()}-${String(number).padStart(4, '0')}`;
    await env.DB.prepare(
      "INSERT INTO z_reports (report_id, store_id, report_number, report_date, consultant_name, role, amount, source_file, verification_status, note, created_by, updated_at, locked_manual) VALUES (?, ?, ?, ?, ?, ?, ?, 'introdus de admin', ?, ?, 'admin', CURRENT_TIMESTAMP, 1)"
    )
      .bind(rid, ids[key], number, date, name, role, amount, status, note)
      .run();
    await zHistoryRow(env.DB, rid, 'admin', null, {
      report_date: date,
      report_number: number,
      amount,
      consultant_name: name,
      role,
      verification_status: status,
      note,
    });
    await checkZMilestone(env).catch(() => {});
    return json({ ok: true });
  }
  const today = dateInZone(Date.now());
  const from = validDate(url.searchParams.get('from')) ? url.searchParams.get('from') : addDays(today, -364);
  const to = validDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
  const reports = await env.DB.prepare(
    `SELECT ${Z_COLS} FROM z_reports z LEFT JOIN stores s ON s.store_id = z.store_id WHERE z.report_date >= ? AND z.report_date <= ? ORDER BY z.report_date, s.name, z.report_number`
  )
    .bind(from, to)
    .all()
    .then((r) => r.results || []);
  const id = url.searchParams.get('history');
  const history = id
    ? await env.DB.prepare(
        'SELECT changed_at, changed_by, old_json, new_json FROM z_reports_history WHERE report_id = ? ORDER BY id DESC LIMIT 50'
      )
        .bind(id)
        .all()
        .then((r) => r.results || [])
    : undefined;
  const storeKeys = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
  return json({ today, from, to, stores: Z_STORES, storeKeys, reports, history });
}

// Rapoarte Z in Telegram: last 365 days for both stores (+ today's reports).
// Added to the 20:00 daily summary; also sent on demand from the admin page
// and once by the minute cron when app_settings "z_telegram_now" is true.
export async function zSummaryText(env) {
  await ensureZTables(env.DB);
  const today = dateInZone(Date.now());
  const from = addDays(today, -364);
  const closed = (await zClosedStores(env, today)).map((k) => Z_STORES[k]);
  const rows = await env.DB.prepare(
    "SELECT COALESCE(s.name, '—') AS store, COUNT(*) AS n, SUM(z.amount) AS total, COUNT(DISTINCT z.report_date) AS days, " +
      'SUM(CASE WHEN z.report_date = ? THEN z.amount ELSE 0 END) AS today_total, SUM(CASE WHEN z.report_date = ? THEN 1 ELSE 0 END) AS today_n ' +
      'FROM z_reports z LEFT JOIN stores s ON s.store_id = z.store_id WHERE z.report_date >= ? AND z.report_date <= ? GROUP BY s.name ORDER BY s.name'
  )
    .bind(today, today, from, today)
    .all()
    .then((r) => r.results || []);
  const total = rows.reduce((a, r) => a + Number(r.total || 0), 0);
  const n = rows.reduce((a, r) => a + Number(r.n || 0), 0);
  const fmt = (d) => d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4);
  return [
    '🧾 <b>Rapoarte Z · ultimele 365 de zile</b>',
    `<i>${fmt(from)} – ${fmt(today)}</i>`,
    '',
    ...rows.map(
      (r) =>
        `🏬 <b>${escHtml(r.store)}</b>: ${money(r.total)} · ${r.n} rapoarte · media ${money(Number(r.total) / Math.max(1, Number(r.days)))}/zi` +
        (Number(r.today_n)
          ? `\n   azi: ${money(r.today_total)}`
          : closed.includes(r.store)
            ? '\n   azi: închis'
            : '\n   azi: raportul Z nu e încă introdus')
    ),
    '',
    `💰 <b>Total ambele magazine: ${money(total)}</b> (${n} rapoarte Z)`,
  ].join('\n');
}

// Short Z block for the 20:00 message: 365-day total against the fiscal ceiling, and the stores
// whose Z report for today is still missing.
export const Z_CEILING = 1500000;
export async function zShortText(env) {
  await ensureZTables(env.DB);
  const today = dateInZone(Date.now());
  const from = addDays(today, -364);
  const total = await env.DB.prepare(
    'SELECT SUM(amount) AS t FROM z_reports WHERE report_date >= ? AND report_date <= ?'
  )
    .bind(from, today)
    .first()
    .then((r) => Number(r?.t || 0));
  const missing = await zMissingStores(env, today);
  const pctZ = Math.round((total / Z_CEILING) * 100);
  // green while far from the ceiling, yellow from 70%, red from 90%
  const tone = pctZ >= 90 ? '🟥' : pctZ >= 70 ? '🟨' : '🟩';
  return [
    `🧾 <b>Z pe 365 zile</b> · ${pctZ}% din plafon`,
    `${bar(total, Z_CEILING, tone)}`,
    `${money(total)} din ${money(Z_CEILING)}`,
    missing.length
      ? '⚠️ Lipsește Z azi: <b>' + missing.map(escHtml).join(', ') + '</b>'
      : '✅ Z introdus azi la toate magazinele',
  ].join('\n');
}

export async function sendZSummary(env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return { sent: 0, error: 'Telegram nu este configurat.' };
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  if (!chats.length) return { sent: 0, error: 'Niciun chat Telegram legat.' };
  const text = await zSummaryText(env);
  let sent = 0;
  for (const c of chats) {
    try {
      await telegram(env, 'sendMessage', { chat_id: c.id, text, parse_mode: 'HTML', disable_web_page_preview: true });
      sent++;
    } catch (_) {
      /* one chat failing must not stop the others */
    }
  }
  return { sent };
}

// 21:00 reminder: if a store has no Z report for today, tell the Telegram chats once a day.
// The day already handled is kept in app_settings "z_reminder_date".
export const Z_PAGE = 'https://magnet-compare.igdigori.workers.dev/rapoarte-z/';
// Nobody works on these days (month-day), every year, even if the schedule of the month is not ready.
const DAYS_OFF = ['01-01', '01-07'];

// Stores closed on a day: marked „închis” in the schedule or a day off. A store that sold something was open.
export async function zClosedStores(env, date) {
  const [schedule, sold] = await Promise.all([
    readSchedule(env, date.slice(0, 7)),
    env.DB.prepare(
      'SELECT DISTINCT s.name AS name FROM sales_documents d JOIN stores s ON s.store_id = d.store_id WHERE d.document_date = ?'
    )
      .bind(date)
      .all(),
  ]);
  const open = new Set((sold.results || []).map((r) => r.name));
  const off = new Set(schedule.filter((e) => e.date === date && e.code === 'X').map((e) => e.store));
  return Object.keys(Z_STORES).filter(
    (k) => !open.has(Z_STORES[k]) && (DAYS_OFF.includes(date.slice(5)) || off.has(Z_STORES[k]))
  );
}
export async function zMissingStores(env, today) {
  await ensureZTables(env.DB);
  const ids = await zStoreIds(env.DB);
  const closed = await zClosedStores(env, today);
  const missing = [];
  for (const [k, id] of Object.entries(ids)) {
    if (closed.includes(k)) continue;
    const row = await env.DB.prepare('SELECT 1 FROM z_reports WHERE store_id = ? AND report_date = ? LIMIT 1')
      .bind(id, today)
      .first();
    if (!row) missing.push(Z_STORES[k]);
  }
  return missing;
}
export async function sendZReminder(env, today) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return { sent: 0 };
  if ((await getSetting(env.DB, 'z_reminder_date', '')) === today) return { sent: 0, already: true };
  await setSetting(env.DB, 'z_reminder_date', today);
  const missing = await zMissingStores(env, today);
  if (!missing.length) return { sent: 0, missing };
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  const day = today.slice(8, 10) + '.' + today.slice(5, 7);
  const text = [
    `⏰ <b>Raportul Z de azi (${day}) nu e introdus</b>`,
    ...missing.map((m) => '• ' + escHtml(m)),
    '',
    `Introduceți-l aici: <a href="${Z_PAGE}">Raport Z</a>`,
  ].join('\n');
  let sent = 0;
  for (const c of chats) {
    try {
      await telegram(env, 'sendMessage', { chat_id: c.id, text, parse_mode: 'HTML', disable_web_page_preview: true });
      sent++;
    } catch (_) {
      /* one chat failing must not stop the others */
    }
  }
  return { sent, missing };
}

// Milestone alerts: the 365-day Z total of both stores crossing 1.000.000 lei, then every +50.000 lei.
// The highest level already announced is kept in app_settings "z_alert_level"; if the rolling total
// drops below it, the level drops too (silently), so crossing it again sends a new alert.
export const Z_FIRST_MILESTONE = 1000000;

export const Z_STEP = 50000;

export const zMilestone = (total) =>
  total < Z_FIRST_MILESTONE ? 0 : Z_FIRST_MILESTONE + Math.floor((total - Z_FIRST_MILESTONE) / Z_STEP) * Z_STEP;

export async function checkZMilestone(env) {
  if (!env.DB) return null;
  await ensureZTables(env.DB);
  const today = dateInZone(Date.now());
  const from = addDays(today, -364);
  const row = await env.DB.prepare(
    'SELECT SUM(amount) AS total FROM z_reports WHERE report_date >= ? AND report_date <= ?'
  )
    .bind(from, today)
    .first();
  const total = Number(row?.total || 0);
  const level = zMilestone(total);
  const saved = Number(await getSetting(env.DB, 'z_alert_level', 0)) || 0;
  if (level === saved) return null;
  await setSetting(env.DB, 'z_alert_level', level);
  if (level < saved || !level || !env.TELEGRAM_BOT_TOKEN) return null;
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  const fmt = (d) => d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4);
  const text = [
    `🚀 <b>Prag atins: ${money(level)}</b>`,
    `Încasări după rapoarte Z, ambele magazine, ultimele 365 de zile (${fmt(from)} – ${fmt(today)}): <b>${money(total)}</b>.`,
    `Următorul prag: ${money(level + Z_STEP)}.`,
  ].join('\n');
  for (const c of chats)
    await telegram(env, 'sendMessage', { chat_id: c.id, text, parse_mode: 'HTML' }).catch(() => {});
  return level;
}
