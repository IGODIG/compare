// Tab "Plan": goals per store and the progress of the month.
import { apiRequest, esc } from '../assets/js/common.mjs?v=2cdce1e771';
import { monthDates } from './estimates.mjs?v=50139174a2';
import {
  $,
  chisinauNow,
  getKey,
  knownStores,
  lei,
  monthNetByStore,
  page,
  state,
  storeEstimator,
  storeGoal,
} from './shared.mjs?v=5d88b41d7c';

export function renderPlan() {
  const { date: today } = chisinauNow();
  const month = today.slice(0, 7);
  const stores = knownStores(),
    done = monthNetByStore(month, today);
  const monthName = new Intl.DateTimeFormat('ro-MD', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(month + '-15T12:00:00Z')
  );
  const anyOwn = stores.some((st) => state.goals?.[month + '@' + st] != null);
  const daysIn = monthDates(today).length,
    dayNo = Number(today.slice(8, 10)),
    daysLeft = daysIn - dayNo + 1;
  const timePct = ((dayNo - 0.5) / daysIn) * 100; // where the month should be today
  // Month-end estimate per store (same model as the Azi tab).
  const live = new Map();
  for (const t of state.live?.transactions || [])
    live.set(t.store, (live.get(t.store) || 0) + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0));
  const estOf = (st) => {
    try {
      return state.daily?.length
        ? storeEstimator(st, today, live.get(st) || 0).est.estimatePeriod(monthDates(today)).estimate
        : null;
    } catch (_) {
      return null;
    }
  };
  const box = (label, g, d, est, extra) => {
    const p = g ? (d / g) * 100 : 0,
      left = Math.max(0, g - d),
      need = g ? left / daysLeft : 0;
    const ep = g && est != null ? (est / g) * 100 : null;
    const status = !g
      ? ''
      : p >= 100
        ? `<span class="plan-chip ok">Atins 🎉</span>`
        : ep != null
          ? `<span class="plan-chip ${ep >= 100 ? 'ok' : ep >= 90 ? 'mid' : 'low'}">${ep >= 100 ? 'Pe drum bun' : ep >= 90 ? 'Aproape' : 'Sub ritm'}</span>`
          : '';
    return `<div class="plan-box${extra.total ? ' plan-total' : ''}">
      <div class="plan-head"><b>${esc(label)}</b>${status}</div>
      ${extra.input || `<div class="plan-total-value" id="goal-total">${g ? lei(g) : '—'}</div>`}
      <div class="plan-bar" title="Linia arată unde ar trebui să fii azi"><i style="width:${Math.min(100, p).toFixed(1)}%"></i><em style="left:${timePct.toFixed(1)}%"></em></div>
      <div class="plan-stats">
        <div><small>Realizat</small><strong>${lei(d)}</strong><span>${g ? p.toFixed(0) + '%' : '—'}</span></div>
        <div><small>Rămas</small><strong>${g ? lei(left) : '—'}</strong><span>${daysLeft} ${daysLeft === 1 ? 'zi' : 'zile'}</span></div>
        <div><small>Necesar / zi</small><strong>${g ? lei(need) : '—'}</strong><span>din azi</span></div>
        <div><small>Estimare lună</small><strong>${est != null ? '~' + lei(est) : '—'}</strong><span>${ep != null ? ep.toFixed(0) + '% din obiectiv' : ''}</span></div>
      </div>
    </div>`;
  };
  const rows = stores
    .map((st) =>
      box(st, storeGoal(month, st), done.get(st) || 0, estOf(st), {
        input: `<label class="goal-input"><input type="number" inputmode="numeric" min="0" step="500" data-goal-store="${esc(st)}" value="${storeGoal(month, st) || ''}" placeholder="obiectiv în lei"><span>L</span></label>`,
      })
    )
    .join('');
  const total = stores.reduce((s, st) => s + storeGoal(month, st), 0),
    totalDone = stores.reduce((s, st) => s + (done.get(st) || 0), 0);
  const ests = stores.map(estOf),
    totalEst = ests.every((x) => x != null) && ests.length ? ests.reduce((a, b) => a + b, 0) : null;
  return `
  <section class="card plan-card">
    <div class="plan-title"><div><h2>Obiectiv lunar · ${esc(monthName)}</h2><p class="muted">Ziua ${dayNo} din ${daysIn} · totalul e suma magazinelor · se salvează pentru toate dispozitivele</p></div></div>
    <form id="goal-form" class="plan-form">
      <div class="plan-grid">
        ${rows || `<p class="muted">Se încarcă magazinele…</p>`}
        ${box('Total magazine', total, totalDone, totalEst, { total: true })}
      </div>
      <div class="plan-actions">
        <label class="check"><input type="checkbox" id="goal-month-only" ${anyOwn ? 'checked' : ''}> <span>Doar pentru ${esc(monthName)}<small>Nebifat: obiectivele se aplică fiecărei luni.</small></span></label>
        <button type="submit" class="btn-primary">Salvează obiectivele</button>
      </div>
      <p class="muted" id="goal-status"></p>
    </form>
  </section>
  <section class="card soon plan-forecast"><div><h2>Prognoza anului</h2><p>Pe luni, pe fiecare magazin, față de media anilor trecuți.</p></div><button type="button" class="btn-ghost" data-action="open-forecast">Vezi prognoza →</button></section>`;
}

document.addEventListener('submit', async (e) => {
  if (e.target.id === 'goal-form') {
    e.preventDefault();
    const status = $('#goal-status'),
      btn = e.target.querySelector('button[type=submit]');
    const period = $('#goal-month-only').checked ? chisinauNow().date.slice(0, 7) : 'default';
    const inputs = [...document.querySelectorAll('[data-goal-store]')].filter((i) => Number(i.value) > 0);
    if (!inputs.length) {
      status.textContent = 'Completează obiectivul cel puțin pentru un magazin.';
      return;
    }
    status.textContent = 'Se salvează…';
    btn.disabled = true;
    try {
      for (const input of inputs) {
        const data = await apiRequest(
          { action: 'goals' },
          { key: getKey(), body: { period, store: input.dataset.goalStore, amount: Number(input.value) } }
        );
        state.goals = Object.fromEntries((data.goals || []).map((g) => [g.period, Number(g.amount)]));
      }
      page.render();
      $('#goal-status').textContent = 'Salvat ✓';
    } catch (err) {
      status.textContent = err.message + ' Obiectivele NU au fost salvate complet.';
      btn.disabled = false;
    }
  }
});

document.addEventListener('input', (e) => {
  if (e.target.matches?.('[data-goal-store]')) {
    const sum = [...document.querySelectorAll('[data-goal-store]')].reduce((s, i) => s + (Number(i.value) || 0), 0);
    $('#goal-total').textContent = sum ? lei(sum) : '—';
    return;
  }
});
