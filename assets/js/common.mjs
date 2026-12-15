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
