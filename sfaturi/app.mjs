// Sfaturi: a few sales tips for the whole team. Consultants enter with their PIN and see only sentences;
// the administrator (dashboard password) also writes the own message and approves new AI wordings.
import { esc, secret, apiRequest, ask, notify, fmtDate, addDays } from '../assets/js/common.mjs?v=417c1e8e54';
import { pinLogin, passwordLogin } from '../assets/js/login.mjs?v=16fc15f09b';

const $ = (s, root = document) => root.querySelector(s);
const view = $('#view');
const PIN_KEY = 'salary-pin'; // same personal PIN as Salariu
const ADMIN_KEY = 'magnet-dashboard-key'; // same password as Vânzări
const STORE_KEY = 'tips-store';
const PAGE = 4;
const GROUPS = ['Astăzi', 'Săptămâna aceasta', 'Luna viitoare', 'Pe raft'];
// How the filled-in parts are named in the administrator's list.
const PARTS = {
  zi: 'ziua',
  de_la: 'ora',
  pana_la: 'ora',
  luna: 'luna',
  produs: 'produsul',
  magazin: 'celălalt magazin',
};
const named = (t) => t.replace(/\{(\w+)\}/g, (_, k) => `[${PARTS[k] || k}]`);
const STORES = { M1: 'MAGNET 1', M2: 'MAGNET 2' };
const svg = (d) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  shield: svg('<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
  bag: svg('<path d="M5 8h14l1 13H4z"/><path d="M8.5 8V7a3.5 3.5 0 0 1 7 0v1"/>'),
  plug: svg('<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>'),
  camera: svg('<path d="M4 7h4l1.5-2.5h5L16 7h4v12H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  trend: svg('<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>'),
  star: svg('<path d="m12 3 2.7 5.7 6.3.8-4.6 4.3 1.2 6.2-5.6-3-5.6 3 1.2-6.2L3 9.5l6.3-.8z"/>'),
  hourglass: svg('<path d="M6 2h12M6 22h12M7 2v4c0 3 5 4 5 6s-5 3-5 6v4M17 2v4c0 3-5 4-5 6s5 3 5 6v4"/>'),
  move: svg('<path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4"/>'),
  message: svg('<path d="M4 5h16v11H9l-5 4z"/>'),
  next: svg('<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>'),
};
const saved = (k) => {
  try {
    return localStorage.getItem(k) || '';
  } catch (_) {
    return '';
  }
};
const state = { data: null, admin: false, store: saved(STORE_KEY) === 'M2' ? 'M2' : 'M1', from: 0, open: '' };
const api = (params = {}, body) =>
  state.admin
    ? apiRequest({ action: 'tips-admin', ...params }, { key: secret.read(ADMIN_KEY), body })
    : apiRequest({ action: 'tips', ...params }, { pin: secret.read(PIN_KEY) });

// ---------- login: PIN for the team, password for the administrator ----------
function login(error = '', asAdmin = false) {
  state.data = null;
  $('#tools').hidden = true;
  view.className = 'sf-login';
  view.innerHTML = '<div id="card"></div><button type="button" class="sf-switch" id="switch"></button>';
  $('#switch').textContent = asAdmin ? 'Intră cu PIN' : 'Sunt administrator';
  $('#switch').addEventListener('click', () => login('', !asAdmin));
  if (asAdmin)
    passwordLogin($('#card'), {
      title: 'Administrator',
      kicker: 'MAGNET · Sfaturi',
      what: 'Scrii mesajul pentru echipă și alegi formulările sfaturilor.',
      error,
      onSubmit: (password, remember) => {
        secret.keep(ADMIN_KEY, password, remember);
        state.admin = true;
        return load();
      },
    });
  else
    pinLogin($('#card'), {
      page: 'Sfaturi',
      error,
      onComplete: (pin, remember) => {
        secret.keep(PIN_KEY, pin, remember);
        state.admin = false;
        load();
      },
    });
}
function loggedOut(e) {
  if (e.status !== 401 && e.status !== 429) return false;
  secret.forget(state.admin ? ADMIN_KEY : PIN_KEY);
  login(e.message, state.admin);
  return true;
}
async function load() {
  try {
    state.data = await api({ store: state.store });
  } catch (e) {
    if (loggedOut(e)) return;
    $('#tools').hidden = true;
    view.className = 'sf';
    view.innerHTML = `<p class="sf-empty" role="alert">${esc(e.message)}</p><button type="button" class="sf-btn sf-more" id="retry">Încearcă din nou</button>`;
    $('#retry').addEventListener('click', load);
    return;
  }
  render();
}

// ---------- tips ----------
const card = (t) =>
  `<li class="sf-card">${ICON[t.icon] || ICON.star}<div><small>${esc(t.group)}</small><b>${esc(t.titlu)}</b><p>${esc(t.sfat)}</p>${t.fraza ? `<p class="say">„${esc(t.fraza)}”</p>` : ''}</div></li>`;
function paintTips() {
  const { tips, message } = state.data;
  const shown = tips
    .slice(state.from, state.from + PAGE)
    .sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
  $('#list').innerHTML =
    (message
      ? `<li class="sf-card sf-msg">${ICON.message}<div><small>De la administrator</small><p>${esc(message.text)}</p></div></li>`
      : '') +
    (shown.map(card).join('') ||
      '<li class="sf-empty">Încă nu sunt destule vânzări pentru sfaturi în acest magazin.</li>');
  $('#more').hidden = tips.length <= PAGE;
}
function render() {
  $('#tools').hidden = false;
  view.className = 'sf';
  view.innerHTML = `<h1>Sfaturi pentru vânzări</h1><p class="muted">Se schimbă singure, după ce se vinde în magazin.</p>
    <div class="sf-stores">${Object.entries(STORES)
      .map(
        ([k, name]) => `<button type="button" data-store="${k}" aria-pressed="${k === state.store}">${name}</button>`
      )
      .join('')}</div>
    <ul class="sf-list" id="list" aria-live="polite"></ul>
    <button type="button" class="sf-btn sf-more" id="more">${ICON.next}Alte sfaturi</button>
    ${state.admin ? '<section class="sf-admin" id="admin"></section>' : ''}`;
  paintTips();
  for (const b of view.querySelectorAll('[data-store]'))
    b.addEventListener('click', () => {
      state.store = b.dataset.store;
      state.from = 0;
      try {
        localStorage.setItem(STORE_KEY, state.store);
      } catch (_) {
        /* storage blocked */
      }
      load();
    });
  $('#more').addEventListener('click', () => {
    state.from = state.from + PAGE < state.data.tips.length ? state.from + PAGE : 0;
    paintTips();
  });
  if (state.admin) paintAdmin();
}

// ---------- administrator ----------
function paintAdmin() {
  const { base, approved, pending, message, ai, today } = state.data;
  const wording = (v, buttons, wait) =>
    `<div class="sf-var${wait ? ' wait' : ''}"><b>${esc(named(v.titlu))}</b><p>${esc(named(v.sfat))}</p>${v.fraza ? `<p>„${esc(v.fraza)}”</p>` : ''}${buttons ? `<div class="sf-row">${buttons}</div>` : ''}</div>`;
  const tip = ([id, t]) => {
    const mine = approved[id] || [],
      wait = pending[id] || [];
    return `<details data-id="${esc(id)}"${state.open === id ? ' open' : ''}><summary>${esc(named(t.titlu))}<span class="${wait.length ? 'new' : ''}">${wait.length ? `${wait.length} de aprobat` : mine.length ? `${mine.length + 1} variante` : '1 variantă'}</span></summary>
      ${wait.map((v, n) => wording(v, `<button type="button" class="sf-btn" data-ok="${n}">Aprobă</button><button type="button" class="sf-btn" data-no="${n}">Respinge</button>`, true)).join('')}
      ${wording(t, '')}
      ${mine.map((v, n) => wording(v, `<button type="button" class="sf-btn" data-drop="${n}">Șterge varianta</button>`)).join('')}
      ${ai ? `<button type="button" class="sf-btn" data-ai>${ICON.star}Cere variante de la AI</button>` : ''}</details>`;
  };
  $('#admin').innerHTML = `<div class="sf-cols"><div class="sf-box"><h2>Mesajul tău pentru echipă</h2>
      <form id="msg"><label>Mesaj<textarea name="text" maxlength="220" placeholder="De exemplu: săptămâna aceasta propunem huse noi">${esc(message?.text || '')}</textarea></label>
      <div class="sf-row"><label>Se afișează până la<input type="date" name="until" min="${today}" value="${message?.until || addDays(today, 7)}"></label>
      <button type="submit" class="team-primary">Publică</button></div>
      <div class="sf-row">${ai ? `<button type="button" class="sf-btn" id="polish">${ICON.star}Corectează cu AI</button>` : ''}${message ? `<button type="button" class="sf-btn" id="clear">Oprește mesajul</button>` : ''}</div>
      <p class="team-error" role="alert"></p></form>${message ? `<p class="muted">Afișat până la ${esc(fmtDate(message.until))}, în ambele magazine.</p>` : ''}</div>
    <div class="sf-box"><h2>Formulările sfaturilor</h2><p class="muted">Textele se schimbă zilnic între variantele aprobate. Ce propune AI apare la echipă numai după ce aprobi.${ai ? '' : ' AI nu este conectat încă.'}</p>${Object.entries(base).map(tip).join('')}</div></div>`;
  const form = $('#msg'),
    err = $('.team-error', form);
  const run = async (button, work) => {
    button.disabled = true;
    err.textContent = '';
    try {
      await work();
    } catch (e) {
      if (!loggedOut(e)) notify(e.message, { error: true });
    } finally {
      button.disabled = false;
    }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = form.text.value.trim();
    if (!text) {
      err.textContent = 'Scrie mesajul.';
      return;
    }
    run($('[type=submit]', form), async () => {
      await api({ do: 'message' }, { text, until: form.until.value });
      notify('Mesajul este vizibil pentru echipă.');
      await load();
    });
  });
  $('#clear')?.addEventListener('click', (e) =>
    run(e.currentTarget, async () => {
      await api({ do: 'message' }, { text: '' });
      await load();
    })
  );
  $('#polish')?.addEventListener('click', (e) =>
    run(e.currentTarget, async () => {
      const text = form.text.value.trim();
      if (!text) {
        err.textContent = 'Scrie întâi mesajul.';
        return;
      }
      const r = await api({ do: 'polish' }, { text });
      if (await ask({ title: 'Folosești acest text?', text: r.text, ok: 'Folosește' })) form.text.value = r.text;
    })
  );
  for (const d of $('#admin').querySelectorAll('details')) {
    const id = d.dataset.id;
    d.addEventListener('toggle', () => {
      if (d.open) state.open = id;
      else if (state.open === id) state.open = '';
    });
    d.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      state.open = id;
      run(b, async () => {
        if ('ai' in b.dataset) {
          b.lastChild.textContent = 'AI scrie…';
          try {
            await api({ do: 'generate' }, { id });
          } finally {
            b.lastChild.textContent = 'Cere variante de la AI';
          }
        } else if (b.dataset.drop !== undefined) {
          if (!(await ask({ title: 'Ștergi această variantă?', ok: 'Șterge', danger: true }))) return;
          await api({ do: 'drop' }, { id, n: Number(b.dataset.drop) });
        } else
          await api({ do: 'review' }, { id, n: Number(b.dataset.ok ?? b.dataset.no), ok: b.dataset.ok !== undefined });
        Object.assign(state.data, await api({ store: state.store }));
        paintTips();
        paintAdmin();
      });
    });
  }
}

$('#reload').addEventListener('click', load);
$('#logout').addEventListener('click', () => {
  secret.forget(state.admin ? ADMIN_KEY : PIN_KEY);
  login('', state.admin);
});
// A device with the dashboard password opens as administrator, one with a PIN as the team.
state.admin = Boolean(secret.read(ADMIN_KEY));
if (state.admin || secret.read(PIN_KEY)) load();
else login();
