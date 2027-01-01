// Taxes and expenses: obligations, payroll taxes, Telegram reminders.
import {
  addDays,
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
import { staffConfig } from './staff.js';

// ---------- Taxes / expenses ----------
// Stored in the existing D1 database; no separate service or database is used.
export const ensureTaxTables = (db) =>
  ensureStructure(
    db,
    [
      'tax_obligations',
      ...['fiscal_period', 'document_ref', 'submit_due_date', 'payment_due_date'].map((c) => 'tax_obligations.' + c),
      'tax_payroll.personal_exemption',
      'idx_tax_obligations_due',
      'idx_tax_obligations_submit_due',
      'idx_tax_obligations_payment_due',
    ],
    () => createTaxTables(db)
  );
async function createTaxTables(db) {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS tax_obligations (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'once', fiscal_period TEXT NOT NULL DEFAULT '', due_date TEXT NOT NULL, submit_due_date TEXT NOT NULL DEFAULT '', payment_due_date TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, store TEXT NOT NULL DEFAULT 'all', status TEXT NOT NULL DEFAULT 'todo', submitted_at TEXT, paid_at TEXT, document_ref TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
    )
    .run();
  const info = await db.prepare('PRAGMA table_info(tax_obligations)').all();
  const columns = new Set((info.results || []).map((column) => column.name));
  if (!columns.has('fiscal_period'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN fiscal_period TEXT NOT NULL DEFAULT ''").run();
  if (!columns.has('document_ref'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN document_ref TEXT NOT NULL DEFAULT ''").run();
  if (!columns.has('submit_due_date'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN submit_due_date TEXT NOT NULL DEFAULT ''").run();
  if (!columns.has('payment_due_date'))
    await db.prepare("ALTER TABLE tax_obligations ADD COLUMN payment_due_date TEXT NOT NULL DEFAULT ''").run();
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS tax_payroll (employee_key TEXT PRIMARY KEY, display_name TEXT NOT NULL, gross REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    )
    .run();
  const payrollInfo = await db.prepare('PRAGMA table_info(tax_payroll)').all();
  const payrollColumns = new Set((payrollInfo.results || []).map((column) => column.name));
  if (!payrollColumns.has('personal_exemption'))
    await db.prepare('ALTER TABLE tax_payroll ADD COLUMN personal_exemption REAL NOT NULL DEFAULT 29700').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_tax_obligations_due ON tax_obligations(due_date, status)').run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_tax_obligations_submit_due ON tax_obligations(submit_due_date, submitted_at)'
    )
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_tax_obligations_payment_due ON tax_obligations(payment_due_date, paid_at)')
    .run();
}

export async function handleTaxes(request, url, env) {
  // Safety gate: this branch frontend calls the live API. Keep the module inert
  // until an explicit deployment enables TAXES_ENABLED=true.
  if (env.TAXES_ENABLED !== 'true') return json({ error: 'Modulul Taxe nu este activat încă.' }, 503);
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker.' }, 503);
  await ensureTaxTables(env.DB);
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    if (b.action === 'payroll') {
      const people = Array.isArray(b.people) ? b.people : [];
      const staff = await staffConfig(env);
      const allowed = new Map(staff.filter((p) => p.role !== 'extra').map((p) => [p.code, p.name]));
      const stmts = people
        .filter((p) => allowed.has(String(p.id)))
        .map((p) =>
          env.DB.prepare(
            'INSERT INTO tax_payroll (employee_key, display_name, gross, personal_exemption, updated_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(employee_key) DO UPDATE SET display_name=excluded.display_name, gross=excluded.gross, personal_exemption=excluded.personal_exemption, updated_at=CURRENT_TIMESTAMP'
          ).bind(
            String(p.id),
            allowed.get(String(p.id)),
            Math.max(0, Math.min(1000000, Number(p.gross) || 0)),
            Math.max(0, Math.min(1000000, Number(p.personal_exemption ?? 29700) || 0))
          )
        );
      if (stmts.length) await env.DB.batch(stmts);
      const rows = await env.DB.prepare(
        'SELECT employee_key AS id, display_name AS name, gross, personal_exemption FROM tax_payroll ORDER BY employee_key'
      ).all();
      return json({ people: rows.results || [] });
    }
    if (b.action === 'save') {
      const id = String(b.id || crypto.randomUUID()).slice(0, 80);
      const title = String(b.title || '')
        .trim()
        .slice(0, 160);
      const allowedCategories = [
        'Declarații fiscale',
        'Taxe locale',
        'Salubrizare',
        'Angajați',
        'Cheltuieli',
        'Furnizori',
        'Documente pentru contabil',
      ];
      const category = allowedCategories.includes(b.category) ? b.category : 'Cheltuieli';
      const frequency = ['monthly', 'quarterly', 'semiannual', 'once'].includes(b.frequency) ? b.frequency : 'once';
      const fiscalPeriod = String(b.fiscal_period || '')
        .trim()
        .slice(0, 40);
      const submitDue = String(b.submit_due_date || '').trim();
      const paymentDue = String(b.payment_due_date || '').trim();
      const due = String(b.due_date || paymentDue || submitDue || '');
      const amount = Number(b.amount);
      const documentRef = String(b.document_ref || '')
        .trim()
        .slice(0, 300);
      const knownStores = await env.DB.prepare(
        "SELECT name FROM stores WHERE name IS NOT NULL AND name <> '' AND name <> '—'"
      ).all();
      const store =
        b.store === 'all' || (knownStores.results || []).some((x) => x.name === b.store)
          ? String(b.store || 'all')
          : 'all';
      if (
        !title ||
        !fiscalPeriod ||
        (!submitDue && !paymentDue) ||
        (submitDue && !validDate(submitDue)) ||
        (paymentDue && !validDate(paymentDue)) ||
        !validDate(due)
      )
        return json(
          {
            error: 'Completează denumirea, perioada fiscală și cel puțin un termen valid pentru depunere sau achitare.',
          },
          400
        );
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000000)
        return json({ error: 'Suma trebuie să fie între 0 și 100.000.000 MDL.' }, 400);
      const status = ['todo', 'submitted', 'paid'].includes(b.status) ? b.status : 'todo';
      if ((status === 'submitted' || status === 'paid') && !documentRef)
        return json({ error: 'Adaugă referința documentului înainte de confirmare.' }, 400);
      const submittedAt = status === 'submitted' && validDate(b.submitted_at) ? b.submitted_at : null;
      const paidAt = status === 'paid' && validDate(b.paid_at) ? b.paid_at : null;
      await env.DB.prepare(
        'INSERT INTO tax_obligations (id,title,category,frequency,fiscal_period,due_date,submit_due_date,payment_due_date,amount,store,status,submitted_at,paid_at,document_ref,notes,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET title=excluded.title,category=excluded.category,frequency=excluded.frequency,fiscal_period=excluded.fiscal_period,due_date=excluded.due_date,submit_due_date=excluded.submit_due_date,payment_due_date=excluded.payment_due_date,amount=excluded.amount,store=excluded.store,status=excluded.status,submitted_at=excluded.submitted_at,paid_at=excluded.paid_at,document_ref=excluded.document_ref,notes=excluded.notes,updated_at=CURRENT_TIMESTAMP'
      )
        .bind(
          id,
          title,
          category,
          frequency,
          fiscalPeriod,
          due,
          submitDue,
          paymentDue,
          amount,
          store,
          status,
          submittedAt,
          paidAt,
          documentRef,
          String(b.notes || '').slice(0, 500)
        )
        .run();
    } else if (b.action === 'delete') {
      await env.DB.prepare('DELETE FROM tax_obligations WHERE id = ?')
        .bind(String(b.id || ''))
        .run();
    }
  }
  const [items, people, chats, staff, stores] = await Promise.all([
    env.DB.prepare(
      'SELECT id,title,category,frequency,fiscal_period,due_date,submit_due_date,payment_due_date,amount,store,status,submitted_at,paid_at,document_ref,notes FROM tax_obligations ORDER BY due_date,category,title'
    ).all(),
    env.DB.prepare(
      'SELECT employee_key AS id,display_name AS name,gross,personal_exemption FROM tax_payroll ORDER BY employee_key'
    ).all(),
    getSetting(env.DB, 'telegram_chats', []),
    staffConfig(env),
    env.DB.prepare(
      "SELECT DISTINCT name FROM stores WHERE name IS NOT NULL AND name <> '' AND name <> '—' ORDER BY name"
    ).all(),
  ]);
  return json({
    obligations: items.results || [],
    people: people.results || [],
    staff,
    stores: (stores.results || []).map((x) => x.name),
    telegram: { configured: !!env.TELEGRAM_BOT_TOKEN, chats: chats.length },
  });
}

export async function sendTaxReminders(env) {
  if (env.TAXES_ENABLED !== 'true' || !env.DB || !env.TELEGRAM_BOT_TOKEN) return;
  const chats = await getSetting(env.DB, 'telegram_chats', []);
  if (!chats.length) return;
  const today = dateInZone(new Date().toISOString());
  const tomorrow = addDays(today, 1);
  const rows = await env.DB.prepare(
    "SELECT title,category,fiscal_period,due_date,submit_due_date,payment_due_date,amount,store,status,submitted_at,paid_at FROM tax_obligations WHERE ((submit_due_date >= ? AND submit_due_date <= ? AND submitted_at IS NULL) OR (payment_due_date >= ? AND payment_due_date <= ? AND paid_at IS NULL) OR ((submit_due_date = '' OR payment_due_date = '') AND due_date >= ? AND due_date <= ? AND status <> 'paid')) ORDER BY due_date,category,title"
  )
    .bind(today, tomorrow, today, tomorrow, today, tomorrow)
    .all();
  if (!rows.results?.length) return;
  const heading = '⏰ MAGNET · Termene de depunere și achitare';
  const lines = [];
  for (const x of rows.results) {
    const store = escHtml(x.store === 'all' ? 'Toate magazinele' : x.store);
    const period = escHtml(x.fiscal_period || '');
    const item = escHtml(x.title);
    if (x.submit_due_date && !x.submitted_at && x.submit_due_date >= today && x.submit_due_date <= tomorrow)
      lines.push(
        '• <b>DEPUNERE · ' +
          (x.submit_due_date === today ? 'ASTĂZI' : 'MÂINE') +
          ' · ' +
          item +
          '</b> (' +
          period +
          ') — ' +
          store
      );
    if (x.payment_due_date && !x.paid_at && x.payment_due_date >= today && x.payment_due_date <= tomorrow)
      lines.push(
        '• <b>ACHITARE · ' +
          (x.payment_due_date === today ? 'ASTĂZI' : 'MÂINE') +
          ' · ' +
          item +
          '</b> (' +
          period +
          ') — ' +
          money(x.amount) +
          ' · ' +
          store
      );
    if (
      !x.submit_due_date &&
      !x.payment_due_date &&
      x.due_date >= today &&
      x.due_date <= tomorrow &&
      x.status !== 'paid'
    )
      lines.push(
        '• <b>TERMEN · ' +
          (x.due_date === today ? 'ASTĂZI' : 'MÂINE') +
          ' · ' +
          item +
          '</b> (' +
          period +
          ') — ' +
          money(x.amount) +
          ' · ' +
          store
      );
  }
  if (!lines.length) return;
  const message = heading + '\n' + lines.join('\n') + '\n\nVerifică modulul Taxe din dashboard MAGNET.';
  for (const chat of chats) {
    const deliveryKey = 'tax_reminders_sent_' + today + '_' + String(chat.id);
    if (await getSetting(env.DB, deliveryKey, false)) continue;
    try {
      await telegram(env, 'sendMessage', {
        chat_id: chat.id,
        text: message,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      await setSetting(env.DB, deliveryKey, true);
    } catch (_) {
      /* The hourly cron retries failed destinations later in the day. */
    }
  }
}
