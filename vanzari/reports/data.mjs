// Goals and the whole sales history, read from the MAGNET database.
import { API, request } from '../../assets/js/common.mjs?v=63def4e7cb';
import { adminKey, dash, dashboardISO, dashboardToday } from './shared.mjs?v=7dc2367a0c';

export async function dashboardGoalsRequest(body) {
  const key = adminKey();
  const res = await request(API + '?action=goals', {
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Dashboard-Key': key },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Obiectivul nu a putut fi accesat în baza MAGNET.');
  dash.goals = Object.fromEntries((data.goals || []).map((g) => [g.period, Number(g.amount)]));
  dash.goalsError = '';
  return dash.goals;
}

// Per-store goals ("<period>@<store>") add up to the total; the store filter picks one store.
export function dashboardGoalFor(ym) {
  if (!dash.goals) return Number(localStorage.getItem('magnet-monthly-goal') || 0);
  const g = dash.goals,
    one = (st) => g[ym + '@' + st] ?? g['default@' + st] ?? 0,
    stores = [
      ...new Set(
        Object.keys(g)
          .filter((k) => k.includes('@'))
          .map((k) => k.split('@')[1])
      ),
    ],
    sel = document.querySelector('#dash-store')?.value || 'all';
  if (sel !== 'all' && stores.length) return one(sel);
  if (stores.length) return stores.reduce((s, st) => s + one(st), 0);
  return g[ym] ?? g.default ?? 0;
}

export async function dashboardLoadHistory() {
  if (dash.history) return dash.history;
  if (dash.historyLoading) return dash.historyLoading;
  const key = adminKey(),
    to = dashboardToday();
  dash.historyLoading = (async () => {
    const all = [];
    let cursor = '2024-01-01';
    while (cursor <= to) {
      const dt = new Date(cursor + 'T12:00:00');
      dt.setDate(dt.getDate() + 119);
      const end = [dashboardISO(dt), to].sort()[0];
      const res = await request(API + '?from=' + cursor + '&to=' + end + '&action=database', {
        headers: { Accept: 'application/json', 'X-Dashboard-Key': key },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Eroare la citirea istoricului');
      all.push(...(data.transactions || []));
      const nx = new Date(end + 'T12:00:00');
      nx.setDate(nx.getDate() + 1);
      cursor = dashboardISO(nx);
    }
    dash.history = all;
    return all;
  })();
  try {
    return await dash.historyLoading;
  } finally {
    dash.historyLoading = null;
  }
}
