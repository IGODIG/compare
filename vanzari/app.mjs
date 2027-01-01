// Vânzări for the administrator: login, tabs, live refresh. Each tab has its own module; reports/ is the "Vânzări" tab.
import { passwordLogin } from '../assets/js/login.mjs?v=63be4ec859';
import { esc, teamUser } from '../assets/js/common.mjs?v=63def4e7cb';
import { $, api, chisinauNow, clearKey, getKey, page, setKey, state } from './shared.mjs?v=58d6cedeb4';
import { loadBaseline, loadDaily, loadGoals, loadLive } from './data.mjs?v=7430d805e9';
import { afterTodayRender, prevValues, renderToday } from './today.mjs?v=295d18654a';
import { loadPayroll, renderPayroll } from './team.mjs?v=80d9fc2fe2';
import { loadBonus, renderSettings } from './settings.mjs?v=0aa42f9d09';
import { renderPlan } from './plan.mjs?v=e1925e114b';

const LIVE_INTERVAL_MS = 60_000;

const TABS = [
  ['today', 'Azi', '<path d="M3 12h4l3-8 4 16 3-8h4"/>'],
  ['sales', 'Vânzări', '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>'],
  [
    'team',
    'Angajați',
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.3-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.6c2.6.2 4.3 1.9 5 5.4"/>',
  ],
  ['plan', 'Plan', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>'],
  ['taxes', 'Taxe', '<path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 6v.01M8 12v.01M8 18v.01"/>'],
  [
    'settings',
    'Setări',
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  ],
];

async function refresh({ full = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  state.error = '';
  renderLivePill();
  try {
    const jobs = [loadLive()];
    const { date: today } = chisinauNow();
    if (full || !state.baseline || (state.live && state.live.date !== today)) jobs.push(loadBaseline());
    if (full || !state.goals) jobs.push(loadGoals());
    if (full || !state.daily || (state.live && state.live.date !== today))
      jobs.push(
        loadDaily().catch(() => {
          state.daily = [];
        })
      );
    await Promise.all(jobs);
  } catch (err) {
    if (err.auth) {
      logout(err.message);
      return;
    }
    state.error = err.message;
  } finally {
    state.loading = false;
  }
  renderStoreFilter();
  render();
}

function startLive() {
  stopLive();
  state.timer = setInterval(() => {
    if (!document.hidden && state.tab === 'today') refresh();
  }, LIVE_INTERVAL_MS);
  state.ticker = setInterval(renderLivePill, 5_000);
}

function stopLive() {
  clearInterval(state.timer);
  clearInterval(state.ticker);
}

function renderTabs() {
  const nav = $('#tabs');
  nav.innerHTML = TABS.map(
    ([id, label, icon]) =>
      `<button type="button" data-tab="${id}" aria-current="${state.tab === id ? 'page' : 'false'}">` +
      `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>` +
      `<span>${label}</span></button>`
  ).join('');
}

function renderStoreFilter() {
  const names = [
    ...new Set(
      [...(state.live?.transactions || []), ...(state.baseline || [])].map((t) => t.store).filter((s) => s && s !== '—')
    ),
  ].sort();
  const options = [['all', 'Toate'], ...names.map((n) => [n, n.replace(/^MAGNET\s*/i, 'MAGNET ')])];
  $('#store-filter').innerHTML = options
    .map(
      ([v, l]) => `<button type="button" data-store="${esc(v)}" aria-pressed="${state.store === v}">${esc(l)}</button>`
    )
    .join('');
}

function renderLivePill() {
  const pill = $('#live-pill'),
    text = $('#live-text');
  if (!state.live && !state.loading) {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;
  pill.classList.toggle('is-error', !!state.error);
  pill.classList.toggle('is-loading', state.loading);
  if (state.loading) {
    text.textContent = 'Se actualizează…';
    return;
  }
  if (state.error) {
    text.textContent = 'Eroare · reîncearcă';
    return;
  }
  const s = Math.round((Date.now() - state.live.fetchedAt) / 1000);
  text.textContent = 'Live · ' + (s < 10 ? 'acum' : s < 60 ? `acum ${s} s` : `acum ${Math.round(s / 60)} min`);
}

export function render() {
  renderTabs();
  renderLivePill();
  $('#filterbar').hidden =
    state.tab === 'sales' ||
    state.tab === 'team' ||
    state.tab === 'plan' ||
    state.tab === 'taxes' ||
    state.tab === 'settings' ||
    !getKey();
  // The sales dashboard and the Taxe page keep their state across live refreshes.
  if (state.tab === 'sales' && salesHost.isConnected && !state.salesFresh) return;
  if (state.tab === 'taxes' && $('#taxes-frame')?.dataset.tab === state.tab) return;
  const view = $('#view');
  if (state.tab === 'today') {
    const scrolled = $('.feed')?.scrollTop || 0;
    view.innerHTML = renderToday();
    afterTodayRender();
    if (scrolled) $('.feed').scrollTop = scrolled;
  } else if (state.tab === 'plan') view.innerHTML = renderPlan();
  else if (state.tab === 'settings') {
    view.innerHTML = renderSettings();
    if (!state.pay.bonusLoading && !state.pay.bonusTried) loadBonus(); // also after "Angajați", which reads only the bonus
  } else if (state.tab === 'sales') {
    mountSales(view);
  } else if (state.tab === 'taxes') {
    view.innerHTML = renderTaxesFrame();
    bindTaxesFrame();
  } else if (state.tab === 'team') {
    view.innerHTML = renderPayroll();
    if (!state.pay.data && !state.pay.loading && !state.pay.error) loadPayroll();
  } else {
    state.tab = 'today';
    view.innerHTML = renderToday();
    afterTodayRender();
  }
}

// The reports of the "Vânzări" tab (reports/), loaded only when the tab opens.
const salesHost = Object.assign(document.createElement('div'), { id: 'dash-host', className: 'dash-host' });

async function mountSales(view) {
  state.salesFresh = false;
  view.replaceChildren(salesHost);
  salesHost.innerHTML = '<p class="muted">Se încarcă rapoartele…</p>';
  const reports = await import('./reports/index.mjs?v=635f2b822c');
  await reports.styles;
  reports.renderDashboard(salesHost);
}

function renderTaxesFrame() {
  return `<iframe id="taxes-frame" data-tab="taxes" class="dash-frame" src="../taxe/?embed=1" title="Taxe MAGNET" loading="eager"></iframe>`;
}

function bindTaxesFrame() {
  const frame = $('#taxes-frame');
  if (!frame) return;
  const fit = () => {
    try {
      const doc = frame.contentDocument;
      if (doc) frame.style.height = Math.max(720, doc.documentElement.scrollHeight) + 'px';
    } catch (_) {}
  };
  frame.addEventListener('load', () => {
    fit();
    try {
      new ResizeObserver(fit).observe(frame.contentDocument.body);
    } catch (_) {}
  });
}

const loginBox = passwordLogin($('#login'), {
  page: 'Vânzări',
  what: 'Vânzările de azi, rapoartele și angajații.',
  onSubmit: async (key, remember) => {
    await api({ action: 'diagnostics' }, key);
    setKey(key, remember);
    await enter();
  },
});

function showApp(on) {
  $('#login').hidden = on;
  $('#tabs').hidden = !on;
  $('#filterbar').hidden = !on;
  teamUser(on ? 'Administrator' : '', () => logout(), 'Vânzările, angajații și planul lunii.');
  if (!on) {
    $('#view').innerHTML = '';
    $('#live-pill').hidden = true;
  }
}

function logout(message = '') {
  stopLive();
  clearKey();
  Object.assign(state, {
    live: null,
    baseline: null,
    goals: null,
    seenReceipts: new Set(),
    freshReceipts: new Set(),
    error: '',
  });
  showApp(false);
  loginBox.setError(message);
}

async function enter() {
  showApp(true);
  render();
  await refresh({ full: true });
  startLive();
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    state.tab = tab.dataset.tab;
    state.drawn = false;
    render();
    window.scrollTo({ top: 0 });
    history.replaceState(null, '', '#' + state.tab);
    return;
  }
  const store = e.target.closest('[data-store]');
  if (store) {
    state.store = store.dataset.store;
    state.drawn = false;
    prevValues.clear();
    renderStoreFilter();
    render();
    return;
  }
  const forecast = e.target.closest('[data-action=open-forecast]');
  if (forecast) {
    sessionStorage.setItem('magnet-dashboard-view', 'forecast');
    state.tab = 'sales';
    state.salesFresh = true;
    render();
    window.scrollTo({ top: 0 });
    history.replaceState(null, '', '#sales');
    return;
  }
  if (e.target.closest('[data-action=refresh]') || e.target.closest('#live-pill')) {
    refresh();
    return;
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && getKey() && state.live && Date.now() - state.live.fetchedAt > LIVE_INTERVAL_MS) refresh();
});

// ---------- start ----------
page.render = render;
const fromHash = location.hash.slice(1);
if (TABS.some(([id]) => id === fromHash)) state.tab = fromHash;
renderTabs();
if (getKey()) {
  api({ action: 'diagnostics' })
    .then(enter)
    .catch((err) => (err.auth ? logout('Sesiunea a expirat. Introdu parola din nou.') : enter()));
} else {
  showApp(false);
}
