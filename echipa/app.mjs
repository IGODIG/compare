// Control: greeting, "De făcut azi" and the tools of the person who is logged in.
// The list comes from the Worker (?action=control); the tools are in index.html, data-for says who sees them.
import { apiRequest, esc, lei, niceName, secret } from '../assets/js/common.mjs?v=47af0e0004';
import { passwordLogin, pinLogin } from '../assets/js/login.mjs?v=2f1ac593d7';
import { shiftHours } from '../assets/js/store-hours.mjs?v=f1f4f81c1e';

const ADMIN_KEY = 'magnet-dashboard-key';
const PIN_KEY = 'salary-pin';
const $ = (s) => document.querySelector(s);
const box = $('#ct-todo');
const tile = (id) => document.querySelector(`.ct-tile[data-id="${id}"]`);
const HEAD = '<h2 id="ct-todo-h">De făcut azi</h2>';

const setRole = (role) => {
  document.body.dataset.role = role;
  $('#ct-out').hidden = role === 'n';
  if (role !== 'n') return;
  $('#ct-hello').textContent = 'Control';
  // After logout nothing of the previous person stays in the page.
  for (const id of ['#ct-kpis', '#ct-shifts', '#ct-tip']) $(id).innerHTML = '';
};
const greet = (name) => {
  $('#ct-hello').textContent = 'Bună' + (name ? ', ' + niceName(name) : '');
};
const day = new Intl.DateTimeFormat('ro-MD', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'Europe/Chisinau',
}).format(new Date());
$('#ct-date').textContent = day.charAt(0).toUpperCase() + day.slice(1);

function drawList({ todo, failed, role }) {
  const rows = todo.map((t) => {
    const to = tile(t.id);
    const button = role === 'consultant' && t.id === 'z' ? 'Introdu' : 'Vezi';
    return `<li><a href="${esc(to.getAttribute('href') + (t.id === 'repair' ? '#devices' : ''))}" data-id="${esc(t.id)}"><span class="ct-ico">${to.querySelector('svg').outerHTML}</span>
      <span class="ct-tx"><b>${esc(t.title)}</b><small${t.bad ? ' class="bad"' : ''}>${esc(t.note)}</small></span><span class="ct-go">${button}</span></a></li>`;
  });
  const empty = failed.length ? '' : '<p class="ct-empty">✓ Nimic de făcut acum.</p>';
  box.innerHTML = `<h2 id="ct-todo-h">De făcut azi${todo.length ? ` <i>${todo.length}</i>` : ''}</h2>
    ${rows.length ? `<ul>${rows.join('')}</ul>` : empty}
    ${failed.length ? `<p class="ct-note" role="alert">Nu am putut verifica: ${esc(failed.join(', '))}.</p>` : ''}`;
}

// Computer only: the cards that fill the rest of the screen. Phones keep the short list.
const dateText = (iso) => {
  const t = new Intl.DateTimeFormat('ro-MD', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(iso + 'T12:00:00Z'));
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const hours = (s) => {
  const h = shiftHours(s.store, s.date);
  return h ? h.map((x) => String(x).padStart(2, '0') + ':00').join('–') : '';
};
function drawKpis({ sales, zYesterday: z }) {
  const card = (label, value, note, cls = '', bar = null) =>
    `<div class="ct-kpi"><span>${esc(label)}</span><b class="${cls}">${esc(value)}</b>${bar == null ? '' : `<i class="ct-bar"><i style="width:${Math.max(0, Math.min(100, bar))}%"></i></i>`}<small>${esc(note)}</small></div>`;
  const out = [];
  if (sales) {
    for (const s of sales.stores)
      out.push(card('Azi · ' + s.store, lei(s.net), s.receipts === 1 ? '1 bon' : s.receipts + ' bonuri'));
    const pct = sales.goal ? Math.round((sales.month / sales.goal) * 100) : null;
    out.push(
      card(
        'Luna · total',
        lei(sales.month),
        pct == null ? 'fără plan setat' : `${pct}% din ${lei(sales.goal)}`,
        '',
        pct
      )
    );
  }
  if (z) {
    const done = z.total - z.missing.length;
    if (!z.total) out.push(card('Raport Z de ieri', '—', 'ieri nu au fost vânzări'));
    else
      out.push(
        card(
          'Raport Z de ieri',
          `${done} din ${z.total}`,
          z.missing.length ? 'lipsește ' + z.missing.join(', ') : 'toate introduse',
          z.missing.length ? 'warn' : 'ok'
        )
      );
  }
  $('#ct-kpis').innerHTML = out.join('');
}
function drawMine({ shifts = [], tips = [], today }) {
  $('#ct-shifts').innerHTML = `<h2 id="ct-shifts-h">Turele tale</h2>${
    shifts.length
      ? `<ul class="ct-rows">${shifts.map((s) => `<li${s.date === today ? ' class="now"' : ''}><span class="ct-tx"><b>${s.date === today ? 'Azi' : esc(dateText(s.date))}</b><small>${esc(s.store)}</small></span><b>${esc(hours(s))}</b></li>`).join('')}</ul>`
      : '<p class="ct-note">Graficul următor nu e încă publicat.</p>'
  }`;
  const [first, ...rest] = tips;
  const ico = tile('tips').querySelector('.ct-ico').outerHTML;
  $('#ct-tip').innerHTML = `<h2 id="ct-tip-h">Sfatul zilei</h2>${
    first
      ? `<div class="ct-tip">${ico}<div><b>${esc(first.titlu)}</b><p>${esc(first.sfat)}</p></div></div>
    ${rest.length ? `<ul class="ct-rows">${rest.map((t) => `<li><span class="ct-tx"><b>${esc(t.titlu)}</b></span></li>`).join('')}</ul>` : ''}`
      : '<p class="ct-note">Azi nu sunt sfaturi noi.</p>'
  }<a class="ct-go" href="../sfaturi/">Vezi toate sfaturile</a>`;
}

function drawLoginChoice(error = '') {
  setRole('n');
  box.innerHTML = `${HEAD}<p class="ct-note">${esc(error || 'Intră ca să vezi ce ai de făcut azi.')}</p>
    <div class="ct-choice"><button type="button" class="ct-go main" data-login="pin">Intru cu PIN</button><button type="button" class="ct-go" data-login="admin">Administrator</button></div>`;
}
function drawPin(error = '') {
  setRole('n');
  pinLogin(box, {
    page: 'Control',
    back: '',
    error,
    onComplete: (pin, remember) => {
      secret.keep(PIN_KEY, pin, remember);
      load();
    },
  });
  addBack();
}
function drawPassword() {
  passwordLogin(box, {
    page: 'Control',
    back: '',
    what: 'Raport Z, taxe, stocuri și reparații.',
    onSubmit: async (key, remember) => {
      const data = await apiRequest({ action: 'control' }, { key });
      secret.keep(ADMIN_KEY, key, remember);
      show(data);
    },
  });
  box.querySelector('input').focus();
  addBack();
}
const addBack = () =>
  box.insertAdjacentHTML('beforeend', '<button type="button" class="ct-back" data-login="">Înapoi</button>');

function show(data) {
  setRole(data.role === 'admin' ? 'a' : 'c');
  greet(data.name);
  drawList(data);
  if (data.role === 'admin') drawKpis(data);
  else drawMine(data);
}

let loading = false;
async function load() {
  const key = secret.read(ADMIN_KEY);
  const pin = secret.read(PIN_KEY);
  if (!key && !pin) return drawLoginChoice();
  if (loading) return;
  loading = true;
  setRole(key ? 'a' : 'c');
  if (!box.querySelector('ul, .ct-empty')) {
    greet(key ? 'Administrator' : '');
    box.innerHTML = HEAD + '<p class="ct-note">Se verifică…</p>';
  }
  try {
    show(await apiRequest({ action: 'control' }, key ? { key } : { pin }));
  } catch (e) {
    if (e.status === 401) {
      // The password was changed or the PIN is wrong: only that one is forgotten.
      secret.forget(key ? ADMIN_KEY : PIN_KEY);
      if (key) drawLoginChoice('Parola salvată nu mai este bună. Intră din nou.');
      else drawPin(e.message);
    } else {
      box.innerHTML = `${HEAD}<p class="ct-note" role="alert">${esc(e.message)}</p>
        ${e.status === 429 ? '' : '<div class="ct-choice"><button type="button" class="ct-go main" data-retry>Încearcă din nou</button></div>'}`;
    }
  } finally {
    loading = false;
  }
}

box.addEventListener('click', (e) => {
  const b = e.target.closest('[data-login], [data-retry]');
  if (!b) return;
  if ('retry' in b.dataset) load();
  else if (b.dataset.login === 'pin') drawPin();
  else if (b.dataset.login === 'admin') drawPassword();
  else drawLoginChoice();
});
$('#ct-out').addEventListener('click', () => {
  secret.forget(ADMIN_KEY);
  secret.forget(PIN_KEY);
  drawLoginChoice();
});
// Raport Z asks once "Consultant or administrator?"; from here the answer is already known.
document.addEventListener('click', (e) => {
  const role = document.body.dataset.role;
  if (role === 'n' || !e.target.closest('a[data-id="z"]')) return;
  try {
    localStorage.setItem('z-role', role === 'a' ? 'admin' : 'consultant');
  } catch (_) {
    /* storage blocked */
  }
});
// Coming back after something was done, or when the internet returns: the list is checked again.
const again = () => {
  if (!document.hidden && document.body.dataset.role !== 'n') load();
};
document.addEventListener('visibilitychange', again);
window.addEventListener('online', again);
window.addEventListener('pageshow', (e) => e.persisted && again());

load();
