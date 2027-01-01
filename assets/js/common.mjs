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
const REMEMBERED = ['magnet-dashboard-key', 'salary-pin'];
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
// Reparații used to keep the same personal PIN under its own name. One PIN now serves every team page.
export function joinPins() {
  for (const box of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      for (const end of ['', ':since']) {
        const old = box.getItem('magnet-repair-pin' + end);
        if (old === null) continue;
        if (box.getItem('salary-pin' + end) === null) box.setItem('salary-pin' + end, old);
        box.removeItem('magnet-repair-pin' + end);
      }
    } catch (_) {
      /* storage blocked */
    }
  }
}
joinPins();
forgetOldLogins();

// One greeting card for every team page after login: "👋 Salut, Ana! · <sub>   [Ieși]".
// It sits right under the page header, outside the page's own content, so re-renders do not remove it.
// teamUser(name, onLogout, sub) shows or updates it, teamUser() removes it. The button also carries data-logout.
const OUT_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';
export function teamUser(name, onLogout, sub = 'Bine ai venit!') {
  let card = document.querySelector('.team-greet');
  if (!name) return card?.remove();
  if (!card) {
    const anchor = document.querySelector('.team-top') || document.querySelector('header.hero');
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
// "ANA POPESCU" -> "Ana Popescu"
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
// fetch() that fails in Romanian: without internet the browser only says "Failed to fetch".
// The error has .offline = true, so a page can tell it apart from a wrong PIN or password.
export async function request(url, options) {
  try {
    return await fetch(url, options);
  } catch (e) {
    if (e?.name === 'AbortError' || e?.name === 'TimeoutError') throw e;
    const err = new Error(
      globalThis.navigator?.onLine === false
        ? 'Nu este internet. Verifică conexiunea și încearcă din nou.'
        : 'Nu am putut ajunge la server. Încearcă din nou.'
    );
    err.offline = true;
    throw err;
  }
}
// The one error card for a page that could not load its data. It retries by itself when the internet is back.
const ALERT_ICON =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 2.5 20h19z"/><path d="M12 10v4M12 17.2v.1"/></svg>';
export function showError(target, message, onRetry) {
  target.innerHTML = `<section class="mg-error" role="alert">${ALERT_ICON}<h2>Nu s-au putut încărca datele</h2><p>${esc(message)}</p><button type="button">Încearcă din nou</button></section>`;
  const card = target.firstElementChild;
  const button = card.querySelector('button');
  const retry = () => {
    window.removeEventListener('online', retry);
    if (!card.isConnected || button.disabled) return;
    button.disabled = true;
    button.textContent = 'Se încarcă…';
    onRetry();
  };
  button.addEventListener('click', retry);
  window.addEventListener('online', retry);
}
// One fetch for the Worker: ?params, optional JSON body (POST), dashboard password or staff PIN.
// Throws an Error with .status and the Worker's message when the answer is not OK.
export async function apiRequest(params = {}, { body, key, pin } = {}) {
  const url = new URL(API);
  Object.entries(params).forEach(([k, v]) => v != null && v !== '' && url.searchParams.set(k, v));
  const headers = { Accept: 'application/json' };
  if (key) headers['X-Dashboard-Key'] = key;
  if (pin) headers['X-Staff-Auth'] = pin;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await request(url, {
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

// ---------- dialogs and messages in the site's own style (instead of confirm / alert / prompt) ----------
// ask({ title, text, ok, cancel, danger, input, fields }) → Promise:
//   plain: true (ok) / false (cancel)
//   input: { label, value }            → the typed text, or null on cancel
//   fields: [{ name, label, value, type }] → { name: value, ... }, or null on cancel
export function ask({
  title = '',
  text = '',
  ok = 'Da',
  cancel = 'Renunță',
  danger = false,
  input = null,
  fields = null,
} = {}) {
  const list = fields || (input ? [{ name: 'v', ...input }] : []);
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'mg-dialog';
    dlg.innerHTML = `<form method="dialog">
      ${title ? `<h2>${esc(title)}</h2>` : ''}${text ? `<p>${esc(text)}</p>` : ''}
      ${list
        .map(
          (f) =>
            `<label>${esc(f.label || '')}<input name="${esc(f.name)}" type="${esc(f.type || 'text')}" value="${esc(f.value ?? '')}" autocomplete="off"></label>`
        )
        .join('')}
      <div class="mg-dialog-actions"><button value="no" type="submit" class="mg-dialog-cancel">${esc(cancel)}</button><button value="yes" type="submit" class="mg-dialog-ok${danger ? ' danger' : ''}">${esc(ok)}</button></div>
    </form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      const yes = dlg.returnValue === 'yes';
      const values = Object.fromEntries([...dlg.querySelectorAll('input')].map((i) => [i.name, i.value]));
      const value = !list.length ? yes : !yes ? null : fields ? values : values.v;
      dlg.remove();
      resolve(value);
    });
    dlg.showModal();
    (dlg.querySelector('input') || dlg.querySelector('.mg-dialog-ok')).focus();
  });
}
// notify(text, { error }) — a short message at the bottom of the screen, gone after a few seconds.
export function notify(text, { error = false } = {}) {
  let box = document.querySelector('.mg-toast');
  if (!box) {
    box = document.createElement('div');
    box.className = 'mg-toast';
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
  }
  box.textContent = text;
  box.classList.toggle('error', error);
  box.classList.add('on');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => box.classList.remove('on'), error ? 5000 : 3000);
}

// The site moved to Cloudflare. On the old address a small card offers the same page there
// (same path, question and anchor). "×" hides it until the browser is closed.
const OLD_SITE = /^https:\/\/igodig\.github\.io\/compare\//;
export const NEW_SITE = 'https://magnet-compare.igdigori.workers.dev/';
export const movedTo = (href) => (OLD_SITE.test(href) ? href.replace(OLD_SITE, NEW_SITE) : '');
function movedCard() {
  const hidden = () => {
    try {
      return sessionStorage.getItem('moved-hidden');
    } catch (_) {
      return null;
    }
  };
  if (!movedTo(location.href) || hidden()) return;
  const card = document.createElement('aside');
  card.className = 'mg-moved';
  card.setAttribute('aria-label', 'Adresă nouă');
  card.innerHTML =
    '<span><b>Ne-am mutat</b><small>Salvează adresa nouă.</small></span><a>Deschide</a><button type="button" aria-label="Închide mesajul">×</button>';
  const link = card.querySelector('a');
  link.href = movedTo(location.href);
  // The page can change its address without reloading, so the link is read again at the click.
  link.addEventListener('click', () => (link.href = movedTo(location.href)));
  card.querySelector('button').addEventListener('click', () => {
    card.remove();
    try {
      sessionStorage.setItem('moved-hidden', '1');
    } catch (_) {
      /* storage blocked */
    }
  });
  document.body.append(card);
}
if (typeof document !== 'undefined' && document.body) movedCard();
