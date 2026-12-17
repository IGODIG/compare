// Small helpers shared by the team pages and the client status page.
export const API = 'https://magnet-sales-api.igdigori.workers.dev/';
// Escape text before putting it into HTML.
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

// "Ține-mă minte" keeps a password or PIN for 30 days, then asks for it again.
// Each saved value gets a timestamp the first time a page sees it; after 30 days both are removed.
const REMEMBERED = ['magnet-dashboard-key', 'magnet-repair-pin', 'salary-pin'];
const REMEMBER_DAYS = 30;
export function forgetOldLogins(now = Date.now()) {
  try {
    for (const key of REMEMBERED) {
      const stamp = key + ':since';
      if (!localStorage.getItem(key)) {
        localStorage.removeItem(stamp);
        continue;
      }
      const since = Number(localStorage.getItem(stamp));
      if (localStorage.getItem(stamp) === null || !Number.isFinite(since)) localStorage.setItem(stamp, String(now));
      else if (now - since > REMEMBER_DAYS * 86400000) {
        localStorage.removeItem(key);
        localStorage.removeItem(stamp);
      }
    }
  } catch (_) {
    /* storage blocked: nothing is remembered anyway */
  }
}
forgetOldLogins();

// One greeting card for every team page after login: "👋 Salut, Masha! · <sub>   [Ieși]".
// It sits right under the page header, outside the page's own content, so re-renders do not remove it.
// teamUser(name, onLogout, sub) shows or updates it, teamUser() removes it. The button also carries data-logout.
const OUT_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';
export function teamUser(name, onLogout, sub = 'Bine ai venit!') {
  let card = document.querySelector('.team-greet');
  if (!name) return card?.remove();
  if (!card) {
    const anchor = document.querySelector('.team-top, header.hero');
    if (!anchor) return;
    card = document.createElement('section');
    card.className = 'team-greet';
    card.innerHTML =
      '<span class="wave" aria-hidden="true">👋</span><div class="team-greet-text"><b></b><span></span></div>' +
      `<button type="button" class="team-out" data-logout>${OUT_ICON}Ieși</button>`;
    anchor.after(card);
  }
  card.querySelector('b').textContent = `Salut, ${name}!`;
  card.querySelector('.team-greet-text span').textContent = sub;
  const out = card.querySelector('.team-out');
  out.onclick = onLogout || null;
}

// ---------- shared helpers for the team pages ----------
// Money: 1.234 lei (up to `digits` decimals, none by default).
export const lei = (value, digits = 0) =>
  (Number(value) || 0).toLocaleString('ro-MD', { maximumFractionDigits: digits }) + ' lei';
// "ALINA DIGORI" -> "Alina Digori"
export const niceName = (name) =>
  String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
// Dates are plain YYYY-MM-DD strings in the Chișinău time zone.
export function todayLocal(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Chisinau', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now)
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}`;
}
export function addDays(iso, days) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const fmtDate = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
// Saved password / PIN: localStorage when "Ține-mă minte" is ticked, otherwise only for this tab.
export const secret = {
  read: (key) => {
    try {
      return localStorage.getItem(key) || sessionStorage.getItem(key) || '';
    } catch (_) {
      return '';
    }
  },
  keep: (key, value, remember = true) => {
    try {
      (remember ? localStorage : sessionStorage).setItem(key, value);
      (remember ? sessionStorage : localStorage).removeItem(key);
    } catch (_) {
      /* storage blocked */
    }
  },
  forget: (key) => {
    try {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    } catch (_) {
      /* storage blocked */
    }
  },
};
// One fetch for the Worker: ?params, optional JSON body (POST), dashboard password or staff PIN.
// Throws an Error with .status and the Worker's message when the answer is not OK.
export async function apiRequest(params = {}, { body, key, pin } = {}) {
  const url = new URL(API);
  Object.entries(params).forEach(([k, v]) => v != null && v !== '' && url.searchParams.set(k, v));
  const headers = { Accept: 'application/json' };
  if (key) headers['X-Dashboard-Key'] = key;
  if (pin) headers['X-Staff-Pin'] = pin;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method: body !== undefined ? 'POST' : 'GET',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.pinError || data.error || 'Eroare ' + res.status);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
