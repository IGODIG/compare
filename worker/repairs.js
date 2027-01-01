// Repairs: tickets, encrypted unlock codes, staff PINs, payroll, SMS to clients.
import {
  SALARY_STORES,
  TIME_ZONE,
  addDays,
  adminRoles,
  checkStaffPin,
  consultantNames,
  dateInZone,
  dayPays,
  ensureSettings,
  getSetting,
  json,
  lockedMessage,
  payConfig,
  pinHash,
  readSchedule,
  setSetting,
  staffConfig,
  staffNames,
  ensureStructure,
} from './core.js';
// Client unlock codes (phone passwords) are stored encrypted with AES-GCM.
// The key comes from the REPAIR_SECRET Worker secret, or the dashboard key if that is not set.
// One key per secret (cached for the isolate).
const unlockKeys = new Map();

export function unlockKey(env) {
  const secret = env.REPAIR_SECRET || env.DASHBOARD_ACCESS_KEY || '';
  if (!unlockKeys.has(secret)) {
    unlockKeys.set(
      secret,
      crypto.subtle
        .digest('SHA-256', new TextEncoder().encode('magnet-unlock:' + secret))
        .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']))
    );
  }
  return unlockKeys.get(secret);
}

export const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

export const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function sealUnlock(env, value) {
  value = String(value || '');
  if (!value || value.startsWith('enc:v1:')) return value;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await unlockKey(env),
    new TextEncoder().encode(value)
  );
  return 'enc:v1:' + b64(iv) + ':' + b64(data);
}

export async function openUnlock(env, value) {
  value = String(value || '');
  if (!value.startsWith('enc:v1:')) return value;
  try {
    const [, , iv, data] = value.split(':');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await unlockKey(env), unb64(data));
    return new TextDecoder().decode(plain);
  } catch (_) {
    return '';
  }
}

// Statuses after which the phone is no longer in the shop: the unlock code is erased.
export const REPAIR_CLOSED = ['Predat', 'Anulat', 'Arhivat'];

export async function handleStaffPins(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const pins = await getSetting(env.DB, 'staff_pins', {}).catch(() => ({}));
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const code = String(b.code || ''),
      pin = String(b.pin || '').trim();
    if (!consultantNames(await staffConfig(env))[code]) return json({ error: 'Consultant necunoscut.' }, 400);
    if (b.remove) delete pins[code];
    else {
      if (!/^\d{4,8}$/.test(pin)) return json({ error: 'PIN-ul trebuie să aibă 4–8 cifre.' }, 400);
      for (const c of Object.keys(pins))
        if (c !== code && pins[c] === (await pinHash(env, c, pin)))
          return json({ error: 'PIN-ul e deja folosit de alt consultant.' }, 400);
      pins[code] = await pinHash(env, code, pin);
    }
    try {
      await setSetting(env.DB, 'staff_pins', pins);
    } catch (err) {
      return json({ error: 'Nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  const names = consultantNames(await staffConfig(env));
  return json({ staff: names, set: Object.fromEntries(Object.keys(names).map((c) => [c, !!pins[c]])) });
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

export const REPAIR_STATUSES = [
  'Primit',
  'În diagnosticare',
  'În așteptarea aprobării',
  'În reparație',
  'Gata',
  'Predat',
  'Anulat',
  'Arhivat',
];

export const REPAIR_FIELDS = [
  ['client_name', 'clientName'],
  ['client_phone', 'clientPhone'],
  ['brand', 'brand'],
  ['model', 'model'],
  ['imei', 'imei'],
  ['serial', 'serial'],
  ['unlock_code', 'unlockCode'],
  ['accessories', 'accessories'],
  ['condition_notes', 'condition'],
  ['issue', 'issue'],
  ['notes', 'notes'],
  ['price_estimate', 'priceEstimate'],
  ['status', 'status'],
];

export const ensureRepairTables = (db) =>
  ensureStructure(
    db,
    [
      'repair_tickets.notes',
      'repair_audit',
      'idx_repair_search_imei',
      'idx_repair_search_phone',
      'idx_repair_search_code',
      'idx_repair_audit_ticket',
    ],
    () => createRepairTables(db)
  );
async function createRepairTables(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS repair_tickets (' +
        'id TEXT PRIMARY KEY, ticket_code TEXT NOT NULL UNIQUE, client_name TEXT NOT NULL, client_phone TEXT NOT NULL, ' +
        "brand TEXT NOT NULL, model TEXT NOT NULL, imei TEXT NOT NULL, serial TEXT NOT NULL DEFAULT '', unlock_code TEXT NOT NULL DEFAULT '', " +
        "accessories TEXT NOT NULL DEFAULT '', condition_notes TEXT NOT NULL DEFAULT '', issue TEXT NOT NULL, price_estimate REAL NOT NULL DEFAULT 0, " +
        "status TEXT NOT NULL DEFAULT 'Primit', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        'created_by TEXT NOT NULL, updated_by TEXT NOT NULL, cancelled_at TEXT, archived_at TEXT)'
    )
    .run();
  // Added later: internal notes, only for the team (never in the client status page, SMS or print).
  const columns = await db.prepare("SELECT name FROM pragma_table_info('repair_tickets')").all();
  if (!(columns.results || []).some((c) => c.name === 'notes'))
    await db
      .prepare("ALTER TABLE repair_tickets ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
      .run()
      .catch((e) => {
        if (!/duplicate column/i.test(String(e?.message || e))) throw e; // another request was first
      });
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS repair_audit (' +
        "id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL, action TEXT NOT NULL, field_name TEXT NOT NULL DEFAULT '', " +
        "old_value TEXT NOT NULL DEFAULT '', new_value TEXT NOT NULL DEFAULT '', actor_code TEXT NOT NULL, actor_name TEXT NOT NULL, " +
        'created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_search_imei ON repair_tickets(imei)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_search_phone ON repair_tickets(client_phone)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_search_code ON repair_tickets(ticket_code)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_repair_audit_ticket ON repair_audit(ticket_id, created_at)').run();
}

// Next ticket number for the year, taken atomically from a counter in app_settings.
// The first time a year is used, the counter starts after the highest existing number.
export async function nextTicketNumber(db, year) {
  await ensureSettings(db);
  const row = await db
    .prepare(
      'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ' +
        '(SELECT COALESCE(MAX(CAST(substr(ticket_code, 10) AS INTEGER)), 0) + 1 FROM repair_tickets WHERE ticket_code LIKE ?), CURRENT_TIMESTAMP) ' +
        'ON CONFLICT(key) DO UPDATE SET value = CAST(app_settings.value AS INTEGER) + 1, updated_at = CURRENT_TIMESTAMP RETURNING value'
    )
    .bind('repair_seq_' + year, 'MAG-' + year + '-%')
    .first();
  return Number(row?.value || 1);
}

// Encrypt unlock codes saved before encryption existed, and erase them on closed tickets.
// Per database (one Worker isolate can serve several D1 bindings in tests).
const unlockCodesSealed = new WeakSet();

export async function sealPlainUnlockCodes(env) {
  if (unlockCodesSealed.has(env.DB)) return;
  await env.DB.prepare(
    "UPDATE repair_tickets SET unlock_code = '' WHERE unlock_code <> '' AND status IN ('Predat','Anulat','Arhivat')"
  ).run();
  const rows = await env.DB.prepare(
    "SELECT id, unlock_code FROM repair_tickets WHERE unlock_code <> '' AND unlock_code NOT LIKE 'enc:v1:%'"
  ).all();
  const stmts = [];
  for (const row of rows.results || [])
    stmts.push(
      env.DB.prepare('UPDATE repair_tickets SET unlock_code = ? WHERE id = ?').bind(
        await sealUnlock(env, row.unlock_code),
        row.id
      )
    );
  if (stmts.length) await env.DB.batch(stmts);
  await env.DB.prepare(
    "UPDATE repair_audit SET old_value = CASE WHEN old_value <> '' THEN '••••' ELSE '' END, new_value = CASE WHEN new_value <> '' THEN '••••' ELSE '' END WHERE field_name = 'unlockCode' AND (old_value NOT IN ('', '••••') OR new_value NOT IN ('', '••••'))"
  ).run();
  unlockCodesSealed.add(env.DB);
}

export function repairText(value, max = 500) {
  return String(value ?? '')
    .trim()
    .slice(0, max);
}

export async function repairRow(env, row) {
  return {
    id: row.id,
    ticketCode: row.ticket_code,
    clientName: row.client_name,
    clientPhone: row.client_phone,
    brand: row.brand,
    model: row.model,
    imei: row.imei,
    serial: row.serial || '',
    unlockCode: await openUnlock(env, row.unlock_code),
    accessories: row.accessories || '',
    condition: row.condition_notes || '',
    issue: row.issue,
    notes: row.notes || '',
    priceEstimate: Number(row.price_estimate || 0),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    cancelledAt: row.cancelled_at,
    archivedAt: row.archived_at,
  };
}

export async function repairActor(request, env) {
  const check = await checkStaffPin(env, request);
  if (check.locked) return { locked: check.locked };
  const code = check.code;
  if (!code) return null;
  const staff = await staffConfig(env);
  const person = staff.find((item) => item.code === code);
  return { code, name: person?.name || code };
}

// Phone numbers are compared by their last 8 digits, so 069123456, +37369123456
// and "069 123 456" all match the same client.
export const phoneDigits = (value) =>
  String(value || '')
    .replace(/\D/g, '')
    .slice(-8);

export async function repairTicketByPublicQuery(db, ticketCode, phone) {
  const wanted = phoneDigits(phone);
  if (wanted.length < 8) return null;
  const row = await db
    .prepare(
      'SELECT ticket_code, client_phone, brand, model, issue, price_estimate, status, updated_at FROM repair_tickets ' +
        "WHERE ticket_code = ? COLLATE NOCASE AND status <> 'Arhivat'"
    )
    .bind(ticketCode.trim().toUpperCase())
    .first();
  if (!row || phoneDigits(row.client_phone) !== wanted) return null;
  return {
    ticketCode: row.ticket_code,
    device: row.brand + ' ' + row.model,
    issue: row.issue,
    priceEstimate: Number(row.price_estimate || 0),
    status: row.status,
    updatedAt: row.updated_at,
  };
}

// ---- SMS to the repair client through sms.md (https://sms.md/en/developers) ----
// Secrets: SMS_MD_TOKEN (Settings → API on app.sms.md). Variable: SMS_MD_SENDER (approved sender name).

// Latin letters only, so one SMS holds 160 characters instead of 70.
export const SMS_RO = {
  ă: 'a',
  â: 'a',
  î: 'i',
  ș: 's',
  ş: 's',
  ț: 't',
  ţ: 't',
  Ă: 'A',
  Â: 'A',
  Î: 'I',
  Ș: 'S',
  Ş: 'S',
  Ț: 'T',
  Ţ: 'T',
};

export const smsPlain = (text) =>
  String(text || '')
    .replace(/[ăâîșşțţĂÂÎȘŞȚŢ]/g, (ch) => SMS_RO[ch])
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\r/g, '')
    .replace(/\t/g, ' ')
    .trim();

// One SMS (max 160 Latin characters), one fact per line. Same text as the pop-up preview in reparatii/app.mjs.
export function repairSmsLines({ name, device, code, status, price }) {
  const hi = 'Buna ziua' + (name ? ', ' + name : '') + '!';
  const tel = 'Tel: 069669900';
  const ticket = 'Nr. ticket: ' + code;
  const lines = {
    Primit: [hi, 'Am primit ' + device + ' in reparatie.', ticket, 'Va anuntam cand e gata.', tel],
    'În diagnosticare': [hi, device + ' este in diagnosticare.', ticket, 'Va anuntam pretul in curand.', tel],
    'În așteptarea aprobării': [
      hi,
      device + ': diagnosticul e gata.',
      price ? 'Pret reparatie: ' + price + ' lei.' : 'Va sunam pentru pret.',
      'Confirmati la 069669900.',
      ticket,
    ],
    'În reparație': [hi, device + ' este in reparatie.', ticket, 'Va anuntam cand e gata.', tel],
    Gata: [hi, device + ' e gata, il puteti ridica.', ticket, 'Va asteptam la MAGNET.', tel],
    Anulat: [hi, device + ': reparatia a fost anulata.', ticket, 'Va rugam sa ne contactati.', tel],
  }[status] || [hi, device + ': status ' + status + '.', ticket, tel];
  return ['MAGNET Orhei', ...lines].join('\n');
}

export function repairSmsText(row) {
  return smsPlain(
    repairSmsLines({
      name: String(row.client_name || '')
        .trim()
        .split(/\s+/)[0],
      device: (row.brand + ' ' + row.model).trim(),
      code: row.ticket_code,
      status: row.status,
      price: Number(row.price_estimate) || 0,
    })
  ).slice(0, 480);
}

export function smsNumber(value) {
  const d = String(value || '').replace(/\D/g, '');
  if (d.startsWith('373') && d.length === 11) return '+' + d;
  if (d.length === 9 && d.startsWith('0')) return '+373' + d.slice(1);
  if (d.length === 8) return '+373' + d;
  return '';
}

export async function sendRepairSms(env, row, customText = '') {
  if (!env.SMS_MD_TOKEN || !env.SMS_MD_SENDER)
    return { error: 'Trimiterea SMS nu este configurată încă.', notConfigured: true };
  const to = smsNumber(row.client_phone);
  if (!to) return { error: 'Numărul clientului nu pare un număr din Moldova.' };
  const text = customText ? smsPlain(customText).slice(0, 480) : repairSmsText(row);
  if (!text) return { error: 'Textul SMS-ului este gol.' };
  const response = await fetch('https://api.sms.md/v3/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Token': env.SMS_MD_TOKEN },
    body: JSON.stringify({ from: env.SMS_MD_SENDER, to, text }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status !== 'success') {
    const code = String(data.code || response.status);
    const why =
      {
        SCOPE_FORBIDDEN: 'tokenul nu are dreptul messages:send',
        VALIDATION_ERROR: 'numărul sau numele expeditorului nu e acceptat',
        UNAUTHORIZED: 'tokenul nu e valid',
      }[code] || (response.status === 401 ? 'tokenul nu e valid' : 'cod ' + code);
    return { error: 'sms.md n-a trimis mesajul: ' + why + '.', status: response.status };
  }
  return { ok: true, to, text, id: data.data?.id, cost: data.data?.cost };
}

export async function handleRepairs(request, url, env) {
  try {
    if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
    await ensureRepairTables(env.DB);
    const actor = await repairActor(request, env);
    if (actor?.locked) return json({ error: lockedMessage(actor.locked) }, 429);
    if (!actor) return json({ error: 'PIN de consultant lipsă sau incorect.' }, 401);
    await sealPlainUnlockCodes(env);

    if (request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch (_) {
        return json({ error: 'Date invalide.' }, 400);
      }
      const action = String(body.action || 'create');
      const now = new Date().toISOString();

      if (action === 'create') {
        const required = ['clientName', 'clientPhone', 'brand', 'model', 'imei', 'issue'];
        if (required.some((key) => !repairText(body[key])))
          return json({ error: 'Completează toate câmpurile obligatorii.' }, 400);
        const priceEstimate = Number(body.priceEstimate);
        if (!Number.isFinite(priceEstimate) || priceEstimate < 0 || priceEstimate > 100000000)
          return json({ error: 'Preț aproximativ invalid.' }, 400);
        const year = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric' }).format(new Date());
        const ticketCode = 'MAG-' + year + '-' + String(await nextTicketNumber(env.DB, year)).padStart(5, '0');
        const id = crypto.randomUUID();
        await env.DB.prepare(
          'INSERT INTO repair_tickets (id,ticket_code,client_name,client_phone,brand,model,imei,serial,unlock_code,accessories,condition_notes,issue,notes,price_estimate,status,created_at,updated_at,created_by,updated_by) ' +
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'Primit',?,?,?,?)"
        )
          .bind(
            id,
            ticketCode,
            repairText(body.clientName, 160),
            repairText(body.clientPhone, 40),
            repairText(body.brand, 80),
            repairText(body.model, 120),
            repairText(body.imei, 32),
            repairText(body.serial, 80),
            await sealUnlock(env, repairText(body.unlockCode, 120)),
            repairText(body.accessories, 300),
            repairText(body.condition, 500),
            repairText(body.issue, 1000),
            repairText(body.notes, 1000),
            priceEstimate,
            now,
            now,
            actor.code,
            actor.code
          )
          .run();
        await env.DB.prepare(
          'INSERT INTO repair_audit (ticket_id,action,actor_code,actor_name,created_at) VALUES (?,?,?,?,?)'
        )
          .bind(id, 'Ticket creat', actor.code, actor.name, now)
          .run();
        const row = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
        return json({ ticket: await repairRow(env, row) }, 201);
      }

      const id = repairText(body.id, 80);
      const current = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
      if (!current) return json({ error: 'Ticketul nu există.' }, 404);

      if (action === 'update') {
        const changes = [];
        for (const [column, key] of REPAIR_FIELDS) {
          if (body[key] === undefined) continue;
          const value =
            key === 'priceEstimate'
              ? Number(body[key])
              : repairText(body[key], key === 'issue' || key === 'notes' ? 1000 : 500);
          if (key === 'priceEstimate' && (!Number.isFinite(value) || value < 0))
            return json({ error: 'Preț aproximativ invalid.' }, 400);
          if (key === 'status' && !REPAIR_STATUSES.includes(value)) return json({ error: 'Statut invalid.' }, 400);
          const oldValue =
            key === 'unlockCode' ? await openUnlock(env, current[column]) : String(current[column] ?? '');
          if (oldValue !== String(value)) {
            if (key === 'unlockCode')
              changes.push({
                column,
                key,
                value: await sealUnlock(env, value),
                oldValue: oldValue ? '••••' : '',
                shown: value ? '••••' : '',
              });
            else changes.push({ column, key, value, oldValue });
          }
        }
        if (!changes.length) return json({ ticket: await repairRow(env, current), changed: 0 });
        const setters = changes.map((change) => change.column + ' = ?').concat(['updated_at = ?', 'updated_by = ?']);
        await env.DB.prepare('UPDATE repair_tickets SET ' + setters.join(', ') + ' WHERE id = ?')
          .bind(...changes.map((change) => change.value), now, actor.code, id)
          .run();
        await env.DB.batch(
          changes.map((change) =>
            env.DB.prepare(
              'INSERT INTO repair_audit (ticket_id,action,field_name,old_value,new_value,actor_code,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)'
            ).bind(
              id,
              'Câmp modificat',
              change.key,
              change.oldValue,
              String(change.shown ?? change.value),
              actor.code,
              actor.name,
              now
            )
          )
        );
        const row = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
        return json({ ticket: await repairRow(env, row), changed: changes.length });
      }

      if (action === 'status') {
        const status = repairText(body.status, 80);
        if (!REPAIR_STATUSES.includes(status)) return json({ error: 'Statut invalid.' }, 400);
        const timestampColumn = status === 'Anulat' ? 'cancelled_at' : status === 'Arhivat' ? 'archived_at' : '';
        const extra =
          (timestampColumn ? ', ' + timestampColumn + ' = ?' : '') +
          (REPAIR_CLOSED.includes(status) ? ", unlock_code = ''" : '');
        const binds = timestampColumn ? [status, now, actor.code, now] : [status, now, actor.code];
        await env.DB.prepare(
          'UPDATE repair_tickets SET status = ?, updated_at = ?, updated_by = ?' + extra + ' WHERE id = ?'
        )
          .bind(...binds, id)
          .run();
        await env.DB.prepare(
          'INSERT INTO repair_audit (ticket_id,action,field_name,old_value,new_value,actor_code,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)'
        )
          .bind(id, 'Statut schimbat', 'status', current.status, status, actor.code, actor.name, now)
          .run();
        const row = await env.DB.prepare('SELECT * FROM repair_tickets WHERE id = ?').bind(id).first();
        return json({ ticket: await repairRow(env, row) });
      }
      if (action === 'sms') {
        const recent = await env.DB.prepare(
          "SELECT created_at FROM repair_audit WHERE ticket_id = ? AND action = 'SMS trimis' ORDER BY created_at DESC LIMIT 1"
        )
          .bind(id)
          .first();
        if (recent && Date.now() - Date.parse(recent.created_at) < 60000)
          return json({ error: 'Un SMS a fost trimis acum mai puțin de un minut.' }, 429);
        const sent = await sendRepairSms(env, current, typeof body.text === 'string' ? body.text : '');
        if (!sent.ok)
          return json({ error: sent.error, notConfigured: !!sent.notConfigured }, sent.notConfigured ? 503 : 502);
        await env.DB.prepare(
          'INSERT INTO repair_audit (ticket_id,action,field_name,old_value,new_value,actor_code,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)'
        )
          .bind(id, 'SMS trimis', 'sms', sent.to, sent.text, actor.code, actor.name, now)
          .run();
        return json({ sent: true, to: sent.to, text: sent.text });
      }
      return json({ error: 'Acțiune necunoscută.' }, 400);
    }

    const action = url.searchParams.get('mode') || 'list';
    if (action === 'list') {
      const query = repairText(url.searchParams.get('q'), 120);
      const status = repairText(url.searchParams.get('status'), 80);
      const where = [];
      const binds = [];
      if (query) {
        where.push(
          '(ticket_code LIKE ? OR imei LIKE ? OR model LIKE ? OR brand LIKE ? OR client_phone LIKE ? OR client_name LIKE ?)'
        );
        binds.push(...Array(6).fill('%' + query + '%'));
      }
      if (status && REPAIR_STATUSES.includes(status)) {
        where.push('status = ?');
        binds.push(status);
      }
      const rows = await env.DB.prepare(
        'SELECT * FROM repair_tickets ' +
          (where.length ? 'WHERE ' + where.join(' AND ') : '') +
          ' ORDER BY updated_at DESC LIMIT 200'
      )
        .bind(...binds)
        .all();
      return json({
        tickets: await Promise.all((rows.results || []).map((row) => repairRow(env, row))),
        statuses: REPAIR_STATUSES,
        me: actor,
        sms: Boolean(env.SMS_MD_TOKEN && env.SMS_MD_SENDER),
      });
    }
    if (action === 'audit') {
      const id = repairText(url.searchParams.get('id'), 80);
      const rows = await env.DB.prepare(
        'SELECT action,field_name,old_value,new_value,actor_code,actor_name,created_at FROM repair_audit WHERE ticket_id = ? ORDER BY created_at DESC, id DESC'
      )
        .bind(id)
        .all();
      return json({ audit: rows.results || [] });
    }
    return json({ error: 'Acțiune necunoscută.' }, 400);
  } catch (error) {
    console.error('repairs request failed', error);
    return json({ error: 'Eroare internă Reparații: ' + String(error?.message || error).slice(0, 240) }, 500);
  }
}
