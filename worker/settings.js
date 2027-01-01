// Settings changed by the administrator: staff, PINs, bonus, schedule, goals, part costs.
import { dateInZone, ensureStructure, getSetting, json, setSetting } from './core.js';
import { pinHash } from './auth.js';
import { consultantNames, ensureSchedule, normName, readSchedule, staffConfig, staffNames } from './staff.js';
import { Z_STORES } from './z.js';
import { SALARY_STORES, bonusConfig } from './salary.js';

export async function handleStaff(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const before = new Map((await staffConfig(env)).map((p) => [p.code, p]));
    const list = (Array.isArray(b.staff) ? b.staff : [])
      .map((p) => ({
        code: String(p.code || '')
          .trim()
          .toUpperCase()
          .slice(0, 1),
        name: normName(p.name),
        percent: p.percent === '' || p.percent == null ? null : Math.max(0, Math.min(50, Number(p.percent) || 0)),
        level: String(p.level || '')
          .trim()
          .slice(0, 20),
        role: ['admin', 'extra'].includes(p.role) ? p.role : 'consultant',
        aliases: (Array.isArray(p.aliases) ? p.aliases : String(p.aliases || '').split(','))
          .map(normName)
          .filter(Boolean)
          .slice(0, 5),
        shared: !!p.shared,
        stores: p.stores,
      }))
      // Stores for Raport Z; a page that does not send them leaves them as they were.
      .map((p) => ({
        ...p,
        stores: (Array.isArray(p.stores) ? p.stores : before.get(p.code)?.stores || []).filter((k) => Z_STORES[k]),
      }))
      .filter((p) => p.name && /^[A-Z]$/.test(p.code) && p.code !== 'X');
    if (!list.length) return json({ error: 'Adaugă cel puțin o persoană.' }, 400);
    if (new Set(list.map((p) => p.code)).size !== list.length)
      return json({ error: 'Fiecare persoană trebuie să aibă altă literă în grafic.' }, 400);
    try {
      await setSetting(env.DB, 'staff', list);
    } catch (err) {
      return json({ error: 'Nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  const sellers = await env.DB.prepare(
    'SELECT d.employee_name AS name, COUNT(*) AS receipts, MAX(d.document_date) AS last FROM sales_documents d WHERE d.document_date >= ? GROUP BY d.employee_name ORDER BY last DESC'
  )
    .bind(new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10))
    .all()
    .catch(() => ({ results: [] }));
  return json({ staff: await staffConfig(env), sellers: sellers.results || [] });
}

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

export async function handleBonusSettings(request, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  if (request.method === 'POST') {
    let b;
    try {
      b = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const levels = (Array.isArray(b.levels) ? b.levels : [])
      .map(Number)
      .filter((v) => Number.isFinite(v) && v > 0)
      .sort((x, y) => x - y)
      .slice(0, 8);
    const amount = Number(b.amount);
    if (!levels.length || !(amount >= 0)) return json({ error: 'Pune cel puțin un prag și o sumă de bonus.' }, 400);
    try {
      await setSetting(env.DB, 'salary_bonus', { enabled: !!b.enabled, levels, amount });
    } catch (err) {
      return json({ error: 'Nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  return json(await bonusConfig(env));
}

export async function handleSchedule(request, url, env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  const staff = await staffConfig(env);
  if (request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const month = String(body.month || '');
    if (!/^\d{4}-\d{2}$/.test(month) || !Array.isArray(body.entries)) return json({ error: 'Date invalide.' }, 400);
    await ensureSchedule(env);
    const ok = (e) =>
      String(e.date || '').startsWith(month + '-') &&
      SALARY_STORES.includes(e.store) &&
      (staffNames(staff)[e.code] || e.code === 'X');
    const stmts = [
      env.DB.prepare('DELETE FROM work_schedule WHERE date >= ? AND date <= ?').bind(month + '-01', month + '-31'),
    ];
    for (const e of body.entries.filter(ok))
      stmts.push(
        env.DB.prepare('INSERT INTO work_schedule (date, store, code) VALUES (?, ?, ?)').bind(e.date, e.store, e.code)
      );
    try {
      await env.DB.batch(stmts);
    } catch (err) {
      return json({ error: 'Graficul nu s-a salvat: ' + (err.message || err) }, 503);
    }
  }
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '')
    ? url.searchParams.get('month')
    : dateInZone(new Date().toISOString()).slice(0, 7);
  return json({ month, staff: staffNames(staff), schedule: await readSchedule(env, month) });
}

// Monthly sales goals live in D1 so every device sees the same target.
// period is "default" (applies to every month) or a specific "YYYY-MM".
export async function handleGoals(request, env) {
  if (!env.DB) return json({ error: 'Baza D1 nu este conectată la Worker (binding DB).' }, 503);
  await ensureStructure(env.DB, ['sales_goals'], () =>
    env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS sales_goals (period TEXT PRIMARY KEY, amount REAL NOT NULL CHECK (amount > 0), ' +
        'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    ).run()
  );
  if (request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: 'Date invalide.' }, 400);
    }
    const base = String(body?.period || 'default');
    const store = String(body?.store || '').trim();
    const amount = Number(body?.amount);
    if (base !== 'default' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(base)) return json({ error: 'Perioadă invalidă.' }, 400);
    if (store && !/^[\p{L}\p{N} ._-]{1,40}$/u.test(store)) return json({ error: 'Magazin invalid.' }, 400);
    // Per-store goals are stored as "<period>@<store>" (e.g. "2026-12@MAGNET 1").
    const period = store ? base + '@' + store : base;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return json({ error: 'Obiectiv invalid.' }, 400);
    await env.DB.prepare(
      'INSERT INTO sales_goals (period, amount, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ' +
        'ON CONFLICT(period) DO UPDATE SET amount=excluded.amount, updated_at=CURRENT_TIMESTAMP'
    )
      .bind(period, amount)
      .run();
  }
  const rows = await env.DB.prepare('SELECT period, amount, updated_at FROM sales_goals ORDER BY period').all();
  return json({ goals: rows.results || [] });
}

// Prețuri reparații: the cost of each part (extra.md, level G), only for a logged-in team member.
// The public page (servicii/preturi.json) holds only client prices; costs live only in D1.
export async function handleServiceCosts(env) {
  if (!env.DB) return json({ error: 'Baza de date nu este disponibilă.' }, 503);
  await ensureStructure(env.DB, ['service_costs'], () =>
    env.DB.prepare('CREATE TABLE IF NOT EXISTS service_costs (id INTEGER PRIMARY KEY, cost REAL NOT NULL)').run()
  );
  const { results } = await env.DB.prepare('SELECT id, cost FROM service_costs').all();
  const costs = {};
  for (const r of results || []) costs[r.id] = r.cost;
  return json({ costs });
}
