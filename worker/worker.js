// MAGNET Worker: checks who is asking and passes the request to the right module.
// How everything fits together: docs/ARCHITECTURE.md
import { ALLOWED_ORIGIN, json } from './core.js';
import { lockedMessage, loginFailed, loginLockedMinutes, loginPassed, loginSucceeded, sameSecret } from './auth.js';
import { handlePayroll, handleSalary } from './salary.js';
import { cloudshopApi } from './cloudshop.js';
import { handleSales } from './sales.js';
import { linkTelegram, sendDailySummary } from './messages.js';
import {
  handleBonusSettings,
  handleGoals,
  handleSchedule,
  handleServiceCosts,
  handleStaff,
  handleStaffPins,
} from './settings.js';
import { handleRepairStatus, handleRepairs } from './repairs.js';
import { handleTaxes } from './taxes.js';
import { handleZAdmin, handleZConsultant } from './z.js';
import { handleStock } from './stock.js';
import { handleTips, handleTipsAdmin } from './tips.js';
import { handleControl } from './control.js';
import { scheduled } from './cron.js';

// The same site served from Cloudflare (Worker magnet-compare).
const COMPARE_ORIGIN = 'https://magnet-compare.igdigori.workers.dev';

// ?action=… for everyone: each one checks the PIN, or the ticket and phone, by itself.
const OPEN = {
  salary: ({ request, env }) => handleSalary(request, env),
  'repair-status': ({ request, url, env }) => handleRepairStatus(request, url, env),
  repairs: ({ request, url, env }) => handleRepairs(request, url, env),
  z: ({ request, url, env }) => handleZConsultant(request, url, env),
  tips: ({ request, url, env }) => handleTips(request, url, env),
};

// ?action=… only with the dashboard password, already checked when these run.
const ADMIN = {
  control: ({ request, env }) => handleControl(request, env, { admin: true }),
  'z-admin': ({ request, url, env }) => handleZAdmin(request, url, env),
  taxes: ({ request, url, env }) => handleTaxes(request, url, env),
  'tips-admin': ({ request, url, env }) => handleTipsAdmin(request, url, env),
  stock: ({ request, url, env }) => handleStock(request, url, env, cloudshopApi(env)),
  goals: ({ request, env }) => handleGoals(request, env),
  payroll: ({ url, env }) => handlePayroll(url, env),
  schedule: ({ request, url, env }) => handleSchedule(request, url, env),
  bonus: ({ request, env }) => handleBonusSettings(request, env),
  'staff-pins': ({ request, env }) => handleStaffPins(request, env),
  staff: ({ request, env }) => handleStaff(request, env),
  'service-costs': ({ env }) => handleServiceCosts(env),
  'telegram-summary': ({ env }) => orError(sendDailySummary(env).then(() => json({ ok: true }))),
  'telegram-link': ({ env }) => orError(linkTelegram(env)),
  diagnostics: ({ request, env }) => diagnostics(request, env),
};
const orError = (answer) => answer.catch((e) => json({ error: String(e.message || e) }, 502));

async function diagnostics(request, env) {
  if (request.method !== 'GET') return json({ error: 'Metodă nepermisă.' }, 405);
  // Login verification must not depend on CloudShop API permissions or latency.
  const database = { connected: false, schema_ready: false, sales_documents: null };
  if (env.DB) {
    database.connected = true;
    try {
      const check = await env.DB.prepare('SELECT COUNT(*) AS total FROM sales_documents').first();
      database.schema_ready = true;
      database.sales_documents = Number(check?.total || 0);
    } catch (error) {
      database.error = String(error.message || error).slice(0, 300);
    }
  }
  return json({
    ok: true,
    checks: {
      dashboard_key: true,
      database_connected: database.connected,
      database_schema_ready: database.schema_ready,
    },
    database,
    meta: { source: 'MAGNET dashboard', checked_at: new Date().toISOString() },
  });
}

// The dashboard password, with the lock after 5 wrong tries. Returns an answer to send, or null when it is right.
async function passwordProblem(request, url, env) {
  const given = request.headers.get('X-Dashboard-Key') || '';
  const locked = await loginLockedMinutes(env, request, 'key', given);
  if (locked) return json({ error: lockedMessage(locked) }, 429);
  if (!(await sameSecret(given, env.DASHBOARD_ACCESS_KEY))) {
    const lockedNow = await loginFailed(env, request, 'key');
    if (lockedNow) return json({ error: lockedMessage(lockedNow) }, 429);
    return json({ error: 'Parolă incorectă.' }, 401);
  }
  if (url.searchParams.get('action') === 'diagnostics') await loginSucceeded(env, request, 'key');
  else await loginPassed(env, request);
  return null;
}

async function handle(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (origin && origin !== ALLOWED_ORIGIN && origin !== COMPARE_ORIGIN)
    return json({ error: 'Origin nepermis.' }, 403, ALLOWED_ORIGIN);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': ALLOWED_ORIGIN,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Accept, Content-Type, X-Dashboard-Key, X-Staff-Auth, X-Staff-Pin',
        'access-control-max-age': '86400',
        vary: 'Origin',
      },
    });
  }
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Metodă nepermisă.' }, 405);
  const url = new URL(request.url);
  const action = url.searchParams.get('action') || '';
  const context = { request, url, env };
  if (Object.hasOwn(OPEN, action)) return OPEN[action](context);
  // Control for a consultant (PIN). With a dashboard password it continues below, after the password check.
  if (action === 'control' && !request.headers.get('X-Dashboard-Key')) return handleControl(request, env);

  if (!env.CLOUDSHOP_API_TOKEN || !env.DASHBOARD_ACCESS_KEY)
    return json({ error: 'Worker-ul nu este configurat. Lipsesc secretele necesare.' }, 503);
  const problem = await passwordProblem(request, url, env);
  if (problem) return problem;
  if (Object.hasOwn(ADMIN, action)) return ADMIN[action](context);
  if (request.method !== 'GET') return json({ error: 'Metodă nepermisă.' }, 405);
  return handleSales(url, env);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    // Any unexpected error still gets a readable answer, not Cloudflare's error page.
    const response = await handle(request, env).catch((e) => {
      console.error('unexpected', e);
      return json({ error: e.show ? e.message : 'Eroare pe server. Încearcă din nou.' }, 500);
    });
    if (origin !== COMPARE_ORIGIN) return response;
    const headers = new Headers(response.headers);
    headers.set('access-control-allow-origin', origin);
    headers.set('vary', 'Origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  scheduled,
};
