import { API, esc, teamUser } from '../assets/js/common.mjs?v=86c41418e6';
import { storeHours } from '../assets/js/store-hours.mjs?v=cda8132d51';
import { setupPinInput } from '../assets/js/pin-input.mjs?v=f681a0020c';
const KEY_STORAGE = 'magnet-dashboard-key';
const PIN_STORAGE = 'magnet-repair-pin';
const TAB_STORAGE = 'magnet-repair-active-tab';
const tabButtons = [...document.querySelectorAll('.tab')];
const panels = [...document.querySelectorAll('.panel')];
const authCard = document.querySelector('#auth-card');
const repairTabs = document.querySelector('#repair-tabs');
const repairWorkspace = document.querySelector('#repair-workspace');
const logoutButton = document.querySelector('#repair-logout');
const state = {
  key: sessionStorage.getItem(KEY_STORAGE) || localStorage.getItem(KEY_STORAGE) || '',
  pin: sessionStorage.getItem(PIN_STORAGE) || localStorage.getItem(PIN_STORAGE) || '',
  editingId: '',
  tickets: [],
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
  if (logoutButton) logoutButton.hidden = true; // logout lives in the header (teamUser)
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
  document.querySelector('#repair-greet')?.setAttribute('hidden', '');
  state.pin = '';
  sessionStorage.removeItem(PIN_STORAGE);
  localStorage.removeItem(PIN_STORAGE);
  sessionStorage.removeItem(TAB_STORAGE);
  setAccess(false);
  switchTab('add');
  authCard.hidden = false;
  document.querySelector('#auth-error').textContent = message;
  const input = document.querySelector('#staff-pin');
  if (input) {
    input.value = '';
    input.focus();
  }
};
logoutButton?.addEventListener('click', (event) => {
  event.preventDefault();
  showAuth('');
  window.location.reload();
});
const api = async (params, options = {}) => {
  const url = new URL(API);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const headers = {
    Accept: 'application/json',
    'X-Dashboard-Key': state.key,
    'X-Staff-Pin': state.pin,
    ...(options.headers || {}),
  };
  const response = await fetch(url, { ...options, headers, cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    showAuth(data.error || 'Autentificare necesară.');
    throw new Error(data.error || 'Autentificare necesară.');
  }
  if (!response.ok) throw new Error(data.error || 'Eroare la conectarea cu serverul.');
  return data;
};
const switchTab = (name) => {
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
  if (next === 'status' || next === 'devices') loadTickets();
};
// Tabs get their own address (#devices, #status…), so the browser Back button returns to the previous tab.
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
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: state.editingId ? 'update' : 'create',
          ...(state.editingId ? { id: state.editingId } : {}),
          ...payload,
        }),
      }
    );
    const ticket = data.ticket;
    document.querySelector('#form-message').textContent = state.editingId
      ? 'Modificările au fost salvate.'
      : 'Ticket ' + ticket.ticketCode + ' a fost creat.';
    state.selected = ticket;
    resetForm();
    renderDetail(ticket);
    switchTab('status');
    await loadTickets();
  } catch (error) {
    document.querySelector('#form-message').textContent = error.message;
  }
});
const repairPinComplete = (pin, remember) => {
  state.pin = pin;
  state.checking = true;
  const store = remember ? localStorage : sessionStorage;
  store.setItem(PIN_STORAGE, pin);
  loadTickets()
    .then(() => {
      setAccess(true);
      switchTab(sessionStorage.getItem(TAB_STORAGE) || 'add');
    })
    .catch((error) => showAuth(error.message))
    .finally(() => {
      state.checking = false;
    });
};
const statusFilter = document.querySelector('#status-filter');
const niceName = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
const showGreeting = (me, count) => {
  const box = document.querySelector('#repair-greet');
  if (!box) return;
  if (!me) {
    box.hidden = true;
    teamUser();
    return;
  }
  const name = niceName(me.name);
  teamUser(name || 'echipa', () => {
    showAuth('');
    window.location.reload();
  });
  document.querySelector('#repair-greet-name').textContent = name ? 'Salut, ' + name + '!' : 'Salut!';
  document.querySelector('#repair-greet-sub').textContent =
    count === 1
      ? 'Avem un dispozitiv în listă.'
      : count
        ? 'Avem ' + count + ' dispozitive în listă.'
        : 'Nu avem dispozitive în listă acum.';
  box.hidden = false;
};
const loadTickets = async () => {
  if (!state.pin) {
    showAuth();
    return;
  }
  try {
    const data = await api({
      action: 'repairs',
      q: document.querySelector('#search-query').value.trim(),
      status: statusFilter.value,
    });
    state.tickets = data.tickets || [];
    state.sms = !!data.sms;
    showGreeting(data.me, state.tickets.length);
    if (!statusFilter.options.length || statusFilter.options.length === 1) {
      (data.statuses || []).forEach((status) => statusFilter.add(new Option(status, status)));
    }
    renderList();
  } catch (error) {
    document.querySelector('#ticket-list').innerHTML = '<p class="form-error">' + esc(error.message) + '</p>';
    throw error;
  }
};
const markSelected = () => {
  const active = state.editingId || state.selected?.id || '';
  document.querySelectorAll('.ticket-row[data-ticket-id]').forEach((row) => {
    const on = row.dataset.ticketId === active;
    row.classList.toggle('is-selected', on);
    row.classList.toggle('is-editing', on && row.dataset.ticketId === state.editingId);
    row.setAttribute('aria-pressed', String(on));
  });
};
const renderList = () => {
  const lists = [document.querySelector('#ticket-list'), document.querySelector('#device-list')].filter(Boolean);
  if (!state.tickets.length) {
    lists.forEach(
      (list) => (list.innerHTML = '<div class="soft-note">Nu există dispozitive pentru criteriul ales.</div>')
    );
    return;
  }
  const markup =
    '<div class="ticket-table" role="table"><div class="ticket-table-head" role="row"><span>Nr. ticket</span><span>Nume client</span><span>Telefon</span><span>Problema</span><span>Model telefon</span><span>Status</span><span></span></div>' +
    state.tickets
      .map(
        (ticket) =>
          '<div class="ticket-row" role="button" tabindex="0" data-ticket-id="' +
          esc(ticket.id) +
          '"><span class="ticket-cell ticket-code" data-label="Nr. ticket"><strong>' +
          esc(ticket.ticketCode) +
          '</strong></span><span class="ticket-cell" data-label="Nume client">' +
          esc(ticket.clientName) +
          '</span><span class="ticket-cell ticket-phone" data-label="Telefon">' +
          esc(ticket.clientPhone) +
          '</span><span class="ticket-cell ticket-issue" data-label="Problema">' +
          esc(ticket.issue) +
          '</span><span class="ticket-cell" data-label="Model telefon">' +
          esc(ticket.brand + ' ' + ticket.model) +
          '</span><span class="ticket-cell ticket-status" data-label="Status"><span class="status-pill">' +
          esc(ticket.status) +
          '</span></span><span class="ticket-cell ticket-sms"><button type="button" class="row-sms" data-sms-id="' +
          esc(ticket.id) +
          '" aria-label="Trimite SMS lui ' +
          esc(ticket.clientName) +
          '">SMS</button></span></div>'
      )
      .join('') +
    '</div>';
  lists.forEach((list) => {
    list.innerHTML = markup;
    list.querySelectorAll('[data-sms-id]').forEach((button) =>
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const ticket = state.tickets.find((item) => item.id === button.dataset.smsId);
        if (ticket) shareTicket(ticket, 'sms');
      })
    );
    list.querySelectorAll('[data-ticket-id]').forEach((button) =>
      button.addEventListener('keydown', (event) => {
        if (event.target === button && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          button.click();
        }
      })
    );
    list.querySelectorAll('[data-ticket-id]').forEach((button) =>
      button.addEventListener('click', () => {
        const ticket = state.tickets.find((item) => item.id === button.dataset.ticketId);
        if (ticket) {
          state.selected = ticket;
          renderDetail(ticket);
          markSelected();
        }
      })
    );
  });
  if (state.selected && !state.tickets.some((item) => item.id === state.selected.id)) {
    state.selected = null;
    const detail = document.querySelector('#ticket-detail');
    if (detail) {
      detail.hidden = true;
      detail.innerHTML = '';
    }
  }
  markSelected();
};
const renderDetail = (ticket) => {
  const detail = document.querySelector('#ticket-detail');
  detail.hidden = false;
  detail.innerHTML = `
<div class="detail-head"><div><p class="kicker">TICKET</p><h3>${esc(ticket.ticketCode)}</h3><p class="form-message">Creat ${esc(fmtDate(ticket.createdAt))} · actualizat ${esc(fmtDate(ticket.updatedAt))}</p></div><span class="status-pill">${esc(ticket.status)}</span></div>
<div class="detail-grid"><div class="detail-cell"><small>Client</small><b>${esc(ticket.clientName)}</b></div><div class="detail-cell"><small>Telefon</small><b>${esc(ticket.clientPhone)}</b></div><div class="detail-cell"><small>Dispozitiv</small><b>${esc(ticket.brand + ' ' + ticket.model)}</b></div><div class="detail-cell"><small>IMEI</small><b>${esc(ticket.imei)}</b></div><div class="detail-cell"><small>Problemă</small><b>${esc(ticket.issue)}</b></div><div class="detail-cell"><small>Preț aproximativ</small><b>${esc(Number(ticket.priceEstimate || 0).toLocaleString('ro-MD') + ' lei')}</b></div></div>
<div class="detail-actions"><label>Schimbă statutul<select id="detail-status">${stateStatusOptions(ticket.status)}</select></label><button class="primary" id="detail-edit" type="button">Editează</button></div>
<div class="share-actions"><button data-share="copy">Copiază</button><button data-share="whatsapp">WhatsApp</button><button data-share="viber">Viber</button><button data-share="sms">SMS clientului</button><button data-share="print">Imprimă / PDF</button></div>
<details class="audit"><summary>Vezi istoricul acțiunilor</summary><div class="audit-list" id="audit-list">Se încarcă…</div></details>`;
  detail.querySelector('#detail-edit').addEventListener('click', () => fillForm(ticket));
  detail
    .querySelector('#detail-status')
    .addEventListener('change', (event) => changeStatus(ticket, event.target.value));
  detail
    .querySelectorAll('[data-share]')
    .forEach((button) => button.addEventListener('click', () => shareTicket(ticket, button.dataset.share)));
  loadAudit(ticket.id);
};
const stateStatusOptions = (current) =>
  ['Primit', 'În diagnosticare', 'În așteptarea aprobării', 'În reparație', 'Gata', 'Predat', 'Anulat', 'Arhivat']
    .map(
      (status) =>
        '<option value="' +
        esc(status) +
        '"' +
        (status === current ? ' selected' : '') +
        '>' +
        esc(status) +
        '</option>'
    )
    .join('');
const changeStatus = async (ticket, status) => {
  try {
    const data = await api(
      { action: 'repairs' },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'status', id: ticket.id, status }),
      }
    );
    state.selected = data.ticket;
    renderDetail(data.ticket);
    await loadTickets();
  } catch (error) {
    alert(error.message);
  }
};
const loadAudit = async (id) => {
  const data = await api({ action: 'repairs', mode: 'audit', id }).catch(() => null);
  if (!data) return;
  const list = document.querySelector('#audit-list');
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
    'Preț estimativ: ' + Number(ticket.priceEstimate || 0).toLocaleString('ro-MD') + ' lei',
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
    box('Preț estimativ', ticket.priceEstimate ? Number(ticket.priceEstimate).toLocaleString('ro-MD') + ' lei' : '') +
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
      const data = await api(
        { action: 'repairs' },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'sms', id: ticket.id, text }),
        }
      );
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
document.querySelector('#search-button').addEventListener('click', loadTickets);
document.querySelector('#refresh-button').addEventListener('click', loadTickets);
document.querySelector('#devices-refresh-button')?.addEventListener('click', loadTickets);
document.querySelector('#search-query').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') loadTickets();
});
statusFilter.addEventListener('change', loadTickets);
const publicQuery = new URLSearchParams(location.search);
if (publicQuery.get('public') === '1') switchTab('status');
setupPinInput({
  inputId: 'staff-pin',
  cellsId: 'staff-pin-cells',
  eyeId: 'pin-eye',
  formId: 'auth-form',
  rememberId: 'remember-login',
  onComplete: repairPinComplete,
});
if (/^#(add|devices|status|guide)$/.test(location.hash)) sessionStorage.setItem(TAB_STORAGE, location.hash.slice(1));
if (state.pin) {
  loadTickets()
    .then(() => {
      setAccess(true);
      switchTab(sessionStorage.getItem(TAB_STORAGE) || 'add');
    })
    .catch(() => showAuth());
} else showAuth();
