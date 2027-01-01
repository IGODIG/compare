import {
  API,
  addDays,
  apiRequest,
  ask,
  esc,
  notify,
  todayLocal,
  teamUser,
  lei,
  niceName,
  showError,
} from '../assets/js/common.mjs?v=47af0e0004';
import { storeHours } from '../assets/js/store-hours.mjs?v=f1f4f81c1e';
import { pinLogin } from '../assets/js/login.mjs?v=2f1ac593d7';
const KEY_STORAGE = 'magnet-dashboard-key';
const PIN_STORAGE = 'salary-pin'; // the same personal PIN as Salariu, Raport Z and Sfaturi
const TAB_STORAGE = 'magnet-repair-active-tab';
const tabButtons = [...document.querySelectorAll('.tab')];
const panels = [...document.querySelectorAll('.panel')];
const authCard = document.querySelector('#auth-card');
const repairTabs = document.querySelector('#repair-tabs');
const repairWorkspace = document.querySelector('#repair-workspace');
const state = {
  key: sessionStorage.getItem(KEY_STORAGE) || localStorage.getItem(KEY_STORAGE) || '',
  pin: sessionStorage.getItem(PIN_STORAGE) || localStorage.getItem(PIN_STORAGE) || '',
  editingId: '',
  tickets: [],
  days: 'all',
  asked: 0,
  selected: null,
  checking: false,
};
const fields = {
  clientName: '#client-name',
  clientPhone: '#client-phone',
  brand: '#brand',
  model: '#model',
  imei: '#imei',
  priceEstimate: '#price-estimate',
  issue: '#issue',
  serial: '#serial',
  accessories: '#accessories',
  condition: '#condition',
  notes: '#notes',
  unlockCode: '#unlock-code',
};
const fmtDate = (value) =>
  value
    ? new Intl.DateTimeFormat('ro-MD', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Chisinau' }).format(
        new Date(value)
      )
    : '—';
const form = document.querySelector('#repair-form');
const setKey = (key, remember) => {
  sessionStorage.setItem(KEY_STORAGE, key);
  sessionStorage.setItem(PIN_STORAGE, state.pin);
  if (remember) {
    localStorage.setItem(KEY_STORAGE, key);
    localStorage.setItem(PIN_STORAGE, state.pin);
  } else {
    localStorage.removeItem(KEY_STORAGE);
    localStorage.removeItem(PIN_STORAGE);
  }
  state.key = key;
};
const setAccess = (allowed) => {
  const hoursBox = document.querySelector('#repair-hours');
  if (hoursBox && allowed) hoursBox.hidden = true;
  if (repairWorkspace) repairWorkspace.classList.toggle('is-authorized', allowed);
  if (repairTabs) repairTabs.hidden = !allowed;
  panels.forEach((panel) => {
    if (!allowed) {
      panel.hidden = true;
    } else if (panel.dataset.panel === 'add' && panel.classList.contains('active')) panel.hidden = false;
  });
  if (authCard) {
    authCard.hidden = allowed;
    authCard.style.display = allowed ? 'none' : '';
  }
};
const loadStoreHours = async () => {
  const box = document.querySelector('#repair-hours');
  if (!box || box.dataset.loaded) return;
  try {
    const r = await fetch(API + '?action=salary', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    const d = await r.json();
    if (!d.today) return;
    document.querySelector('#repair-hours-body').innerHTML = storeHours(d);
    box.dataset.loaded = '1';
    box.hidden = !authCard || authCard.hidden;
  } catch (_) {}
};
const showAuth = (message = '') => {
  loadStoreHours();
  const hoursBox = document.querySelector('#repair-hours');
  if (hoursBox && hoursBox.dataset.loaded) hoursBox.hidden = false;
  teamUser();
  state.pin = '';
  sessionStorage.removeItem(PIN_STORAGE);
  localStorage.removeItem(PIN_STORAGE);
  sessionStorage.removeItem(TAB_STORAGE);
  setAccess(false);
  switchTab('add');
  authCard.hidden = false;
  pinBox.setError(message);
  pinBox.reset();
};
// Requests go through the shared apiRequest; options.body is the object to POST.
const api = async (params, options = {}) => {
  try {
    return await apiRequest(params, { key: state.key, pin: state.pin, body: options.body });
  } catch (error) {
    if (error.status === 401) {
      const message = error.data?.error || 'Autentificare necesară.';
      showAuth(message);
      throw Object.assign(new Error(message), { auth: true });
    }
    throw error;
  }
};
const switchTab = (name) => {
  if (name === 'status') name = 'devices'; // the old second list, still in saved links
  const next = tabButtons.some((button) => button.dataset.tab === name) ? name : 'add';
  sessionStorage.setItem(TAB_STORAGE, next);
  tabButtons.forEach((button) => {
    const active = button.dataset.tab === next;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  panels.forEach((panel) => {
    const active = panel.dataset.panel === next;
    panel.classList.toggle('active', active);
    panel.hidden = !active;
  });
  if (authCard) authCard.hidden = next !== 'add' || Boolean(state.pin);
  if (repairTabs) repairTabs.hidden = !Boolean(state.pin);
  if (next === 'devices') loadTickets();
};
// Tabs get their own address (#devices, #guide…), so the browser Back button returns to the previous tab.
const goTab = (name) => {
  const before = sessionStorage.getItem(TAB_STORAGE) || 'add';
  switchTab(name);
  if (name !== before && location.hash !== '#' + name) history.pushState({ tab: name }, '', '#' + name);
};
window.addEventListener('popstate', () => {
  const name = location.hash.slice(1) || 'add';
  if (state.pin) switchTab(name);
});
document.addEventListener('click', (event) => {
  const button = event.target.closest?.('.tab[data-tab]');
  if (button) {
    event.preventDefault();
    goTab(button.dataset.tab);
  }
});
document.querySelectorAll('.product-nav [data-section]').forEach((button) =>
  button.addEventListener('click', () => {
    const target = { start: '../', compare: '../#compare', guide: '../#guide', home: '../?plan=1' }[
      button.dataset.section
    ];
    if (target) location.href = target;
  })
);
const readForm = () =>
  Object.fromEntries(
    Object.entries(fields).map(([key, selector]) => [key, document.querySelector(selector).value.trim()])
  );
const fillForm = (ticket) => {
  state.editingId = ticket.id;
  state.selected = ticket;
  queueMicrotask(markSelected);
  Object.entries(fields).forEach(([key, selector]) => {
    document.querySelector(selector).value = ticket[key] ?? '';
  });
  document.querySelector('#save-button').textContent = 'Salvează modificările →';
  document.querySelector('#form-message').textContent = 'Editezi ' + ticket.ticketCode + '.';
  switchTab('add');
};
const resetForm = () => {
  state.editingId = '';
  queueMicrotask(markSelected);
  form.reset();
  document.querySelector('#ticket-id').value = '';
  document.querySelector('#save-button').textContent = 'Salvează ticketul →';
  document.querySelector('#form-message').textContent = '';
};
document.querySelector('#reset-button').addEventListener('click', resetForm);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.pin) {
    showAuth();
    return;
  }
  const payload = readForm();
  try {
    const data = await api(
      { action: 'repairs' },
      {
        body: {
          action: state.editingId ? 'update' : 'create',
          ...(state.editingId ? { id: state.editingId } : {}),
          ...payload,
        },
      }
    );
    const ticket = data.ticket;
    document.querySelector('#form-message').textContent = state.editingId
      ? 'Modificările au fost salvate.'
      : 'Ticket ' + ticket.ticketCode + ' a fost creat.';
    state.selected = ticket;
    resetForm();
    renderDetail(ticket);
    state.days = 'all';
    switchTab('devices');
  } catch (error) {
    document.querySelector('#form-message').textContent = error.message;
  }
});
const openWorkspace = () => {
  state.checking = true;
  return loadTickets()
    .then(() => {
      document.querySelector('#repair-error')?.remove();
      setAccess(true);
      switchTab(sessionStorage.getItem(TAB_STORAGE) || 'add');
    })
    .catch((error) => {
      // A wrong PIN already went back to the login. Too many tries: say so there.
      if (error.auth) return;
      if (error.status === 429) return showAuth(error.message);
      // No internet or a server error: the PIN stays saved and the page offers to try again.
      authCard.hidden = true;
      authCard.style.display = 'none';
      let box = document.querySelector('#repair-error');
      if (!box) {
        box = Object.assign(document.createElement('div'), { id: 'repair-error' });
        authCard.after(box);
      }
      showError(box, error.message, openWorkspace);
    })
    .finally(() => {
      state.checking = false;
    });
};
const repairPinComplete = (pin, remember) => {
  state.pin = pin;
  const store = remember ? localStorage : sessionStorage;
  store.setItem(PIN_STORAGE, pin);
  openWorkspace();
};
const pinBox = pinLogin(authCard, { page: 'Reparații', focus: false, onComplete: repairPinComplete });
const statusFilter = document.querySelector('#status-filter');
const showGreeting = (me, count) => {
  if (!me) return teamUser();
  const sub =
    count === 1
      ? 'Avem un dispozitiv în listă.'
      : count
        ? 'Avem ' + count + ' dispozitive în listă.'
        : 'Nu avem dispozitive în listă acum.';
  teamUser(
    niceName(me.name) || 'echipa',
    () => {
      showAuth('');
      window.location.reload();
    },
    sub
  );
};
const loadTickets = async () => {
  if (!state.pin) {
    showAuth();
    return;
  }
  const asked = ++state.asked;
  try {
    const data = await api({
      action: 'repairs',
      q: document.querySelector('#search-query').value.trim(),
      status: statusFilter.value,
    });
    if (asked !== state.asked) return;
    state.tickets = data.tickets || [];
    state.sms = !!data.sms;
    showGreeting(data.me, state.tickets.length);
    if (!statusFilter.options.length || statusFilter.options.length === 1) {
      (data.statuses || []).forEach((status) =>
        statusFilter.add(new Option(status.replace('În așteptarea aprobării', 'Așteaptă aprobare'), status))
      );
    }
    renderList();
  } catch (error) {
    document.querySelector('#ticket-list').innerHTML = '<p class="form-error">' + esc(error.message) + '</p>';
    throw error;
  }
};
const markSelected = () => {
  const active = state.editingId || state.selected?.id || '';
  ticketList.querySelectorAll('.rp-row').forEach((row) => {
    const on = row.dataset.ticketId === active;
    row.classList.toggle('is-selected', on);
    row.classList.toggle('is-editing', on && row.dataset.ticketId === state.editingId);
  });
};
// ---------- the list: tabs by the day the phone was received, search, status ----------
const ticketDetail = document.querySelector('#ticket-detail');
const ticketList = document.querySelector('#ticket-list');
const DAYS = [
  ['today', 'Azi', 0],
  ['week', '7 zile', 6],
  ['month', '30 zile', 29],
  ['all', 'Toate', null],
];
// Status → [colour, closed]. Closed repairs no longer count days.
const STATUS = {
  Primit: ['#c9ccd2'],
  'În diagnosticare': ['#a5b4fc'],
  'În așteptarea aprobării': ['#fbbf24'],
  'În reparație': ['#22e6df'],
  Gata: ['#34d399'],
  Predat: ['#ffd400', true],
  Anulat: ['#f87171', true],
  Arhivat: ['#f87171', true],
};
const statusPill = (status) =>
  `<span class="status-pill" style="--c:${STATUS[status]?.[0] || '#c9ccd2'}">${esc(status)}</span>`;
const received = (ticket) => todayLocal(new Date(ticket.createdAt));
const shortDay = (iso) =>
  new Intl.DateTimeFormat('ro-MD', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(iso + 'T12:00:00Z')
  );
const ageText = (ticket) => {
  if (STATUS[ticket.status]?.[1]) return '';
  const n = Math.round((Date.parse(todayLocal()) - Date.parse(received(ticket))) / 86400000);
  return n <= 0 ? ' · azi' : n === 1 ? ' · de ieri' : ` · de ${n}${n % 100 === 0 || n % 100 > 19 ? ' de' : ''} zile`;
};
const inPeriod = (ticket, back) => back === null || received(ticket) >= addDays(todayLocal(), -back);
const placeDetail = () => {
  const row = [...ticketList.querySelectorAll('[data-ticket-id]')].find(
    (item) => item.dataset.ticketId === state.selected?.id
  );
  ticketDetail.hidden = !row;
  if (row) row.append(ticketDetail);
  ticketList.querySelectorAll('[data-do=open]').forEach((button) => {
    const open = button.closest('[data-ticket-id]') === row;
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Închide' : 'Detalii';
  });
};
const renderList = () => {
  ticketDetail.remove(); // the list is rewritten below; the open ticket is put back afterwards
  document.querySelector('#ticket-days').innerHTML = DAYS.map(
    ([key, name, back]) =>
      `<button type="button" data-days="${key}" aria-pressed="${key === state.days}">${name} <i>${state.tickets.filter((t) => inPeriod(t, back)).length}</i></button>`
  ).join('');
  const back = DAYS.find(([key]) => key === state.days)[2];
  const shown = state.tickets
    .filter((t) => inPeriod(t, back))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  ticketList.innerHTML = shown.length
    ? shown
        .map(
          (t) => `<article class="rp-row" data-ticket-id="${esc(t.id)}">
  <div class="rp-code"><b>${esc(t.ticketCode)}</b><small>${esc(shortDay(received(t)) + ageText(t))}</small></div>
  <div class="rp-device"><b>${esc(t.brand + ' ' + t.model)}</b><small>${esc(t.issue)}</small></div>
  <div class="rp-client"><b>${esc(t.clientName)}</b><small>${esc(t.clientPhone)}</small></div>
  ${statusPill(t.status)}
  <div class="rp-acts"><button type="button" class="main" data-do="status">Schimbă status</button><button type="button" data-do="sms">SMS</button><button type="button" data-do="open">Detalii</button></div>
</article>`
        )
        .join('')
    : `<p class="rp-empty">${state.tickets.length ? 'Niciun dispozitiv preluat în această perioadă.' : 'Niciun dispozitiv găsit.'}</p>`;
  if (state.selected && !shown.some((item) => item.id === state.selected.id)) {
    state.selected = null;
    ticketDetail.innerHTML = '';
  }
  placeDetail();
  markSelected();
};
ticketList.addEventListener('click', (event) => {
  const button = event.target.closest('[data-do]');
  const ticket = state.tickets.find((t) => t.id === button?.closest('[data-ticket-id]').dataset.ticketId);
  if (!ticket) return;
  if (button.dataset.do === 'status') return openStatusDialog(ticket);
  if (button.dataset.do === 'sms') return shareTicket(ticket, 'sms');
  const close = state.selected?.id === ticket.id && !ticketDetail.hidden;
  state.selected = close ? null : ticket;
  if (close) placeDetail();
  else renderDetail(ticket);
  markSelected();
});
document.querySelector('#ticket-days').addEventListener('click', (event) => {
  const button = event.target.closest('[data-days]');
  if (!button) return;
  state.days = button.dataset.days;
  renderList();
  document.querySelector(`[data-days=${state.days}]`).focus();
});
const renderDetail = (ticket) => {
  const detail = ticketDetail;
  detail.innerHTML = `
<div class="detail-head"><div><p class="kicker">TICKET</p><h3>${esc(ticket.ticketCode)}</h3><p class="form-message">Creat ${esc(fmtDate(ticket.createdAt))} · actualizat ${esc(fmtDate(ticket.updatedAt))}</p></div></div>
<div class="detail-actions"><button class="primary" id="detail-status" type="button">Schimbă status</button><button class="secondary" id="detail-edit" type="button">Editează</button></div>
<div class="detail-grid"><div class="detail-cell"><small>Client</small><b>${esc(ticket.clientName)}</b></div><div class="detail-cell"><small>Telefon</small><b>${esc(ticket.clientPhone)}</b></div><div class="detail-cell"><small>Dispozitiv</small><b>${esc(ticket.brand + ' ' + ticket.model)}</b></div><div class="detail-cell"><small>IMEI</small><b>${esc(ticket.imei)}</b></div><div class="detail-cell"><small>Problemă</small><b>${esc(ticket.issue)}</b></div><div class="detail-cell"><small>Preț aproximativ</small><b>${esc(lei(ticket.priceEstimate))}</b></div>${ticket.notes ? `<div class="detail-cell notes"><small>Notițe interne</small><b>${esc(ticket.notes)}</b></div>` : ''}</div>
<div class="share-actions"><button data-share="copy">Copiază</button><button data-share="whatsapp">WhatsApp</button><button data-share="viber">Viber</button><button data-share="sms">SMS clientului</button><button data-share="print">Imprimă / PDF</button></div>
<details class="audit"><summary>Vezi istoricul acțiunilor</summary><div class="audit-list" id="audit-list">Se încarcă…</div></details>`;
  detail.querySelector('#detail-edit').addEventListener('click', () => fillForm(ticket));
  detail.querySelector('#detail-status').addEventListener('click', () => openStatusDialog(ticket));
  detail
    .querySelectorAll('[data-share]')
    .forEach((button) => button.addEventListener('click', () => shareTicket(ticket, button.dataset.share)));
  placeDetail();
  loadAudit(ticket.id);
};
// Every status is one tap away; the three that close a repair are confirmed first.
const CLOSING = {
  Predat: ['Telefonul a fost predat clientului?', 'Codul de deblocare se șterge din ticket.'],
  Anulat: ['Anulezi reparația?', 'Codul de deblocare se șterge din ticket.'],
  Arhivat: ['Arhivezi ticketul?', 'Codul de deblocare se șterge din ticket.'],
};
const openStatusDialog = (ticket) => {
  const dialog = document.createElement('dialog');
  dialog.className = 'mg-dialog rp-status';
  dialog.setAttribute('aria-labelledby', 'rp-status-h');
  const option = (status) =>
    `<button type="submit" value="${esc(status)}" style="--c:${STATUS[status][0]}"${status === ticket.status ? ' class="now" disabled' : ''}>${esc(status)}</button>`;
  const all = Object.keys(STATUS);
  dialog.innerHTML = `<form method="dialog"><h2 id="rp-status-h">Schimbă status</h2><p>${esc([ticket.ticketCode, ticket.brand + ' ' + ticket.model, ticket.clientName].join(' · '))}</p>
    ${all.slice(0, 6).map(option).join('')}<div>${all.slice(6).map(option).join('')}</div><button type="submit" value="" class="cancel">Renunță</button></form>`;
  document.body.append(dialog);
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close(''));
  dialog.addEventListener('close', async () => {
    const status = dialog.returnValue;
    dialog.remove();
    if (!STATUS[status]) return;
    const close = CLOSING[status];
    if (
      close &&
      !(await ask({ title: close[0], text: close[1], ok: 'Da, ' + status.toLowerCase(), danger: status !== 'Predat' }))
    )
      return;
    changeStatus(ticket, status);
  });
  dialog.showModal();
};
const changeStatus = async (ticket, status) => {
  try {
    const data = await api({ action: 'repairs' }, { body: { action: 'status', id: ticket.id, status } });
    if (state.selected?.id === ticket.id) {
      state.selected = data.ticket;
      renderDetail(data.ticket);
    }
    notify('Status salvat: ' + data.ticket.status);
    await loadTickets();
  } catch (error) {
    notify(error.message, { error: true });
  }
};
const loadAudit = async (id) => {
  const data = await api({ action: 'repairs', mode: 'audit', id }).catch(() => null);
  if (!data) return;
  const list = ticketDetail.querySelector('#audit-list');
  if (list)
    list.innerHTML =
      (data.audit || [])
        .map(
          (item) =>
            '<div class="audit-item"><b>' +
            esc(item.action) +
            (item.field_name ? ' · ' + esc(item.field_name) : '') +
            '</b><small>' +
            esc(item.actor_name) +
            ' · ' +
            esc(fmtDate(item.created_at)) +
            (item.new_value ? ' · ' + esc(item.new_value) : '') +
            '</small></div>'
        )
        .join('') || 'Nu există acțiuni.';
};
const shareText = (ticket) =>
  [
    'MAGNET · REPARAȚII',
    '',
    'Ticket: ' + ticket.ticketCode,
    'Dispozitiv: ' + ticket.brand + ' ' + ticket.model,
    'Problemă: ' + ticket.issue,
    'Preț estimativ: ' + lei(ticket.priceEstimate),
    'Status: ' + ticket.status,
  ].join('\n');
// Conditions from the approved PDF (one item per line). Printed under the signatures.
const WARRANTY_TERMS = [
  'Clientul confirmă corectitudinea datelor și defectul reclamat.',
  'Starea dispozitivului la predare este consemnată pe față.',
  'Accesoriile predate sunt indicate în formular.',
  'Diagnosticarea poate necesita deschiderea dispozitivului.',
  'Reparația se efectuează după acceptarea costului de către client.',
  'Orice cost suplimentar necesită acordul clientului.',
  'Clientul este încurajat să salveze datele înainte de reparație.',
  'Intervenția poate implica riscul pierderii datelor sau setărilor.',
  'Garanția se acordă pentru lucrarea și piesele înlocuite, conform legii.',
  'Clientul verifică dispozitivul și accesoriile la ridicare.',
];
const WARRANTY_CLOSING =
  'Prin semnarea fișei pe față, clientul confirmă că a luat cunoștință de condițiile de mai sus.';
const printTicket = (ticket) => {
  let sheet = document.querySelector('#print-sheet');
  if (!sheet) {
    sheet = document.createElement('section');
    sheet.id = 'print-sheet';
    sheet.setAttribute('aria-hidden', 'true');
    document.body.append(sheet);
  }
  const row = (label, value) => (value ? '<tr><th>' + esc(label) + '</th><td>' + esc(value) + '</td></tr>' : '');
  const created = ticket.createdAt ? new Date(ticket.createdAt) : null;
  const day = created
    ? new Intl.DateTimeFormat('ro-MD', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        timeZone: 'Europe/Chisinau',
      }).format(created)
    : '';
  const hour = created
    ? new Intl.DateTimeFormat('ro-MD', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Chisinau' }).format(
        created
      )
    : '';
  const box = (label, value, cls = '') =>
    '<div class="f ' + cls + '"><small>' + esc(label) + '</small><b>' + esc(value || '') + '</b></div>';
  sheet.innerHTML =
    '<header><img src="../assets/magnet-logo.jpg" alt="" width="40" height="40"><div><b>MAGNET · FIȘĂ SERVICE</b><small>Primire dispozitiv în reparație</small></div></header><div class="grid g3">' +
    box('Nr. fișă', ticket.ticketCode) +
    box('Data', day) +
    box('Ora', hour) +
    '</div><div class="grid g2">' +
    box('Nume client', ticket.clientName) +
    box('Telefon contact', ticket.clientPhone) +
    '</div><h2>Dispozitiv</h2><div class="grid g3">' +
    box('Marcă', ticket.brand) +
    box('Model', ticket.model) +
    box('Culoare', '') +
    '</div><div class="grid g1">' +
    box('IMEI / Serie', [ticket.imei, ticket.serial].filter(Boolean).join(' / ')) +
    '</div><h2>Defect reclamat de client</h2><div class="grid g1">' +
    box('', ticket.issue, 'tall') +
    '</div><h2>Stare la predare</h2><div class="grid g1">' +
    box('Observații / deteriorări', ticket.condition, 'tall') +
    '</div><h2>Accesorii predate</h2><div class="grid g2">' +
    box('Accesorii', ticket.accessories || 'Fără') +
    box('Preț estimativ', ticket.priceEstimate ? lei(ticket.priceEstimate) : '') +
    '</div><div class="signs"><span>Semnătura clientului la predare<br><i>Semnătura confirmă datele și condițiile de mai jos.</i></span><span>Semnătura consultantului</span></div><section class="terms"><h2>Condiții de primire și reparație</h2><ol>' +
    WARRANTY_TERMS.map((t) => '<li>' + esc(t) + '</li>').join('') +
    '</ol><p>' +
    esc(WARRANTY_CLOSING) +
    '</p></section><footer>MAGNET • ORHEI · str. M. Eminescu 3 · O.K. Market, str. Unirii 57 · +373 696 69 900</footer>';
  document.body.classList.add('printing-ticket');
  const done = () => {
    document.body.classList.remove('printing-ticket');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
};
const smsPhone = (value) => {
  const d = String(value || '').replace(/\D/g, '');
  if (d.startsWith('373')) return '+' + d;
  if (d.length === 9 && d.startsWith('0')) return '+373' + d.slice(1);
  if (d.length === 8) return '+373' + d;
  return d;
};
const smsLatin = (text) =>
  String(text)
    .replace(
      /[ăâîșşțţĂÂÎȘŞȚŢ]/g,
      (ch) =>
        ({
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
        })[ch]
    )
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, '-');
const smsText = (ticket) => {
  const name = String(ticket.clientName || '')
    .trim()
    .split(/\s+/)[0];
  const device = (ticket.brand + ' ' + ticket.model).trim();
  const hi = 'Buna ziua' + (name ? ', ' + name : '') + '!';
  const tel = 'Tel: 069669900';
  const tk = 'Nr. ticket: ' + ticket.ticketCode;
  const price = Number(ticket.priceEstimate) || 0;
  const lines = {
    Primit: [hi, 'Am primit ' + device + ' in reparatie.', tk, 'Va anuntam cand e gata.', tel],
    'În diagnosticare': [hi, device + ' este in diagnosticare.', tk, 'Va anuntam pretul in curand.', tel],
    'În așteptarea aprobării': [
      hi,
      device + ': diagnosticul e gata.',
      price ? 'Pret reparatie: ' + price + ' lei.' : 'Va sunam pentru pret.',
      'Confirmati la 069669900.',
      tk,
    ],
    'În reparație': [hi, device + ' este in reparatie.', tk, 'Va anuntam cand e gata.', tel],
    Gata: [hi, device + ' e gata, il puteti ridica.', tk, 'Va asteptam la MAGNET.', tel],
    Anulat: [hi, device + ': reparatia a fost anulata.', tk, 'Va rugam sa ne contactati.', tel],
  }[ticket.status] || [hi, device + ': status ' + ticket.status + '.', tk, tel];
  return smsLatin(['MAGNET Orhei', ...lines].join('\n'));
};
const GSM = /^[A-Za-z0-9 @£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\\[~\]|€]*$/;
const smsCount = (text) => {
  const gsm = GSM.test(text);
  const len = gsm ? [...text].reduce((n, ch) => n + ('^{}\\[~]|€'.includes(ch) ? 2 : 1), 0) : text.length;
  const one = gsm ? 160 : 70,
    many = gsm ? 153 : 67;
  return { len, gsm, parts: len === 0 ? 0 : len <= one ? 1 : Math.ceil(len / many) };
};
const openSmsDialog = (ticket) => {
  let dlg = document.querySelector('#sms-dialog');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'sms-dialog';
    dlg.className = 'sms-dialog';
    dlg.innerHTML =
      '<form method="dialog" class="sms-box"><h3>SMS către client</h3><p class="sms-to" id="sms-to"></p><label class="sms-label" for="sms-text">Textul mesajului</label><textarea id="sms-text" rows="6" maxlength="480"></textarea><p class="sms-meta" id="sms-meta"></p><p class="sms-error" id="sms-error" role="alert"></p><div class="sms-actions"><button type="button" class="sms-reset" id="sms-reset">Text inițial</button><span></span><button type="button" class="sms-cancel" id="sms-cancel">Renunță</button><button type="button" class="primary" id="sms-send">Trimite SMS</button></div></form>';
    document.body.append(dlg);
    const area = dlg.querySelector('#sms-text');
    const meta = () => {
      const c = smsCount(smsLatin(area.value));
      dlg.querySelector('#sms-meta').textContent =
        c.len +
        ' caractere · ' +
        c.parts +
        ' SMS' +
        (c.parts > 1 ? ' (se plătește fiecare)' : '') +
        (c.gsm ? '' : ' · conține caractere speciale, un SMS are doar 70');
    };
    area.addEventListener('input', meta);
    dlg.meta = meta;
    dlg.querySelector('#sms-cancel').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  }
  const area = dlg.querySelector('#sms-text'),
    send = dlg.querySelector('#sms-send'),
    err = dlg.querySelector('#sms-error');
  dlg.querySelector('#sms-to').textContent =
    ticket.clientName + ' · ' + smsPhone(ticket.clientPhone) + ' · ' + ticket.ticketCode;
  area.value = smsText(ticket);
  err.textContent = '';
  send.disabled = false;
  send.textContent = 'Trimite SMS';
  dlg.meta();
  dlg.querySelector('#sms-reset').onclick = () => {
    area.value = smsText(ticket);
    dlg.meta();
    area.focus();
  };
  send.onclick = async () => {
    const text = smsLatin(area.value).trim();
    if (!text) {
      err.textContent = 'Scrie textul mesajului.';
      return;
    }
    send.disabled = true;
    send.textContent = 'Se trimite…';
    err.textContent = '';
    try {
      const data = await api({ action: 'repairs' }, { body: { action: 'sms', id: ticket.id, text } });
      send.textContent = 'Trimis ✓';
      loadAudit(ticket.id);
      setTimeout(() => dlg.close(), 900);
    } catch (error) {
      err.textContent = error.message;
      send.disabled = false;
      send.textContent = 'Trimite SMS';
    }
  };
  dlg.showModal();
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
};
const shareTicket = async (ticket, type) => {
  const text = shareText(ticket);
  if (type === 'copy') {
    await navigator.clipboard?.writeText(text);
    return;
  }
  if (type === 'whatsapp') window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  if (type === 'viber') window.location.href = 'viber://forward?text=' + encodeURIComponent(text);
  if (type === 'sms') {
    if (state.sms) {
      openSmsDialog(ticket);
      return;
    }
    const phone = smsPhone(ticket.clientPhone);
    window.location.href =
      'sms:' +
      phone +
      (/iPhone|iPad|Mac/.test(navigator.userAgent) ? '&' : '?') +
      'body=' +
      encodeURIComponent(smsText(ticket));
  }
  if (type === 'print') printTicket(ticket);
};
// Search while typing; an older answer never replaces a newer one (see loadTickets).
let searchTimer = 0;
document.querySelector('#search-query').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadTickets().catch(() => {}), 350);
});
statusFilter.addEventListener('change', () => loadTickets().catch(() => {}));
const publicQuery = new URLSearchParams(location.search);
if (publicQuery.get('public') === '1') switchTab('devices');
if (/^#(add|devices|status|guide)$/.test(location.hash)) sessionStorage.setItem(TAB_STORAGE, location.hash.slice(1));
if (state.pin) openWorkspace();
else showAuth();
