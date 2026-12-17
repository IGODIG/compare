// Raport Z: the consultant enters today's Z report (PIN); the admin sees and corrects everything (dashboard password).
import { API, esc } from '../assets/js/common.mjs?v=22e0baaf00';
import { setupPinInput } from '../assets/js/pin-input.mjs?v=f681a0020c';

const $ = (s) => document.querySelector(s);
const view = $('#view');
const PIN_KEY = 'salary-pin'; // same personal PIN as Salariu
const ADMIN_KEY = 'magnet-dashboard-key'; // same password as Vânzări
const read = (k) => localStorage.getItem(k) || sessionStorage.getItem(k) || '';
const forget = (k) => {
  localStorage.removeItem(k);
  sessionStorage.removeItem(k);
};
const keep = (k, v, remember) => (remember ? localStorage : sessionStorage).setItem(k, v);

const state = {
  role: localStorage.getItem('z-role') || '',
  store: localStorage.getItem('z-store') || 'M1',
  data: null,
  error: '',
  msg: '',
  // admin filters
  fStore: '',
  fPeriod: '365',
  fPerson: '',
  day: '',
  editing: '',
  history: null,
  adding: false,
  showAll: false,
};

const lei = (n) => (Number(n) || 0).toLocaleString('ro-MD', { maximumFractionDigits: 2 }) + ' lei';
const fmtDate = (d) => (d ? d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) : '');
const WEEK = ['dum', 'lun', 'mar', 'mie', 'joi', 'vin', 'sâm'];
const weekday = (d) => WEEK[new Date(d + 'T12:00:00Z').getUTCDay()];
const addDays = (date, n) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const MONTHS = ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Fiscal limits: 365-day ceiling for both stores and the daily Z plan per store.
const CEILING = 1500000;
const DAILY_PLAN = { M1: 2000, M2: 1500 };
function fiscalHtml(d) {
  const from365 = addDays(d.today, -364);
  const inYear = d.reports.filter((r) => r.report_date >= from365 && r.report_date <= d.today);
  const cur = sum(inYear);
  const pct = Math.min(100, (cur / CEILING) * 100);
  const left = CEILING - cur;
  const ceil = `<section class="zr-card zr-ceiling${cur >= CEILING ? ' over' : ''}">
    <div class="zr-head"><h2>Plafon fiscal · ultimele 365 de zile</h2><span class="muted">${esc(fmtDate(from365))} – ${esc(fmtDate(d.today))} · ambele magazine</span></div>
    <div class="zr-ceil-nums"><div><span>Curent</span><b>${esc(lei(cur))}</b></div><div><span>Plafon</span><b>${esc(lei(CEILING))}</b></div><div><span>${left >= 0 ? 'Mai rămân' : 'Depășit cu'}</span><b>${esc(lei(Math.abs(left)))}</b></div></div>
    <div class="zr-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><i style="width:${pct.toFixed(1)}%"></i><em>${pct.toFixed(1)}%</em></div>
    <p class="muted" style="margin:8px 0 0">Plan fiscal: M1 ${esc(lei(DAILY_PLAN.M1))}/zi + M2 ${esc(lei(DAILY_PLAN.M2))}/zi = ${esc(lei((DAILY_PLAN.M1 + DAILY_PLAN.M2) * 365))} pe an.</p>
  </section>`;
  const monthStart = d.today.slice(0, 8) + '01';
  const dayN = Number(d.today.slice(8, 10));
  const last30 = addDays(d.today, -29);
  const plan = Object.entries(d.stores)
    .map(([k, name]) => {
      const p = DAILY_PLAN[k] || 0;
      const rs = d.reports.filter((r) => keyOf(r) === k);
      const today = sum(rs.filter((r) => r.report_date === d.today));
      const last = rs.filter((r) => r.report_date < d.today).slice(-1)[0];
      const lastDay = last ? sum(rs.filter((r) => r.report_date === last.report_date)) : 0;
      const mtd = sum(rs.filter((r) => r.report_date >= monthStart));
      const avg30 = sum(rs.filter((r) => r.report_date >= last30)) / 30;
      const cell = (v, target) => {
        const ok = v <= target;
        return `<td class="n ${ok ? 'ok' : 'bad'}">${esc(lei(Math.round(v)))}<small>${ok ? '' : ' +' + esc(lei(Math.round(v - target)))}</small></td>`;
      };
      return `<tr><td><b>${esc(name)}</b></td><td class="n">${esc(lei(p))}</td><td class="n">${today ? esc(lei(today)) : '<span class="muted">nu e introdus</span>'}</td>${last ? cell(lastDay, p).replace('<td class="n', `<td title="${esc(fmtDate(last.report_date))}" class="n`) : '<td class="n">—</td>'}${cell(avg30, p)}${cell(mtd, p * dayN)}</tr>`;
    })
    .join('');
  return (
    ceil +
    `<section class="zr-card"><div class="zr-head"><h2>Plan fiscal pe zi</h2><span class="muted">roșu = peste plan</span></div><div class="zr-scroll"><table class="zr-table zr-plan"><thead><tr><th>Magazin</th><th class="n">Plan / zi</th><th class="n">Azi</th><th class="n">Ultima zi</th><th class="n">Media 30 zile</th><th class="n">Luna (plan ${dayN} zile)</th></tr></thead><tbody>${plan}</tbody></table></div></section>`
  );
}

// Monthly chart: stacked bars (MAGNET 1 + MAGNET 2), total above each bar, light grid with k labels.
const kLei = (v) => (v >= 1000 ? Math.round(v / 1000) + 'k' : String(Math.round(v)));
function monthChart(vals) {
  const W = 1000,
    H = 280,
    L = 46,
    T = 26,
    B = 34,
    plotH = H - T - B,
    slot = (W - L) / vals.length,
    bw = Math.min(46, slot * 0.58);
  const top = Math.max(1, ...vals.map((v) => v.m1 + v.m2));
  const step = [5000, 10000, 20000, 25000, 50000, 100000].find((x) => top / x <= 5) || 200000;
  const max = Math.ceil(top / step) * step;
  const y = (v) => T + plotH - (v / max) * plotH;
  let g = '';
  for (let v = 0; v <= max; v += step)
    g += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 8}" y="${y(v) + 4}" class="ax" text-anchor="end">${kLei(v)}</text>`;
  const best = Math.max(...vals.map((v) => v.m1 + v.m2));
  const bars = vals
    .map((v, i) => {
      const x = L + slot * i + (slot - bw) / 2,
        t = v.m1 + v.m2,
        h1 = (v.m1 / max) * plotH,
        h2 = (v.m2 / max) * plotH;
      const mo = MONTHS[Number(v.m.slice(5)) - 1];
      return `<g class="mbar${t === best ? ' best' : ''}"><title>${mo} ${v.m.slice(0, 4)} · total ${lei(t)} · M1 ${lei(v.m1)} · M2 ${lei(v.m2)}</title>
        <rect x="${x - 4}" y="${T}" width="${bw + 8}" height="${plotH}" class="hit" rx="8"/>
        ${h1 ? `<rect x="${x}" y="${y(v.m1)}" width="${bw}" height="${h1}" rx="${h2 ? 0 : 6}" class="m1"/>` : ''}
        ${h2 ? `<rect x="${x}" y="${y(t)}" width="${bw}" height="${h2}" rx="6" class="m2"/>` : ''}
        ${h1 && h2 ? `<rect x="${x}" y="${y(v.m1) - 6}" width="${bw}" height="6" class="m2"/>` : ''}
        ${t ? `<text x="${x + bw / 2}" y="${y(t) - 8}" text-anchor="middle" class="val">${kLei(t)}</text>` : ''}
        <text x="${x + bw / 2}" y="${H - 10}" text-anchor="middle" class="ax">${mo}</text></g>`;
    })
    .join('');
  return `<svg class="zr-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Încasări pe luni">${g}${bars}</svg>`;
}

const nice = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/(^|\s)\S/g, (c) => c.toUpperCase());

async function api(params, { body, pin, key } = {}) {
  const u = new URL(API);
  Object.entries(params).forEach(([k, v]) => v != null && v !== '' && u.searchParams.set(k, v));
  const headers = { Accept: 'application/json' };
  if (pin) headers['X-Staff-Pin'] = pin;
  if (key) headers['X-Dashboard-Key'] = key;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(u, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.pinError || d.error || 'Eroare ' + r.status);
    e.status = r.status;
    throw e;
  }
  return d;
}

// Header: greeting + logout button on the right.
function header(name, onLogout) {
  const who = $('#who');
  if (!name) return (who.innerHTML = '');
  who.innerHTML = `<span class="zr-hello">Salut, <b>${esc(name)}</b>!</span><button class="zr-out" id="logout" type="button"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>Ieși</button>`;
  $('#logout').addEventListener('click', onLogout);
}

// ---------- role choice ----------
const ICON_USER =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
const ICON_ADMIN =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><rect x="9" y="11" width="6" height="5" rx="1"/><path d="M10 11V9a2 2 0 0 1 4 0v2"/></svg>';
function renderRoles() {
  header();
  view.classList.add('narrow');
  view.innerHTML = `<div class="zr-roles">
    <div><h1>Raport Z</h1><p class="muted">Alege cum intri.</p></div>
    <button class="zr-role" data-role="consultant">${ICON_USER}<div><b>Consultant</b><span>Acces cu PIN · introduci raportul Z de azi</span></div></button>
    <button class="zr-role" data-role="admin">${ICON_ADMIN}<div><b>Administrator</b><span>Acces cu parola dashboard-ului · vezi și corectezi tot</span></div></button>
  </div>`;
  view.querySelectorAll('[data-role]').forEach((b) =>
    b.addEventListener('click', () => {
      state.role = b.dataset.role;
      localStorage.setItem('z-role', state.role);
      state.error = '';
      start();
    })
  );
}
function backToRoles() {
  state.role = '';
  state.data = null;
  localStorage.removeItem('z-role');
  renderRoles();
}

// ---------- consultant ----------
function renderPin() {
  header();
  view.classList.add('narrow');
  view.innerHTML = `<section class="zr-card zr-in login-card">
    <span class="kicker">Raport Z · consultant</span>
    <h2>Introdu PIN-ul tău</h2>
    <p class="muted">PIN din 4 cifre, același ca la Salariu. Intri imediat ce l-ai scris.</p>
    <form id="pin-form" class="pin-form" autocomplete="off">
      <label class="pin-box${state.error ? ' shake' : ''}" for="pin">
        <input id="pin" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" aria-label="PIN din 4 cifre" required>
        <span class="pin-cells" id="pin-cells" aria-hidden="true"></span>
        <button type="button" class="pin-eye" id="pin-eye" aria-label="Arată PIN-ul">👁</button>
      </label>
      <label class="remember"><input type="checkbox" id="pin-remember" checked> Ține-mă minte pe acest telefon</label>
      <button type="submit">Intră</button>
      <p class="pin-error" role="alert">${esc(state.error)}</p>
    </form>
  </section>
  <button class="zr-link" id="back">← Alege alt rol</button>`;
  setupPinInput({
    inputId: 'pin',
    cellsId: 'pin-cells',
    eyeId: 'pin-eye',
    formId: 'pin-form',
    rememberId: 'pin-remember',
    onComplete: (pin, remember) => {
      keep(PIN_KEY, pin, remember);
      loadConsultant();
    },
  });
  $('#back').addEventListener('click', backToRoles);
  setTimeout(() => $('#pin')?.focus(), 200);
}
async function loadConsultant() {
  const pin = read(PIN_KEY);
  if (!pin) return renderPin();
  try {
    state.data = await api({ action: 'z', store: state.store }, { pin });
    state.error = '';
    renderConsultant();
  } catch (e) {
    if (e.status === 401 || e.status === 429) {
      forget(PIN_KEY);
      state.error = e.message || 'PIN greșit.';
      return renderPin();
    }
    view.innerHTML = `<section class="zr-card"><p class="zr-error">${esc(e.message)}</p><button class="zr-btn ghost" id="retry">Încearcă din nou</button></section>`;
    $('#retry').addEventListener('click', loadConsultant);
  }
}
function renderConsultant() {
  const d = state.data;
  header(nice(d.me.name), () => (forget(PIN_KEY), backToRoles()));
  view.classList.add('narrow');
  const storeName = d.stores[state.store];
  const todayRows = d.reports.filter((r) => r.report_date === d.today);
  const next = d.reports.length ? Number(d.reports[0].report_number) + 1 : '';
  view.innerHTML = `
  <div class="zr-seg" role="group" aria-label="Magazin">${Object.entries(d.stores)
    .map(([k, n]) => `<button data-store="${k}" aria-pressed="${k === state.store}">${esc(n)}</button>`)
    .join('')}</div>
  <section class="zr-card zr-in zr-hero ${todayRows.length ? 'done' : ''}">
    <span class="kicker">${esc(storeName)} · ${esc(weekday(d.today))} ${esc(fmtDate(d.today))}</span>
    ${
      todayRows.length
        ? `<div class="zr-status ok"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><div><b>Raportul Z de azi e salvat</b><span>${todayRows.map((r) => 'Z ' + esc(r.report_number) + ' · ' + esc(lei(r.amount))).join(' · ')}</span></div></div>`
        : `<div class="zr-status"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg><div><b>Raportul Z de azi nu e încă introdus</b><span>Scoate raportul Z la închidere și scrie-l aici.</span></div></div>`
    }
    <form class="zr-form" id="zform" novalidate>
      <div class="zr-two">
        <label>Nr. raport Z<input id="znum" inputmode="numeric" pattern="[0-9]*" placeholder="${esc(next)}" autocomplete="off"></label>
        <label>Suma (lei)<input id="zsum" inputmode="decimal" placeholder="0" autocomplete="off"></label>
      </div>
      <button class="zr-btn" type="submit" id="zsave">${todayRows.length ? 'Adaugă încă un raport Z' : 'Salvează raportul Z'}</button>
      <p class="zr-error" id="zerr" role="alert">${esc(state.error)}</p>
      ${state.msg ? `<p class="zr-ok">${esc(state.msg)}</p>` : ''}
    </form>
  </section>
  <section class="zr-card zr-in" style="animation-delay:.08s">
    <div class="zr-head"><h2>Ultimele înregistrări</h2><span class="muted">${esc(storeName)}</span></div>
    ${
      d.reports.length
        ? `<ul class="zr-days">${d.reports
            .map(
              (r) =>
                `<li><div class="zr-day"><b>${esc(r.report_date === d.today ? 'Azi' : r.report_date === addDays(d.today, -1) ? 'Ieri' : weekday(r.report_date))}</b><span>${esc(fmtDate(r.report_date).slice(0, 5))}</span></div><div class="zr-dayinfo"><span class="who">Z ${esc(r.report_number)} · ${esc(nice(r.consultant_name))}</span></div><b class="amt">${esc(lei(r.amount))}</b></li>`
            )
            .join('')}</ul>`
        : '<p class="muted">Nicio înregistrare în ultimele 3 zile.</p>'
    }
  </section>`;
  view.querySelectorAll('[data-store]').forEach((b) =>
    b.addEventListener('click', () => {
      state.store = b.dataset.store;
      localStorage.setItem('z-store', state.store);
      state.msg = state.error = '';
      loadConsultant();
    })
  );
  $('#zform').addEventListener('submit', saveConsultant);
  ['#znum', '#zsum'].forEach((x) => $(x).addEventListener('input', () => ($('#zerr').textContent = '')));
}
async function saveConsultant(e) {
  e.preventDefault();
  const number = $('#znum').value.trim(),
    amount = $('#zsum').value.replace(/\s/g, '').trim();
  const err = $('#zerr');
  if (!/^\d+$/.test(number)) return (err.textContent = 'Scrie numărul raportului Z (doar cifre).');
  if (!/^\d+([.,]\d{1,2})?$/.test(amount)) return (err.textContent = 'Scrie suma din raport, de ex. 1850 sau 1850,50.');
  if (!confirm(`Salvezi raportul Z nr. ${number} cu suma ${amount} lei pentru ${state.data.stores[state.store]}?`))
    return;
  $('#zsave').disabled = true;
  try {
    await api({ action: 'z' }, { pin: read(PIN_KEY), body: { store: state.store, number, amount } });
    state.msg = `Salvat: Z ${number} · ${amount} lei.`;
    state.error = '';
  } catch (ex) {
    state.msg = '';
    state.error = ex.message;
  }
  loadConsultant();
}

// ---------- admin ----------
function renderPassword() {
  header();
  view.classList.add('narrow');
  view.innerHTML = `<section class="mg-login"><div class="mg-login-head"><img src="../assets/magnet-logo.jpg" alt="" width="48" height="48"><div><span class="mg-login-kicker">MAGNET · Raport Z</span><h1>Administrator</h1></div></div>
  <p class="mg-login-what">Toate rapoartele Z din ambele magazine, pe ultimele 365 de zile, cu corecturi și istoric.</p>
  <form id="loginForm"><input id="password" type="password" placeholder="Parola dashboard-ului" aria-label="Parola dashboard-ului" autocomplete="current-password" required>
  <label class="mg-login-remember"><input type="checkbox" id="remember" checked> Ține-mă minte pe acest dispozitiv</label>
  <button type="submit">Intră</button><p class="mg-login-error" role="alert">${esc(state.error)}</p></form>
  <button class="zr-link" id="back">← Alege alt rol</button></section>`;
  $('#loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    keep(ADMIN_KEY, $('#password').value, $('#remember').checked);
    loadAdmin();
  });
  $('#back').addEventListener('click', backToRoles);
}
async function loadAdmin() {
  const key = read(ADMIN_KEY);
  if (!key) return renderPassword();
  try {
    state.data = await api({ action: 'z-admin' }, { key });
    state.error = '';
    renderAdmin();
  } catch (e) {
    if (e.status === 401 || e.status === 429) {
      forget(ADMIN_KEY);
      state.error = e.message;
      return renderPassword();
    }
    view.innerHTML = `<section class="zr-card"><p class="zr-error">${esc(e.message)}</p><button class="zr-btn ghost" id="retry">Încearcă din nou</button></section>`;
    $('#retry').addEventListener('click', loadAdmin);
  }
}
function periodRange(today) {
  const p = state.fPeriod;
  if (p === 'today') return [today, today];
  if (p === 'month') return [today.slice(0, 8) + '01', today];
  if (p === 'prev') {
    const end = addDays(today.slice(0, 8) + '01', -1);
    return [end.slice(0, 8) + '01', end];
  }
  return [addDays(today, -364), today];
}
const keyOf = (r) => state.data.storeKeys[r.store_id] || '';
function filtered() {
  const d = state.data;
  const [from, to] = periodRange(d.today);
  return d.reports.filter(
    (r) =>
      r.report_date >= from &&
      r.report_date <= to &&
      (!state.fStore || keyOf(r) === state.fStore) &&
      (!state.fPerson || r.consultant_name === state.fPerson)
  );
}
const sum = (rows) => rows.reduce((s, r) => s + Number(r.amount || 0), 0);
function groupBy(rows, f) {
  const m = new Map();
  for (const r of rows) {
    const k = f(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}
function renderAdmin() {
  const d = state.data;
  view.classList.remove('narrow');
  header('Administrator', () => (forget(ADMIN_KEY), backToRoles()));
  const [from, to] = periodRange(d.today);
  const rows = filtered();
  const people = [...new Set(d.reports.map((r) => r.consultant_name))].sort();
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  const total = sum(rows);
  const review = rows.filter((r) => r.verification_status === 'needs_review');
  const todayRows = d.reports.filter((r) => r.report_date === d.today);
  const lastDate = d.reports.length ? d.reports[d.reports.length - 1].report_date : '';

  // today per store
  const todayHtml = Object.entries(d.stores)
    .map(([k, name]) => {
      const t = todayRows.filter((r) => keyOf(r) === k);
      return `<div class="zr-kpi"><span>Azi · ${esc(name)}</span>${
        t.length
          ? `<b>${esc(lei(sum(t)))}</b><small>${t.length} raport${t.length > 1 ? 'e' : ''} Z · ${esc([...new Set(t.map((r) => nice(r.consultant_name)))].join(', '))}</small>`
          : `<b style="color:var(--mg-muted)">—</b><small>Raportul Z de azi nu e încă introdus</small>`
      }</div>`;
    })
    .join('');

  // months
  const byMonth = groupBy(rows, (r) => r.report_date.slice(0, 7));
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7);) {
    months.push(m);
    const [y, mo] = m.split('-').map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  }
  const mVals = months.map((m) => {
    const r = byMonth.get(m) || [];
    return { m, m1: sum(r.filter((x) => keyOf(x) === 'M1')), m2: sum(r.filter((x) => keyOf(x) === 'M2')) };
  });
  const barsHtml =
    months.length > 1
      ? `<section class="zr-card"><div class="zr-head"><h2>Încasări pe luni</h2><div class="zr-legend" style="margin:0"><span><i style="background:var(--mg-yellow)"></i>MAGNET 1</span><span><i style="background:var(--mg-cyan)"></i>MAGNET 2</span></div></div><div class="zr-scroll">${monthChart(mVals)}</div></section>`
      : '';

  // calendar
  const byDay = groupBy(rows, (r) => r.report_date);
  const dayVals = [...byDay.values()].map(sum);
  const dMax = Math.max(1, ...dayVals);
  let cal = '';
  const first = addDays(from, -((new Date(from + 'T12:00:00Z').getUTCDay() + 6) % 7)); // weeks start on Monday
  for (let x = first; x <= to; x = addDays(x, 1)) {
    if (x < from) {
      cal += '<span></span>';
      continue;
    }
    const r = byDay.get(x) || [];
    const v = sum(r);
    const lvl = r.length ? Math.min(4, Math.ceil((v / dMax) * 4)) : 0;
    const rev = r.some((q) => q.verification_status === 'needs_review');
    cal += `<button data-day="${x}" class="${lvl ? 'l' + lvl : ''}${rev ? ' rev' : ''}${state.day === x ? ' sel' : ''}" title="${fmtDate(x)} · ${r.length ? lei(v) + ' · ' + r.length + ' Z' : 'fără raport'}" aria-label="${fmtDate(x)}"></button>`;
  }

  // people and stores
  const storeTotals = Object.fromEntries(
    Object.keys(d.stores).map((k) => [k, sum(rows.filter((r) => keyOf(r) === k))])
  );
  const byPerson = groupBy(rows, (r) => r.consultant_name + '|' + keyOf(r));
  const personRows = [...byPerson.entries()]
    .map(([k, r]) => ({ name: k.split('|')[0], store: k.split('|')[1], role: r[0].role, n: r.length, total: sum(r) }))
    .sort((a, b) => b.total - a.total);
  const storeDays = (k) => new Set(rows.filter((r) => keyOf(r) === k).map((r) => r.report_date)).size;

  // best / worst days
  const dayList = [...byDay.entries()].map(([x, r]) => ({ x, v: sum(r) })).sort((a, b) => b.v - a.v);

  // report table
  let list = state.day ? rows.filter((r) => r.report_date === state.day) : rows.slice().reverse();
  const more = !state.day && !state.showAll && list.length > 40;
  if (more) list = list.slice(0, 40);

  view.innerHTML = `
  <div class="zr-filters">
    <select id="fStore" aria-label="Magazin" data-on="${state.fStore ? 1 : 0}"><option value="">Ambele magazine</option>${Object.entries(
      d.stores
    )
      .map(([k, n]) => `<option value="${k}"${state.fStore === k ? ' selected' : ''}>${esc(n)}</option>`)
      .join('')}</select>
    <select id="fPeriod" aria-label="Perioadă" data-on="${state.fPeriod !== '365' ? 1 : 0}">${[
      ['365', 'Ultimele 365 de zile'],
      ['month', 'Luna aceasta'],
      ['prev', 'Luna trecută'],
      ['today', 'Azi'],
    ]
      .map(([v, t]) => `<option value="${v}"${state.fPeriod === v ? ' selected' : ''}>${t}</option>`)
      .join('')}</select>
    <select id="fPerson" aria-label="Persoană" data-on="${state.fPerson ? 1 : 0}"><option value="">Toate persoanele</option>${people
      .map((p) => `<option value="${esc(p)}"${state.fPerson === p ? ' selected' : ''}>${esc(nice(p))}</option>`)
      .join('')}</select>
    <div class="zr-actions"><button class="zr-btn ghost small" id="add" aria-expanded="${state.adding}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="${state.adding ? 'M6 6l12 12M18 6 6 18' : 'M12 5v14M5 12h14'}"/></svg>${state.adding ? 'Închide' : 'Adaugă raport'}</button>
    <button class="zr-btn ghost small" id="tg"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/></svg>Trimite pe Telegram</button><button class="zr-btn small" id="csv"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m0 0-5-5m5 5 5-5M5 21h14"/></svg>Descarcă Excel</button></div>
  </div>
  ${state.adding ? editForm(null) : ''}
  ${fiscalHtml(d)}
  <div class="zr-today">${todayHtml}</div>
  <div class="zr-kpis">
    <div class="zr-kpi"><span>Total încasat</span><b>${esc(lei(total))}</b><small>${esc(fmtDate(from))} – ${esc(fmtDate(to))}</small></div>
    <div class="zr-kpi"><span>Rapoarte Z</span><b>${rows.length}</b><small>${byDay.size} zile cu raport din ${days}</small></div>
    <div class="zr-kpi"><span>Media pe zi</span><b>${esc(lei(Math.round(total / days)))}</b><small>pe zile calendaristice</small></div>
    <div class="zr-kpi"><span>Media pe raport</span><b>${esc(lei(rows.length ? Math.round(total / rows.length) : 0))}</b></div>
    <div class="zr-kpi${review.length ? ' warn' : ''}"><span>De verificat</span><b>${review.length}</b><small>${lastDate ? 'ultimul raport: ' + esc(fmtDate(lastDate)) : ''}</small></div>
  </div>
  ${barsHtml}
  <section class="zr-card"><h2>Calendar · clic pe o zi</h2><div class="zr-cal">${cal}</div>
  <div class="zr-legend"><span><i style="background:var(--mg-panel-2)"></i>fără raport (nu înseamnă neapărat închis)</span><span><i style="background:#ffd40040"></i>puțin</span><span><i style="background:var(--mg-yellow)"></i>mult</span><span><i style="outline:2px solid var(--mg-down);outline-offset:-2px"></i>de verificat</span></div></section>
  <div class="zr-grid2">
    <section class="zr-card"><h2>Pe persoane</h2><div class="zr-scroll"><table class="zr-table"><thead><tr><th>Persoană</th><th>Magazin</th><th class="n">Rapoarte</th><th class="n">Total</th><th class="n">Medie</th><th class="n">% magazin</th></tr></thead><tbody>${personRows
      .map(
        (p) =>
          `<tr><td>${esc(nice(p.name))} ${p.role === 'ADMIN' ? '<span class="zr-badge admin">admin</span>' : p.role === 'REVIEW' ? '<span class="zr-badge rev">de verificat</span>' : ''}</td><td>${esc(p.store)}</td><td class="n">${p.n}</td><td class="n">${esc(lei(p.total))}</td><td class="n">${esc(lei(Math.round(p.total / p.n)))}</td><td class="n">${storeTotals[p.store] ? Math.round((p.total / storeTotals[p.store]) * 100) : 0}%</td></tr>`
      )
      .join('')}</tbody></table></div></section>
    <section class="zr-card"><h2>Magazine</h2><table class="zr-table"><thead><tr><th>Magazin</th><th class="n">Total</th><th class="n">Rapoarte</th><th class="n">Media/zi cu raport</th></tr></thead><tbody>${Object.entries(
      d.stores
    )
      .map(([k, n]) => {
        const r = rows.filter((x) => keyOf(x) === k);
        return `<tr><td>${esc(n)}</td><td class="n">${esc(lei(storeTotals[k]))}</td><td class="n">${r.length}</td><td class="n">${esc(lei(storeDays(k) ? Math.round(storeTotals[k] / storeDays(k)) : 0))}</td></tr>`;
      })
      .join('')}</tbody></table>
      <h2 style="margin-top:16px">Cele mai bune / slabe zile</h2><table class="zr-table"><tbody>${dayList
        .slice(0, 3)
        .concat(dayList.length > 3 ? dayList.slice(-3) : [])
        .map(
          (x, i) =>
            `<tr><td>${i < 3 ? '▲' : '▼'} ${esc(fmtDate(x.x))} <span class="muted">${esc(weekday(x.x))}</span></td><td class="n">${esc(lei(x.v))}</td></tr>`
        )
        .join('')}</tbody></table></section>
  </div>
  <section class="zr-card"><h2>${state.day ? 'Rapoartele din ' + esc(fmtDate(state.day)) + ' <button class="zr-link" id="clearDay">arată toate</button>' : 'Rapoarte Z (cele mai noi întâi)'}</h2>
  <div class="zr-scroll"><table class="zr-table"><thead><tr><th>Data</th><th>Magazin</th><th>Nr. Z</th><th>Persoană</th><th class="n">Suma</th><th>Status</th><th>Sursă</th><th></th></tr></thead><tbody>${list
    .map(
      (r) =>
        `<tr class="${r.verification_status === 'needs_review' ? 'rev' : ''}"><td>${esc(fmtDate(r.report_date))} <span class="muted">${esc(weekday(r.report_date))}</span></td><td>${esc(keyOf(r))}</td><td>${esc(r.report_number)}</td><td>${esc(nice(r.consultant_name))}</td><td class="n">${esc(lei(r.amount))}</td><td>${r.verification_status === 'needs_review' ? `<span class="zr-badge rev" title="${esc(r.note || '')}">de verificat</span>` : '<span class="zr-badge">verificat</span>'}</td><td class="muted">${esc(r.source_file || '')}${r.source_page ? ' · p.' + esc(r.source_page) : ''}${r.source_row ? ' r.' + esc(r.source_row) : ''}</td><td><button class="zr-btn ghost small" data-edit="${esc(r.report_id)}">Corectează</button></td></tr>${state.editing === r.report_id ? `<tr><td colspan="8">${editForm(r)}</td></tr>` : ''}`
    )
    .join('')}</tbody></table></div>
  ${more ? '<button class="zr-btn ghost small" id="showAll">Arată toate rapoartele</button>' : ''}
  </section>
  `;

  const on = (sel, ev, fn) => $(sel)?.addEventListener(ev, fn);
  on('#fStore', 'change', (e) => ((state.fStore = e.target.value), renderAdmin()));
  on('#fPeriod', 'change', (e) => ((state.fPeriod = e.target.value), (state.day = ''), renderAdmin()));
  on('#fPerson', 'change', (e) => ((state.fPerson = e.target.value), renderAdmin()));
  on('#csv', 'click', () => downloadCsv(rows));
  on('#tg', 'click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const r = await api({ action: 'z-admin', telegram: 1 }, { key: read(ADMIN_KEY), body: {} });
      b.lastChild.textContent = r.sent ? 'Trimis pe Telegram ✓' : r.error || 'Netrimis';
    } catch (ex) {
      b.lastChild.textContent = ex.message;
    }
    setTimeout(() => ((b.disabled = false), (b.lastChild.textContent = 'Trimite pe Telegram')), 4000);
  });
  on('#add', 'click', () => ((state.adding = !state.adding), (state.editing = ''), renderAdmin()));
  on('#clearDay', 'click', () => ((state.day = ''), renderAdmin()));
  on('#showAll', 'click', () => ((state.showAll = true), renderAdmin()));
  view
    .querySelectorAll('[data-day]')
    .forEach((b) =>
      b.addEventListener('click', () => ((state.day = state.day === b.dataset.day ? '' : b.dataset.day), renderAdmin()))
    );
  view.querySelectorAll('[data-edit]').forEach((b) =>
    b.addEventListener('click', async () => {
      state.adding = false;
      state.editing = state.editing === b.dataset.edit ? '' : b.dataset.edit;
      state.history = null;
      renderAdmin();
      if (state.editing) {
        try {
          const h = await api(
            { action: 'z-admin', history: state.editing, from: d.today, to: d.today },
            { key: read(ADMIN_KEY) }
          );
          state.history = h.history || [];
          const box = $('#zhist');
          if (box) box.innerHTML = histHtml(state.history);
        } catch (_) {
          /* history is optional */
        }
      }
    })
  );
  on('#zedit', 'submit', saveAdmin);
  on('#zcancel', 'click', () => ((state.editing = ''), (state.adding = false), renderAdmin()));
}
function histHtml(h) {
  if (!h.length) return '<li>Nicio modificare până acum.</li>';
  return h
    .map((x) => {
      const o = x.old_json ? JSON.parse(x.old_json) : null,
        n = x.new_json ? JSON.parse(x.new_json) : {};
      const what = o
        ? Object.keys(n)
            .filter((k) => String(o[k] ?? '') !== String(n[k] ?? ''))
            .map((k) => `${k}: ${o[k] ?? '—'} → ${n[k] ?? '—'}`)
            .join('; ') || 'fără schimbări'
        : 'creat';
      return `<li>${esc(x.changed_at)} · ${esc(x.changed_by || '')} · ${esc(what)}</li>`;
    })
    .join('');
}
function editForm(r) {
  const d = state.data;
  const people = [...new Set(d.reports.map((x) => x.consultant_name))].sort();
  const v = r || {
    report_date: d.today,
    report_number: '',
    amount: '',
    consultant_name: '',
    role: 'CONSULTANT',
    verification_status: 'verified',
    note: '',
  };
  return `<form class="zr-edit zr-form zr-in" id="zedit" data-id="${esc(r?.report_id || '')}">
    <b>${r ? 'Corectează raportul Z ' + esc(r.report_number) + ' · ' + esc(keyOf(r)) : 'Raport Z nou'}</b>
    <div class="zr-three">
      ${
        r
          ? ''
          : `<label>Magazin<select name="store">${Object.entries(d.stores)
              .map(([k, n]) => `<option value="${k}">${esc(n)}</option>`)
              .join('')}</select></label>`
      }
      <label>Data<input type="date" name="report_date" value="${esc(v.report_date)}" required></label>
      <label>Nr. raport Z<input name="report_number" inputmode="numeric" value="${esc(v.report_number)}" required></label>
      <label>Suma (lei)<input name="amount" inputmode="decimal" value="${esc(v.amount)}" required></label>
      <label>Persoană<input name="consultant_name" list="zpeople" value="${esc(v.consultant_name)}" required><datalist id="zpeople">${people.map((p) => `<option value="${esc(p)}">`).join('')}</datalist></label>
      <label>Rol<select name="role">${['CONSULTANT', 'ADMIN', 'REVIEW'].map((x) => `<option${v.role === x ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>Status<select name="verification_status"><option value="verified"${v.verification_status === 'verified' ? ' selected' : ''}>Verificat</option><option value="needs_review"${v.verification_status === 'needs_review' ? ' selected' : ''}>De verificat</option></select></label>
    </div>
    <label>Notă<textarea name="note">${esc(v.note || '')}</textarea></label>
    <div class="zr-edit-actions"><button class="zr-btn" type="submit">Salvează raportul</button><button class="zr-btn ghost" type="button" id="zcancel">Renunță</button></div>
    <p class="zr-error" id="zeditErr" role="alert"></p>
    ${r ? `<div class="muted">Istoric</div><ul class="zr-hist" id="zhist">${state.history ? histHtml(state.history) : '<li>Se încarcă…</li>'}</ul>` : ''}
  </form>`;
}
async function saveAdmin(e) {
  e.preventDefault();
  const f = e.target;
  const body = Object.fromEntries(new FormData(f).entries());
  body.report_id = f.dataset.id || '';
  const err = $('#zeditErr');
  if (!/^\d+$/.test(String(body.report_number).trim())) return (err.textContent = 'Numărul Z: doar cifre.');
  if (!/^\d+([.,]\d{1,2})?$/.test(String(body.amount).replace(/\s/g, '')))
    return (err.textContent = 'Suma: de ex. 1850 sau 1850,50.');
  if (!String(body.consultant_name).trim()) return (err.textContent = 'Scrie persoana.');
  body.amount = String(body.amount).replace(/\s/g, '').replace(',', '.');
  try {
    await api({ action: 'z-admin' }, { key: read(ADMIN_KEY), body });
    state.editing = '';
    state.adding = false;
    await loadAdmin();
  } catch (ex) {
    err.textContent = ex.message;
  }
}
function downloadCsv(rows) {
  const d = state.data;
  const head = [
    'Data',
    'Ziua',
    'Magazin',
    'Nr. Z',
    'Persoană',
    'Rol',
    'Suma (lei)',
    'Status',
    'Document sursă',
    'Pagina',
    'Rând',
    'Notă',
  ];
  const cell = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const lines = rows.map((r) =>
    [
      fmtDate(r.report_date),
      weekday(r.report_date),
      d.stores[keyOf(r)] || '',
      r.report_number,
      nice(r.consultant_name),
      r.role,
      String(r.amount).replace('.', ','),
      r.verification_status === 'needs_review' ? 'NEEDS_REVIEW' : 'VERIFIED',
      r.source_file,
      r.source_page ?? '',
      r.source_row ?? '',
      r.note ?? '',
    ]
      .map(cell)
      .join(';')
  );
  const blob = new Blob(['\ufeff' + [head.map(cell).join(';'), ...lines].join('\r\n')], {
    type: 'text/csv;charset=utf-8',
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `MAGNET_Rapoarte_Z_${d.today}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- start ----------
function start() {
  if (state.role === 'consultant') return read(PIN_KEY) ? loadConsultant() : renderPin();
  if (state.role === 'admin') return read(ADMIN_KEY) ? loadAdmin() : renderPassword();
  renderRoles();
}
start();
