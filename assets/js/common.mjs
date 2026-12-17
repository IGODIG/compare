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

// One greeting + logout for every team page header: "Salut, Masha!  [Ieși]".
// teamUser(name, onLogout) shows it, teamUser() removes it. The button also carries data-logout.
const OUT_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';
export function teamUser(name, onLogout) {
  const row = document.querySelector('.team-top-row');
  if (!row) return;
  let end = row.querySelector('.team-top-end');
  if (!end) {
    end = document.createElement('span');
    end.className = 'team-top-end';
    row.appendChild(end);
  }
  let box = end.querySelector('.team-user');
  if (!name) return box?.remove();
  if (!box) {
    box = document.createElement('span');
    box.className = 'team-user';
    end.appendChild(box);
  }
  box.innerHTML = `<span class="team-hello">Salut, <b>${esc(name)}</b>!</span><button type="button" class="team-out" data-logout>${OUT_ICON}Ieși</button>`;
  if (onLogout) box.querySelector('.team-out').addEventListener('click', onLogout);
}
