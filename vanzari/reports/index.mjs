// The "Vânzări" tab: filters, the report panels, export and the events of the page.
import { API, esc, notify, request } from '../../assets/js/common.mjs?v=2cdce1e771';
import {
  adminKey,
  dash,
  dashboardFiltered,
  dashboardISO,
  dashboardMoney,
  dashboardOptions,
  dashboardToday,
} from './shared.mjs?v=2ce151df67';
import { dashboardGoalFor, dashboardGoalsRequest } from './data.mjs?v=56e02afaa6';
import { dashboardChartMarkup, dashboardRangePastYears } from './chart.mjs?v=c619746ef4';
import { dashboardIsNonProduct, dashboardRenderTop } from './top.mjs?v=e275fc4a0a';
import { dashboardRenderForecast } from './forecast.mjs?v=b720e97b23';

// The styles come with the module; the tab waits for them before drawing, so nothing shows unstyled.
export const styles = new Promise((resolve) => {
  const link = Object.assign(document.createElement('link'), {
    rel: 'stylesheet',
    href: new URL('./reports.css?v=5f7c6dc35b', import.meta.url).href,
  });
  link.onload = link.onerror = () => resolve();
  document.head.append(link);
});

// ---------- HOME MAGNET: PIN-protected sales overview ----------

async function dashboardLoadGoals() {
  try {
    await dashboardGoalsRequest();
  } catch (err) {
    dash.goalsError = err.message;
  }
  dashboardRenderPanels();
}

function dashboardSetView(view) {
  dash.view = view;
  sessionStorage.setItem('magnet-dashboard-view', view);
  document
    .querySelectorAll('[data-dash-view]')
    .forEach((b) => b.setAttribute('aria-pressed', b.dataset.dashView === view ? 'true' : 'false'));
  dashboardRenderPanels();
}

function dashboardRenderPanels() {
  const rows = dashboardFiltered(),
    gross = rows.filter((t) => t.type !== 'return').reduce((s, t) => s + Math.abs(Number(t.price) || 0), 0),
    returns = rows.filter((t) => t.type === 'return').reduce((s, t) => s + Math.abs(Number(t.price) || 0), 0),
    net = gross - returns,
    receipts = new Set(rows.filter((t) => t.type !== 'return').map((t) => t.receipt)).size,
    items = rows
      .filter((t) => t.type !== 'return' && !dashboardIsNonProduct(t.product))
      .reduce((s, t) => s + Number(t.quantity || 0), 0);
  const daysMap = new Map();
  for (const t of rows) {
    if (!t.date) continue;
    const d = daysMap.get(t.date) || { date: t.date, gross: 0, returns: 0, items: 0 };
    if (t.type === 'return') d.returns += Math.abs(Number(t.price) || 0);
    else {
      d.gross += Math.abs(Number(t.price) || 0);
      d.items += Number(t.quantity || 0);
    }
    daysMap.set(t.date, d);
  }
  const days = [...daysMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    today = dashboardToday(),
    goal = dashboardGoalFor(today.slice(0, 7)),
    monthStart = today.slice(0, 7) + '-01',
    monthRows = rows.filter((t) => t.date >= monthStart && t.date <= today),
    monthNet = monthRows.reduce(
      (s, t) => s + (t.type === 'return' ? -Math.abs(Number(t.price) || 0) : Math.abs(Number(t.price) || 0)),
      0
    );
  const k = document.querySelector('#dash-kpis');
  if (k)
    k.innerHTML = [
      ['Vânzări brute', gross],
      ['Retururi', returns],
      ['Vânzări nete', net],
      ['Bonuri', receipts],
      ['Produse vândute', items],
      ['Bon mediu', receipts ? gross / receipts : 0],
    ]
      .map(
        (v, i) =>
          '<article class="dashboard-kpi"><small>' +
          v[0] +
          '</small><strong>' +
          (i === 3
            ? Number(v[1]).toLocaleString('ro-MD')
            : i === 4
              ? Number(v[1]).toLocaleString('ro-MD', { maximumFractionDigits: 2 }) + ' buc'
              : dashboardMoney(v[1])) +
          '</strong><span>' +
          (dash.raw?.source === 'cloudshop' ? 'import CloudShop' : 'date din baza MAGNET') +
          '</span></article>'
      )
      .join('');
  const out = document.querySelector('#dash-view-content');
  if (!out) return;
  if (dash.view === 'forecast') {
    dashboardRenderForecast(out);
    return;
  }
  if (dash.view === 'overview') {
    // Daily trend: every bar fits on screen; dates read day-then-month (7 nov), one label per week.
    const closedDays = days.filter((d) => d.date < dashboardToday()),
      alert =
        closedDays.length > 1 &&
        closedDays[closedDays.length - 1].gross - closedDays[closedDays.length - 1].returns <
          (closedDays.slice(0, -1).reduce((s, d) => s + d.gross - d.returns, 0) / (closedDays.length - 1)) * 0.7
          ? 'Ultima zi încheiată (' +
            closedDays[closedDays.length - 1].date.split('-').reverse().join('.') +
            ') este cu peste 30% sub media zilnică.'
          : 'Nu s-a detectat o scădere de peste 30% față de media perioadei. Ziua de azi nu intră în calcul până nu se încheie.';
    setTimeout(dashboardRangePastYears, 0);
    out.innerHTML =
      dashboardChartMarkup(rows) +
      '<div class="dashboard-insight-grid one"><article class="dashboard-panel alert-row"><span class="category-kicker">ALERTĂ</span><p>' +
      alert +
      '</p></article></div>';
  } else if (dash.view === 'goals') {
    out.innerHTML =
      '<div class="dashboard-panel"><span class="category-kicker">PLANIFICARE</span><h2>Obiectivele se setează în tabul Plan</h2><p>Obiectiv pe fiecare magazin, totalul e suma lor, cu ritmul și estimarea lunii.</p><a class="dash-to-plan" href="#plan" data-tab="plan">Deschide Plan →</a></div>';
    if (false)
      out.innerHTML =
        '<div class="dashboard-panel"><span class="category-kicker">PLANIFICARE</span><h2>Obiectiv lunar în MDL</h2><label>Valoare obiectiv<input id="dash-goal-input" type="number" min="1" step="500" value="' +
        (goal || '') +
        '" placeholder="Ex. 80000"></label><label class="dash-goal-scope"><span><input type="checkbox" id="dash-goal-month-only"> Doar pentru luna aceasta (' +
        today.slice(5, 7) +
        '.' +
        today.slice(0, 4) +
        ')</span></label><button type="button" id="dash-save-goal">Salvează obiectivul</button><p>Realizat luna aceasta: ' +
        dashboardMoney(monthNet) +
        '</p><p class="dashboard-footnote" id="dash-goal-status">' +
        (dash.goals
          ? 'Salvat în baza MAGNET (D1) — același obiectiv pe toate dispozitivele.' +
            (dash.goals[today.slice(0, 7)] ? ' Luna aceasta are un obiectiv separat.' : '')
          : esc(dash.goalsError || 'Se citește obiectivul din baza MAGNET…')) +
        '</p></div>';
  } else if (dash.view === 'stores' || dash.view === 'employees' || dash.view === 'products') {
    const key = dash.view === 'stores' ? 'store' : dash.view === 'employees' ? 'employee' : 'product',
      map = new Map();
    for (const t of rows) {
      const name = t[key] || 'Necunoscut',
        v = map.get(name) || { name, gross: 0, returns: 0, qty: 0, receipts: new Set() };
      if (t.type === 'return') v.returns += Math.abs(Number(t.price) || 0);
      else {
        v.gross += Math.abs(Number(t.price) || 0);
        v.qty += Number(t.quantity || 0);
        v.receipts.add(t.receipt);
      }
      map.set(name, v);
    }
    const list = [...map.values()].sort((a, b) => b.gross - b.returns - (a.gross - a.returns));
    out.innerHTML =
      (dash.view === 'products' ? '<div id="dash-top5"></div>' : '') +
      '<div class="dashboard-panel"><h2>' +
      { stores: 'Magazine', employees: 'Angajați', products: 'Toate produsele' }[dash.view] +
      ' <small class="dash-period-note">' +
      document.querySelector('#sales-from').value.split('-').reverse().join('.') +
      ' – ' +
      document.querySelector('#sales-to').value.split('-').reverse().join('.') +
      ' (perioada din filtrul de sus)</small>' +
      '</h2><div class="dashboard-table-wrap">' +
      (dash.view === 'products'
        ? // Products: only name, unit price (average paid per piece) and pieces, most sold first.
          '<table class="dashboard-table product-simple"><thead><tr><th>Produs</th><th>Preț</th><th>Bucăți</th></tr></thead><tbody>' +
          list
            .filter((v) => v.qty > 0 && !dashboardIsNonProduct(v.name))
            .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ro'))
            .map(
              (v) =>
                '<tr><td>' +
                esc(v.name) +
                '</td><td>' +
                dashboardMoney(v.gross / v.qty) +
                '</td><td>' +
                v.qty.toLocaleString('ro-MD') +
                '</td></tr>'
            )
            .join('') +
          '</tbody></table>'
        : '<table class="dashboard-table"><thead><tr><th>Nume</th><th>Brut</th><th>Retururi</th><th>Net</th><th>Bucăți</th><th>Bonuri</th></tr></thead><tbody>' +
          list
            .map(
              (v) =>
                '<tr><td>' +
                esc(v.name) +
                '</td><td>' +
                dashboardMoney(v.gross) +
                '</td><td>' +
                dashboardMoney(v.returns) +
                '</td><td>' +
                dashboardMoney(v.gross - v.returns) +
                '</td><td>' +
                v.qty +
                '</td><td>' +
                v.receipts.size +
                '</td></tr>'
            )
            .join('') +
          '</tbody></table>') +
      '</div></div>';
    if (dash.view === 'products') dashboardRenderTop(document.querySelector('#dash-top5'));
  } else {
    out.innerHTML =
      '<div class="dashboard-panel"><header><h2>Tranzacții</h2><button type="button" id="dash-export">Export CSV</button></header><div class="dashboard-table-wrap"><table class="dashboard-table"><thead><tr><th>Data</th><th>Ora</th><th>Produs</th><th>Cant.</th><th>Valoare</th><th>Angajat</th><th>Magazin</th><th>Bon</th></tr></thead><tbody>' +
      rows
        .map(
          (t) =>
            '<tr><td>' +
            esc(t.date || '—') +
            '</td><td>' +
            esc(t.time || '—') +
            '</td><td>' +
            esc(t.product || '—') +
            '</td><td>' +
            Number(t.quantity || 0) +
            '</td><td>' +
            dashboardMoney(t.type === 'return' ? -Math.abs(Number(t.price) || 0) : t.price) +
            '</td><td>' +
            esc(t.employee || '—') +
            '</td><td>' +
            esc(t.store || '—') +
            '</td><td>' +
            esc(t.receipt || '—') +
            '</td></tr>'
        )
        .join('') +
      '</tbody></table></div></div>';
  }
}

// Draws the reports in `host`. The page (Vânzări) has already checked the password.
export function renderDashboard(host) {
  dash.host = host;
  const today = dashboardToday(),
    recent = new Date(today + 'T12:00:00');
  recent.setDate(recent.getDate() - 29);
  const start = dashboardISO(recent);
  dash.host.className = 'dashboard-page';
  dash.host.removeAttribute('role');
  dash.host.removeAttribute('aria-labelledby');
  dash.host.innerHTML =
    '<section id="dashboard-login" class="dashboard-login"><h2>Acces MAGNET</h2><p>Introdu parola pentru a deschide dashboardul.</p><form id="dashboard-login-form"><input id="dashboard-key" type="password" autocomplete="current-password" placeholder="Parola dashboard" required><button type="submit">Intră în dashboard</button></form><p id="dashboard-login-status" role="status"></p></section><section id="dashboard-private" hidden><section class="dashboard-controls"><div class="dashboard-date-presets"><button type="button" data-dash-range="today">Astăzi</button><button type="button" data-dash-range="week">7 zile</button><button type="button" data-dash-range="month">Luna aceasta</button><button type="button" data-dash-range="year">Anul acesta</button><button type="button" data-dash-range="all">Tot istoricul</button><button type="button" id="dash-import-all">Importă tot istoricul în baza de date</button></div><div class="dashboard-filter-row"><label>De la<input id="sales-from" type="date" min="2024-01-01" max="' +
    today +
    '" value="' +
    start +
    '"></label><label>Până la<input id="sales-to" type="date" max="' +
    today +
    '" value="' +
    today +
    '"></label><label>Magazin<select id="dash-store"><option value="all">Toate</option></select></label><label>Angajat<select id="dash-employee"><option value="all">Toți</option></select></label><label>Produs<input id="dash-product" type="search" placeholder="Caută produs"></label><button type="button" id="sales-refresh">Actualizează</button></div></section><section id="dash-kpis" class="dashboard-summary"></section><nav class="dashboard-tabs" aria-label="Secțiuni dashboard">' +
    [
      ['overview', 'Privire generală'],
      ['stores', 'Magazine'],
      ['products', 'Produse'],
      ['employees', 'Angajați'],
      ['forecast', 'Prognoză'],
      ['goals', 'Obiective'],
      ['transactions', 'Tranzacții & export'],
    ]
      .map(
        ([v, l]) =>
          '<button type="button" data-dash-view="' +
          v +
          '" aria-pressed="' +
          (v === 'overview') +
          '">' +
          l +
          '</button>'
      )
      .join('') +
    '</nav><section id="dash-view-content" class="dashboard-view-content"><div class="dashboard-empty">Autentifică-te pentru a încărca datele.</div></section><p class="dashboard-footnote" id="sales-status" role="status">Actualizare manuală. Nu sunt afișate valori demonstrative.</p></section>';
  dash.raw = { transactions: [] };
  dash.view = 'overview';
  const savedView = sessionStorage.getItem('magnet-dashboard-view');
  if (savedView && savedView !== 'goals' && document.querySelector('[data-dash-view="' + savedView + '"]')) {
    dash.view = savedView;
    document
      .querySelectorAll('[data-dash-view]')
      .forEach((b) => b.setAttribute('aria-pressed', b.dataset.dashView === savedView ? 'true' : 'false'));
  }
  if (adminKey()) {
    document.querySelector('#dashboard-login').hidden = true;
    document.querySelector('#dashboard-private').hidden = false;
    dashboardLoadGoals();
    loadDashboardData();
  }
}

async function loadDashboardData(source = 'database') {
  const from = document.querySelector('#sales-from')?.value,
    to = document.querySelector('#sales-to')?.value;
  if (!from || !to) return;
  const req = ++dash.request,
    status = document.querySelector('#sales-status');
  const key = adminKey();
  if (!key) {
    status.textContent = 'Autentifică-te pentru a continua.';
    return;
  }
  if (from > to || to > dashboardToday()) {
    status.textContent = 'Interval invalid.';
    return;
  }
  status.textContent =
    source === 'cloudshop'
      ? 'Se importă istoricul din CloudShop și se salvează în D1…'
      : 'Se citesc datele din baza MAGNET…';
  try {
    const all = [];
    const api = (a, b, q) =>
      request(API + '?from=' + encodeURIComponent(a) + '&to=' + encodeURIComponent(b) + q, {
        headers: { Accept: 'application/json', 'X-Dashboard-Key': key },
      }).then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Eroare la încărcarea datelor');
        return d;
      });
    if (source === 'cloudshop') {
      let cursorEnd = to,
        empty = 0,
        found = false;
      while (cursorEnd >= from && empty < 12) {
        const st = new Date(cursorEnd + 'T12:00:00');
        st.setDate(st.getDate() - 29);
        const start = [dashboardISO(st), from].sort().reverse()[0];
        status.textContent =
          'Import CloudShop: ' +
          start +
          ' → ' +
          cursorEnd +
          ' · ' +
          all.length.toLocaleString('ro-MD') +
          ' poziții salvate în D1';
        const data = await api(start, cursorEnd, '');
        if (req !== dash.request) return;
        const rows = data.transactions || [];
        all.push(...rows);
        if (rows.length) {
          found = true;
          empty = 0;
        } else empty++;
        const nx = new Date(start + 'T12:00:00');
        nx.setDate(nx.getDate() - 1);
        cursorEnd = dashboardISO(nx);
      }
      if (!found)
        throw new Error(
          'CloudShop nu a returnat nicio vânzare în ultimele 12 luni. Verifică tokenul API și permisiunile magazinelor în CloudShop.'
        );
      all.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
    } else {
      let cursor = from;
      while (cursor <= to) {
        const dt = new Date(cursor + 'T12:00:00');
        dt.setDate(dt.getDate() + 119);
        const end = [dashboardISO(dt), to].sort()[0],
          data = await api(cursor, end, '&action=database');
        all.push(...(data.transactions || []));
        cursor = new Date(end + 'T12:00:00');
        cursor.setDate(cursor.getDate() + 1);
        cursor = dashboardISO(cursor);
        if (req !== dash.request) return;
        status.textContent = 'Citire D1: ' + all.length.toLocaleString('ro-MD') + ' poziții procesate';
      }
    }
    dash.raw = { transactions: all, source };
    dashboardOptions(
      'dash-store',
      [...new Set(all.map((t) => t.store).filter((x) => x && x !== '—'))].sort(),
      'magazine'
    );
    dashboardOptions(
      'dash-employee',
      [...new Set(all.map((t) => t.employee).filter((x) => x && x !== '—'))].sort(),
      'angajați'
    );
    dashboardRenderPanels();
    if (!dash.goals) dashboardLoadGoals();
    status.textContent =
      (source === 'cloudshop' ? 'Import terminat și salvat în D1: ' : 'Date citite din D1: ') +
      all.length.toLocaleString('ro-MD') +
      ' poziții.';
  } catch (err) {
    if (req === dash.request) status.textContent = err.message + ' Nu afișăm valori demonstrative.';
  }
}

function dashboardExport() {
  const rows = dashboardFiltered(),
    q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"',
    data = [
      ['Data', 'Ora', 'Tip', 'Produs', 'Cantitate', 'Valoare MDL', 'Angajat', 'Magazin', 'Bon'],
      ...rows.map((t) => [
        t.date,
        t.time,
        t.type,
        t.product,
        t.quantity,
        t.type === 'return' ? -Math.abs(Number(t.price) || 0) : t.price,
        t.employee,
        t.store,
        t.receipt,
      ]),
    ],
    csv = '\uFEFF' + data.map((r) => r.map(q).join(';')).join('\\r\\n'),
    url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
    a = document.createElement('a');
  a.href = url;
  a.download = 'MAGNET-vanzari-' + dashboardToday() + '.csv';
  a.click();
  URL.revokeObjectURL(url);
}

document.addEventListener('change', (e) => {
  if (e.target.id === 'dash-compare-month') {
    dash.compareMonth = Number(e.target.value);
    dashboardRenderPanels();
  }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'dashboard-login-form') return;
  e.preventDefault();
  const key = document.querySelector('#dashboard-key').value,
    st = document.querySelector('#dashboard-login-status');
  st.textContent = 'Se verifică parola…';
  try {
    const res = await request(API + '?action=diagnostics', {
      headers: { Accept: 'application/json', 'X-Dashboard-Key': key },
      signal: AbortSignal.timeout(12000),
    });
    const data = await res.json();
    if (res.status === 401) throw new Error('Parolă incorectă.');
    if (!res.ok) throw new Error(data.error || 'Nu s-a putut accesa CloudShop.');
    sessionStorage.setItem('magnet-dashboard-key', key);
    dashboardLoadGoals();
    document.querySelector('#dashboard-login').hidden = true;
    document.querySelector('#dashboard-private').hidden = false;
    st.textContent = '';
    loadDashboardData();
  } catch (err) {
    st.textContent =
      err.name === 'TimeoutError'
        ? 'Serverul MAGNET nu a răspuns în 12 secunde. Verifică Deploy în Cloudflare.'
        : err.message;
  }
});

setInterval(
  () => {
    const panel = document.querySelector('#dashboard-private'),
      from = document.querySelector('#sales-from')?.value,
      to = document.querySelector('#sales-to')?.value;
    if (
      panel &&
      !panel.hidden &&
      adminKey() &&
      from &&
      to &&
      (Date.parse(to + 'T00:00:00') - Date.parse(from + 'T00:00:00')) / 86400000 <= 30
    )
      loadDashboardData();
  },
  5 * 60 * 1000
);

document.addEventListener('click', (e) => {
  if (e.target.closest('#dash-import-all')) {
    document.querySelector('#sales-from').value = '2024-01-01';
    document.querySelector('#sales-to').value = dashboardToday();
    loadDashboardData('cloudshop');
    return;
  }
  const r = e.target.closest('[data-dash-range]');
  if (r) {
    const today = dashboardToday(),
      d = new Date(today + 'T12:00:00');
    let from = today;
    if (r.dataset.dashRange === 'week') {
      d.setDate(d.getDate() - 6);
      from = dashboardISO(d);
    }
    if (r.dataset.dashRange === 'month') from = today.slice(0, 7) + '-01';
    if (r.dataset.dashRange === 'year') from = today.slice(0, 4) + '-01-01';
    if (r.dataset.dashRange === 'all') from = '2024-01-01';
    document.querySelector('#sales-from').value = from;
    document.querySelector('#sales-to').value = today;
    loadDashboardData();
  }
  const tt = e.target.closest('[data-top-type]');
  if (tt) {
    dash.topType = tt.dataset.topType;
    dash.topOffset = 0;
    dashboardRenderTop(document.querySelector('#dash-top5'));
    return;
  }
  const ts = e.target.closest('[data-top-step]');
  if (ts) {
    const st = Number(ts.dataset.topStep);
    dash.topOffset = st === 0 ? 0 : Math.min(0, dash.topOffset + st);
    dashboardRenderTop(document.querySelector('#dash-top5'));
    return;
  }
  const chart = e.target.closest('[data-chart-mode]');
  if (chart) {
    dash.chartMode = chart.dataset.chartMode;
    dashboardRenderPanels();
    return;
  }
  const v = e.target.closest('[data-dash-view]');
  if (v) dashboardSetView(v.dataset.dashView);
  if (e.target.closest('#sales-refresh, [data-dashboard-day]')) loadDashboardData();
  if (e.target.closest('#dash-export')) dashboardExport();
  if (e.target.closest('#dash-save-goal')) {
    const n = Number(document.querySelector('#dash-goal-input')?.value || 0);
    if (n <= 0) {
      notify('Introdu un obiectiv mai mare decât zero.', { error: true });
      return;
    }
    const st = document.querySelector('#dash-goal-status'),
      monthOnly = document.querySelector('#dash-goal-month-only')?.checked;
    if (st) st.textContent = 'Se salvează în baza MAGNET…';
    dashboardGoalsRequest({ period: monthOnly ? dashboardToday().slice(0, 7) : 'default', amount: n })
      .then(() => {
        localStorage.removeItem('magnet-monthly-goal');
        dashboardRenderPanels();
      })
      .catch((err) => {
        if (st) st.textContent = err.message + ' Obiectivul NU a fost salvat.';
      });
  }
});

document.addEventListener('change', (e) => {
  if (['sales-from', 'sales-to'].includes(e.target.id)) loadDashboardData();
  if (['dash-store', 'dash-employee'].includes(e.target.id)) dashboardRenderPanels();
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'dash-product') dashboardRenderPanels();
});
