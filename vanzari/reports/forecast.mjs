// The forecast of the year, for the shop and for each store.
import { esc } from '../../assets/js/common.mjs?v=2cdce1e771';
import { dash, dashboardISO, dashboardMoney, dashboardToday } from './shared.mjs?v=2ce151df67';
import { dashboardLoadHistory } from './data.mjs?v=56e02afaa6';
import { dashboardMonthCompareMarkup } from './compare.mjs?v=13288ae13c';

function dashboardForecastModel(rows) {
  const today = dashboardToday(),
    Y = Number(today.slice(0, 4)),
    curM = Number(today.slice(5, 7)),
    dayOfMonth = Number(today.slice(8, 10));
  const byYM = new Map();
  for (const t of rows) {
    if (!t.date) continue;
    const k = t.date.slice(0, 7);
    byYM.set(k, (byYM.get(k) || 0) + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0));
  }
  const pastYears = [...new Set([...byYM.keys()].map((k) => Number(k.slice(0, 4))))].filter((y) => y < Y).sort();
  const months = Array.from({ length: 12 }, (_, i) => {
    const m = i + 1,
      mm = String(m).padStart(2, '0'),
      past = pastYears.filter((y) => byYM.has(y + '-' + mm)).map((y) => byYM.get(y + '-' + mm));
    return {
      m,
      label: new Intl.DateTimeFormat('ro-MD', { month: 'short' }).format(new Date(Y, i, 15)).replace('.', ''),
      avg: past.length ? past.reduce((s, v) => s + v, 0) / past.length : null,
      years: past.length,
      actual: byYM.get(Y + '-' + mm) ?? null,
    };
  });
  // Trend: how this year's closed months compare with the same months in past years.
  const closed = months.filter((x) => x.m < curM && x.avg && x.actual != null),
    sumA = closed.reduce((s, x) => s + x.actual, 0),
    sumAvg = closed.reduce((s, x) => s + x.avg, 0);
  const growth = sumAvg > 0 ? sumA / sumAvg : 1;
  const daysInMonth = new Date(Y, curM, 0).getDate();
  for (const x of months) {
    if (x.m < curM) {
      x.kind = 'real';
      x.value = x.actual || 0;
    } else if (x.m === curM) {
      const seasonal = x.avg ? x.avg * growth : null,
        pace = ((x.actual || 0) / Math.max(1, dayOfMonth - 1 || 1)) * daysInMonth;
      x.kind = 'current';
      x.value = Math.max(x.actual || 0, seasonal ?? pace);
      x.pace = pace;
    } else {
      x.kind = 'forecast';
      x.value = x.avg ? x.avg * growth : 0;
    }
    x.diff = x.avg ? ((x.value - x.avg) / x.avg) * 100 : null;
  }
  const pastTotals = pastYears.map((y) => ({
    y,
    total: months.reduce((s, x) => s + (byYM.get(y + '-' + String(x.m).padStart(2, '0')) || 0), 0),
    full: Array.from({ length: 12 }, (_, i) => byYM.has(y + '-' + String(i + 1).padStart(2, '0'))).every(Boolean),
  }));
  const avgYear = months.reduce((s, x) => s + (x.avg || 0), 0),
    total = months.reduce((s, x) => s + x.value, 0),
    ytd = months.filter((x) => x.m <= curM).reduce((s, x) => s + (x.actual || 0), 0);
  return { Y, curM, dayOfMonth, months, growth, pastYears, pastTotals, avgYear, total, ytd };
}

function dashboardForecastMarkup(f) {
  const pct = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(0) + '%');
  const yearsLabel = f.pastYears.length ? f.pastYears.join('–') : '—';
  if (!f.pastYears.length)
    return '<div class="dashboard-empty">Pentru prognoză e nevoie de cel puțin un an anterior în baza de date.</div>';
  const W = 900,
    H = 300,
    L = 56,
    R = 12,
    T = 16,
    B = 40,
    plotW = W - L - R,
    plotH = H - T - B,
    step = plotW / 12,
    bw = Math.min(26, step * 0.34);
  const max = Math.max(1, ...f.months.flatMap((x) => [x.avg || 0, x.value || 0])) * 1.08;
  const y = (v) => T + plotH - (Math.max(0, v) / max) * plotH;
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((p) => {
      const v = max * p,
        yy = y(v);
      return (
        '<line x1="' +
        L +
        '" x2="' +
        (W - R) +
        '" y1="' +
        yy.toFixed(1) +
        '" y2="' +
        yy.toFixed(1) +
        '" stroke="#39445a" stroke-width="1"/><text x="' +
        (L - 8) +
        '" y="' +
        (yy + 4).toFixed(1) +
        '" text-anchor="end">' +
        (v >= 1000 ? Math.round(v / 1000) + 'k' : Math.round(v)) +
        '</text>'
      );
    })
    .join('');
  const bars = f.months
    .map((x, i) => {
      const cx = L + i * step + step / 2,
        ax = cx - bw - 2,
        bx = cx + 2,
        col = x.kind === 'real' ? 'url(#fcReal)' : x.kind === 'current' ? 'url(#fcCurrent)' : 'url(#fcForecast)';
      const avgBar = x.avg
        ? '<rect x="' +
          ax.toFixed(1) +
          '" y="' +
          y(x.avg).toFixed(1) +
          '" width="' +
          bw.toFixed(1) +
          '" height="' +
          (T + plotH - y(x.avg)).toFixed(1) +
          '" rx="4" fill="#4b5568"><title>Media ' +
          yearsLabel +
          ': ' +
          dashboardMoney(x.avg) +
          '</title></rect>'
        : '';
      const curActual =
        x.kind === 'current' && x.actual
          ? '<rect x="' +
            bx.toFixed(1) +
            '" y="' +
            y(x.actual).toFixed(1) +
            '" width="' +
            bw.toFixed(1) +
            '" height="' +
            (T + plotH - y(x.actual)).toFixed(1) +
            '" rx="4" fill="#22e6df"><title>Realizat până azi: ' +
            dashboardMoney(x.actual) +
            '</title></rect>'
          : '';
      const main =
        '<rect x="' +
        bx.toFixed(1) +
        '" y="' +
        y(x.value).toFixed(1) +
        '" width="' +
        bw.toFixed(1) +
        '" height="' +
        (T + plotH - y(x.value)).toFixed(1) +
        '" rx="4" fill="' +
        col +
        '"' +
        (x.kind !== 'real' ? ' stroke="#ffd60a" stroke-width="1.2" stroke-dasharray="4 3"' : '') +
        '><title>' +
        (x.kind === 'real' ? 'Realizat' : x.kind === 'current' ? 'Prognoză luna curentă' : 'Prognoză') +
        ': ' +
        dashboardMoney(x.value) +
        '</title></rect>';
      return (
        '<g>' +
        avgBar +
        main +
        curActual +
        '<text x="' +
        cx.toFixed(1) +
        '" y="' +
        (H - 14) +
        '" text-anchor="middle">' +
        esc(x.label) +
        '</text></g>'
      );
    })
    .join('');
  const svg =
    '<svg class="analytics-chart" viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" role="img" aria-label="Prognoză ' +
    f.Y +
    ' pe luni față de media anilor ' +
    yearsLabel +
    '"><defs><linearGradient id="fcReal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22e6df"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient><linearGradient id="fcForecast" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd60a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd60a" stop-opacity=".12"/></linearGradient><linearGradient id="fcCurrent" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd60a" stop-opacity=".35"/><stop offset="1" stop-color="#ffd60a" stop-opacity=".08"/></linearGradient></defs>' +
    grid +
    bars +
    '</svg>';
  const legend =
    '<div class="forecast-legend"><span><i style="background:#4b5568"></i>Media ' +
    yearsLabel +
    '</span><span><i style="background:linear-gradient(#22e6df,#8b5cf6)"></i>' +
    f.Y +
    ' realizat</span><span><i class="dashed"></i>' +
    f.Y +
    ' prognoză</span></div>';
  const growthPct = (f.growth - 1) * 100;
  const cards = [
    [
      'Total ' + f.Y + ' estimat',
      dashboardMoney(f.total),
      'realizat ' + dashboardMoney(f.ytd) + ' + prognoză pentru restul anului',
    ],
    ['Media unui an (' + yearsLabel + ')', dashboardMoney(f.avgYear), 'suma mediilor lunare din anii trecuți'],
    [
      f.Y + ' față de medie',
      pct(f.avgYear ? ((f.total - f.avgYear) / f.avgYear) * 100 : null),
      'diferența estimată pe tot anul',
    ],
    ['Ritm ' + f.Y, pct(growthPct), 'lunile încheiate din ' + f.Y + ' față de aceleași luni din anii trecuți'],
  ]
    .map(
      (c) =>
        '<article class="dashboard-kpi"><small>' +
        c[0] +
        '</small><strong>' +
        c[1] +
        '</strong><span>' +
        c[2] +
        '</span></article>'
    )
    .join('');
  const rowsHtml = f.months
    .map(
      (x) =>
        '<tr' +
        (x.kind === 'current' ? ' class="forecast-current"' : '') +
        '><td>' +
        esc(x.label) +
        '</td><td>' +
        (x.avg ? dashboardMoney(x.avg) : '—') +
        '</td><td>' +
        (x.kind === 'real'
          ? dashboardMoney(x.value)
          : x.kind === 'current'
            ? dashboardMoney(x.actual || 0) + ' <small>până azi</small>'
            : '—') +
        '</td><td>' +
        (x.kind === 'real' ? '—' : dashboardMoney(x.value)) +
        '</td><td class="' +
        (x.diff == null ? '' : x.diff >= 0 ? 'forecast-up' : 'forecast-down') +
        '">' +
        pct(x.diff) +
        '</td></tr>'
    )
    .join('');
  const years = f.pastTotals
    .map(
      (t) =>
        '<span>' +
        t.y +
        ': <b>' +
        dashboardMoney(t.total) +
        '</b>' +
        (t.full ? '' : ' <small>(an incomplet)</small>') +
        '</span>'
    )
    .join('');
  return (
    '<section class="dashboard-panel analytics-panel"><header><div><span class="category-kicker">PROGNOZĂ ' +
    f.Y +
    '</span><h2>Pe luni, față de media anilor trecuți</h2><p>Gri: media aceleiași luni din ' +
    yearsLabel +
    '. Lunile viitoare = media lunii × ritmul de anul acesta (' +
    pct(growthPct) +
    ').</p></div></header>' +
    legend +
    '<div class="analytics-chart-wrap">' +
    svg +
    '</div><div class="forecast-years">' +
    years +
    '</div></section><div class="dashboard-summary forecast-kpis">' +
    cards +
    '</div><section class="dashboard-panel"><div class="dashboard-table-wrap"><table class="dashboard-table"><thead><tr><th>Luna</th><th>Media ' +
    yearsLabel +
    '</th><th>Realizat ' +
    f.Y +
    '</th><th>Prognoză ' +
    f.Y +
    '</th><th>Față de medie</th></tr></thead><tbody>' +
    rowsHtml +
    '</tbody></table></div><p class="dashboard-footnote">Prognoza este o estimare statistică, nu vânzări realizate. Filtrele Magazin, Angajat și Produs se aplică; intervalul „De la / Până la” nu, pentru că prognoza folosește tot istoricul.</p></section>'
  );
}

// Forecast per store; the shop total is the sum. A store without past-year
// history (opened this year) uses its own average day of the last 8 weeks.
function dashboardStoreForecast(rows, storeName) {
  const sr = rows.filter((t) => t.store === storeName),
    model = dashboardForecastModel(sr);
  if (model.pastYears.length)
    return {
      store: storeName,
      kind: 'history',
      growth: model.growth,
      months: model.months.map((x) => x.value),
      ytd: model.ytd,
      total: model.total,
      model,
    };
  const today = dashboardToday(),
    Y = Number(today.slice(0, 4)),
    curM = Number(today.slice(5, 7)),
    dom = Number(today.slice(8, 10));
  const net = (t) => (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0),
    from = (() => {
      const d = new Date(today + 'T12:00:00');
      d.setDate(d.getDate() - 56);
      return dashboardISO(d);
    })();
  const first = sr.reduce((m, t) => (t.date < m ? t.date : m), today),
    recent = sr.filter((t) => t.date >= from && t.date < today),
    span = Math.max(1, Math.round((Date.parse(today) - Date.parse(first > from ? first : from)) / 864e5));
  const avgDay = recent.reduce((s, t) => s + net(t), 0) / span,
    byM = new Map();
  for (const t of sr)
    if (t.date.startsWith(String(Y)))
      byM.set(Number(t.date.slice(5, 7)), (byM.get(Number(t.date.slice(5, 7))) || 0) + net(t));
  const months = Array.from({ length: 12 }, (_, i) => {
    const m = i + 1,
      dim = new Date(Y, m, 0).getDate();
    if (m < curM) return byM.get(m) || 0;
    if (m === curM) return (byM.get(m) || 0) + avgDay * (dim - dom);
    return avgDay * dim;
  });
  return {
    store: storeName,
    kind: 'recent',
    avgDay,
    first,
    months,
    ytd: [...byM.values()].reduce((a, b) => a + b, 0),
    total: months.reduce((a, b) => a + b, 0),
  };
}

function dashboardStoreForecastMarkup(parts, model) {
  const curM = model.curM,
    sum = (f) => parts.reduce((s, p) => s + f(p), 0),
    pct = (v) => (v >= 0 ? '+' : '') + v.toFixed(0) + '%';
  const monthName = new Intl.DateTimeFormat('ro-MD', { month: 'long' }).format(new Date(model.Y, curM - 1, 15));
  const rowsHtml = parts
    .map(
      (p) =>
        '<tr><td><b>' +
        esc(p.store) +
        '</b><br><small>' +
        (p.kind === 'history'
          ? 'ritm ' + pct((p.growth - 1) * 100) + ' față de anii trecuți'
          : 'deschis din ' +
            p.first.split('-').reverse().join('.') +
            ' · media lui pe zi ' +
            dashboardMoney(p.avgDay)) +
        '</small></td><td data-label="Estimat ' +
        esc(monthName) +
        '">' +
        dashboardMoney(p.months[curM - 1]) +
        '</td><td data-label="Realizat ' +
        model.Y +
        '">' +
        dashboardMoney(p.ytd) +
        '</td><td data-label="Estimat ' +
        model.Y +
        '"><b>' +
        dashboardMoney(p.total) +
        '</b></td></tr>'
    )
    .join('');
  return (
    '<section class="dashboard-panel"><header><div><span class="category-kicker">PROGNOZĂ PE MAGAZINE · ' +
    model.Y +
    '</span><h2>MAGNET 1 + MAGNET 2 = total</h2><p>Fiecare magazin e estimat separat; totalul de mai jos și graficul sunt suma lor.</p></div></header><div class="dashboard-table-wrap"><table class="dashboard-table store-forecast"><thead><tr><th>Magazin</th><th>Estimat ' +
    esc(monthName) +
    '</th><th>Realizat ' +
    model.Y +
    '</th><th>Estimat ' +
    model.Y +
    '</th></tr></thead><tbody>' +
    rowsHtml +
    '<tr class="forecast-current"><td><b>Total</b></td><td data-label="Estimat ' +
    esc(monthName) +
    '"><b>' +
    dashboardMoney(sum((p) => p.months[curM - 1])) +
    '</b></td><td data-label="Realizat ' +
    model.Y +
    '"><b>' +
    dashboardMoney(sum((p) => p.ytd)) +
    '</b></td><td data-label="Estimat ' +
    model.Y +
    '"><b>' +
    dashboardMoney(sum((p) => p.total)) +
    '</b></td></tr></tbody></table></div></section>'
  );
}

export async function dashboardRenderForecast(out) {
  out.innerHTML = '<div class="dashboard-empty">Se încarcă istoricul complet din baza MAGNET…</div>';
  try {
    const all = await dashboardLoadHistory();
    if (dash.view !== 'forecast') return;
    const store = document.querySelector('#dash-store')?.value || 'all',
      employee = document.querySelector('#dash-employee')?.value || 'all',
      q = (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro');
    const rows = all.filter(
      (t) =>
        (store === 'all' || t.store === store) &&
        (employee === 'all' || t.employee === employee) &&
        (!q || (t.product || '').toLocaleLowerCase('ro').includes(q))
    );
    const model = dashboardForecastModel(rows);
    let storesHtml = '';
    if (store === 'all') {
      const names = [...new Set(rows.map((t) => t.store))].filter((n) => n && n !== '—').sort();
      const parts = names.map((n) => dashboardStoreForecast(rows, n));
      if (parts.length > 1) {
        // The total is the sum of the stores, month by month.
        model.months.forEach((x, i) => {
          if (x.kind !== 'real') {
            x.value = parts.reduce((s, p) => s + p.months[i], 0);
            x.diff = x.avg ? ((x.value - x.avg) / x.avg) * 100 : null;
          }
        });
        model.total = model.months.reduce((s, x) => s + x.value, 0);
        storesHtml = dashboardStoreForecastMarkup(parts, model);
      }
    }
    out.innerHTML = storesHtml + dashboardMonthCompareMarkup(rows, model) + dashboardForecastMarkup(model);
  } catch (err) {
    if (dash.view === 'forecast') out.innerHTML = '<div class="dashboard-empty">' + esc(err.message) + '</div>';
  }
}
