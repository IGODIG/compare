// The sales chart of the chosen period and the same period in past years.
import { esc } from '../../assets/js/common.mjs?v=2cdce1e771';
import { dash, dashboardFiltered, dashboardISO, dashboardMoney, dashboardToday } from './shared.mjs?v=2ce151df67';
import { dashboardLoadHistory } from './data.mjs?v=56e02afaa6';

// Same date range (and same store/employee/product filters) in past years, under the chart title.
export async function dashboardRangePastYears() {
  const el = document.querySelector('#range-past');
  if (!el) return;
  const from = document.querySelector('#sales-from')?.value,
    to = document.querySelector('#sales-to')?.value;
  if (!from || !to) return;
  const cur = dashboardFiltered().filter((t) => t.date >= from && t.date <= to),
    net = (list) => list.reduce((a, t) => a + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0),
    now = net(cur);
  el.innerHTML = '<span class="muted">Se compară cu anii trecuți…</span>';
  const store = document.querySelector('#dash-store')?.value || 'all',
    employee = document.querySelector('#dash-employee')?.value || 'all',
    q = (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro');
  let hist;
  try {
    hist = await dashboardLoadHistory();
  } catch (_) {
    if (document.querySelector('#sales-from')?.value === from && document.querySelector('#sales-to')?.value === to)
      el.textContent = '';
    return;
  }
  // Ignore stale async results when the user changes a filter while history is loading.
  if (
    document.querySelector('#sales-from')?.value !== from ||
    document.querySelector('#sales-to')?.value !== to ||
    (document.querySelector('#dash-store')?.value || 'all') !== store ||
    (document.querySelector('#dash-employee')?.value || 'all') !== employee ||
    (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro') !== q
  )
    return;
  const rows = (Array.isArray(hist) ? hist : hist.transactions || []).filter(
    (t) =>
      (store === 'all' || t.store === store) &&
      (employee === 'all' || t.employee === employee) &&
      (!q || (t.product || '').toLocaleLowerCase('ro').includes(q))
  );
  const shift = (d, k) => Number(d.slice(0, 4)) - k + d.slice(4),
    parts = [];
  for (const k of [1, 2]) {
    const f = shift(from, k),
      tt = shift(to, k);
    if (f < '2024-01-01') continue;
    const v = net(rows.filter((t) => t.date >= f && t.date <= tt));
    if (!v) continue;
    const d = ((now - v) / v) * 100;
    parts.push(
      '<span class="rp"><b>' +
        f.slice(0, 4) +
        ':</b> ' +
        dashboardMoney(v) +
        ' <em class="' +
        (d >= 0 ? 'up' : 'down') +
        '">' +
        (d >= 0 ? '▲' : '▼') +
        ' ' +
        Math.abs(d).toFixed(0) +
        '%</em></span>'
    );
  }
  const lbl = (d) =>
    Number(d.slice(8, 10)) +
    ' ' +
    ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'][Number(d.slice(5, 7)) - 1];
  el.innerHTML = parts.length
    ? '<span class="rp-label">Aceeași perioadă (' +
      lbl(from) +
      (from !== to ? ' – ' + lbl(to) : '') +
      '):</span> ' +
      parts.join('')
    : '<span class="muted">Fără date pentru aceeași perioadă în anii trecuți.</span>';
}

export function dashboardChartMarkup(rows) {
  const modes = {
    day: 'Pe zile',
    week: 'Pe săptămâni',
    weekday: 'Zilele săptămânii',
    month: 'Pe luni',
    period: 'Perioadele lunii',
    hour: 'Pe ore',
  };
  const sums = new Map(),
    weekdays = ['Dum', 'Lun', 'Mar', 'Mie', 'Joi', 'Vin', 'Sâm'];
  for (const t of rows) {
    if (!t.date) continue;
    const d = new Date(t.date + 'T12:00:00');
    let key, label, tick;
    if (dash.chartMode === 'weekday') {
      key = String(d.getDay());
      label = weekdays[d.getDay()];
    } else if (dash.chartMode === 'month') {
      key = t.date.slice(0, 7);
      label = new Intl.DateTimeFormat('ro-MD', { month: 'short', year: '2-digit' }).format(d);
    } else if (dash.chartMode === 'period') {
      const day = d.getDate(),
        bucket = Math.floor((day - 1) / 5);
      key = t.date.slice(0, 7) + '-' + bucket;
      const from = bucket * 5 + 1,
        to = Math.min(bucket * 5 + 5, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate());
      label = String(from).padStart(2, '0') + '–' + String(to).padStart(2, '0');
    } else if (dash.chartMode === 'hour') {
      const hour = Number((t.time || '').slice(0, 2));
      if (!Number.isInteger(hour) || hour < 9 || hour > 19) continue;
      key = String(hour);
      label = String(hour).padStart(2, '0') + ':00';
    } else if (dash.chartMode === 'week') {
      const monday = new Date(d);
      monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      key = dashboardISO(monday);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      label = dashboardISO(monday).slice(5) + ' – ' + dashboardISO(sunday).slice(5);
      tick = dashboardISO(monday).slice(8) + '.' + dashboardISO(monday).slice(5, 7);
    } else {
      key = t.date;
      label =
        d.getDate() +
        ' ' +
        ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'][d.getMonth()];
    }
    if (!sums.has(key)) sums.set(key, { label, tick: tick || label, value: 0 });
    sums.get(key).value += (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0);
  }
  let data = [...sums.entries()].map(([key, v]) => ({ key, ...v }));
  if (dash.chartMode === 'weekday') data.sort((x, y) => Number(x.key) - Number(y.key));
  else if (dash.chartMode === 'hour')
    data = Array.from({ length: 11 }, (_, i) => {
      const h = i + 9;
      return { key: String(h), label: String(h).padStart(2, '0') + ':00', value: sums.get(String(h))?.value || 0 };
    });
  else data.sort((x, y) => x.key.localeCompare(y.key));
  if (dash.chartMode === 'day') data = data.slice(-31);
  if (dash.chartMode === 'week') data = data.slice(-26);
  if (dash.chartMode === 'month') data = data.slice(-24);
  // Phones get a narrower drawing so text stays readable without sideways scrolling.
  // Wide screens: drawn at its real size, as tall as the free space, so the whole tab fits on one screen.
  const narrow = window.innerWidth < 640,
    wide = window.innerWidth >= 1200,
    max = Math.max(1, ...data.map((x) => Math.max(0, x.value))),
    W = narrow ? 400 : wide ? Math.max(900, document.querySelector('#dash-view-content')?.clientWidth - 34 || 0) : 900,
    H = narrow ? 250 : wide ? Math.min(560, Math.max(220, window.innerHeight - 622)) : 270,
    L = narrow ? 6 : 42,
    R = narrow ? 6 : 18,
    T = narrow ? 30 : 30,
    B = narrow ? 40 : 48,
    plotW = W - L - R,
    plotH = H - T - B,
    step = plotW / Math.max(1, data.length),
    bw = Math.min(narrow ? 64 : 80, step * 0.62),
    showValues = data.length <= (narrow ? 8 : 16),
    short = (v) =>
      Math.abs(v) >= 1000
        ? (Math.round(v / 100) / 10).toLocaleString('ro-MD') + 'k'
        : Math.round(v).toLocaleString('ro-MD'),
    every = Math.max(1, Math.ceil((Math.max(...data.map((x) => String(x.tick || x.label).length), 1) * 7.5) / step));
  const bestIdx = data.reduce((b, d, i) => (d.value > (data[b]?.value ?? -Infinity) ? i : b), 0),
    todayKey = dashboardToday();
  const bars = data
    .map((d, i) => {
      const h = Math.max(2, (Math.max(0, d.value) / max) * plotH),
        x = L + i * step + (step - bw) / 2,
        y = T + plotH - h;
      return (
        '<g class="analytics-bar' +
        (i === bestIdx && data.length > 1 ? ' is-best' : '') +
        (dash.chartMode === 'day' && d.key === todayKey ? ' is-today' : '') +
        '"' +
        (dash.chartMode === 'day' ? ' data-dashboard-day="' + d.key + '"' : '') +
        '><title>' +
        esc(d.label) +
        ': ' +
        dashboardMoney(d.value) +
        '</title><rect x="' +
        x.toFixed(1) +
        '" y="' +
        y.toFixed(1) +
        '" width="' +
        bw.toFixed(1) +
        '" height="' +
        h.toFixed(1) +
        '" rx="5" fill="url(#' +
        (i === bestIdx && data.length > 1 ? 'magnetChartBest' : 'magnetChartGradient') +
        ')"><animate attributeName="height" from="0" to="' +
        h.toFixed(1) +
        '" dur=".65s" fill="freeze"/><animate attributeName="y" from="' +
        (T + plotH).toFixed(1) +
        '" to="' +
        y.toFixed(1) +
        '" dur=".65s" fill="freeze"/></rect>' +
        (showValues
          ? '<text class="bar-value" x="' +
            (L + i * step + step / 2).toFixed(1) +
            '" y="' +
            (y - 7).toFixed(1) +
            '" text-anchor="middle">' +
            short(d.value) +
            '</text>'
          : '') +
        '<text x="' +
        (L + i * step + step / 2).toFixed(1) +
        '" y="' +
        (H - 14) +
        '" text-anchor="' +
        (step < 50 && i === data.length - 1 ? 'end' : step < 50 && i === 0 ? 'start' : 'middle') +
        '">' +
        ((data.length - 1 - i) % every === 0 ? esc(d.tick || d.label) : '') +
        '</text></g>'
      );
    })
    .join('');
  const note =
    dash.chartMode === 'hour'
      ? 'Program de analiză: 09:00–19:00. Tranzacțiile în afara acestui interval nu intră în grafic.'
      : dash.chartMode === 'period'
        ? 'Comparație între intervale de câte 5 zile din fiecare lună.'
        : 'Alege perioada de analiză folosind filtrele „De la” și „Până la”.';
  const unit = {
    day: 'pe zi',
    week: 'pe săptămână',
    weekday: 'pe zi a săptămânii',
    month: 'pe lună',
    period: 'pe interval',
    hour: 'pe oră',
  }[dash.chartMode];
  const total = data.reduce((a, d) => a + d.value, 0),
    avg = data.length ? total / data.length : 0,
    best = data[bestIdx];
  const from = document.querySelector('#sales-from')?.value || '',
    to = document.querySelector('#sales-to')?.value || '',
    fmtRange = (d) =>
      Number(d.slice(8, 10)) +
      ' ' +
      ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'][Number(d.slice(5, 7)) - 1];
  const range = from && to ? esc(fmtRange(from) + (from !== to ? ' – ' + fmtRange(to) : '')) : modes[dash.chartMode];
  return (
    '<section class="dashboard-panel analytics-panel"><header><div><span class="category-kicker">ANALIZĂ VÂNZĂRI</span><h2>' +
    range +
    '</h2><p class="trend-summary">' +
    (data.length
      ? 'Total <b>' +
        dashboardMoney(total) +
        '</b> · media ' +
        unit +
        ' <b>' +
        dashboardMoney(avg) +
        '</b>' +
        (data.length > 1 ? ' · cea mai bună: <b>' + esc(best.label) + '</b>, ' + dashboardMoney(best.value) : '')
      : '') +
    '</p><p class="range-past" id="range-past"></p><p class="analytics-note' +
    (dash.chartMode === 'hour' || dash.chartMode === 'period' ? '' : ' basic') +
    '">' +
    note +
    (dash.chartMode === 'day' ? ' Atinge o bară ca să vezi ziua.' : '') +
    '</p></div><div class="analytics-switch">' +
    Object.entries(modes)
      .map(
        ([k, v]) =>
          '<button type="button" data-chart-mode="' +
          k +
          '" aria-pressed="' +
          (dash.chartMode === k) +
          '">' +
          v +
          '</button>'
      )
      .join('') +
    '</div></header><div class="analytics-chart-wrap">' +
    (data.length
      ? '<svg class="analytics-chart overview-chart" viewBox="0 0 ' +
        W +
        ' ' +
        H +
        '" role="img" aria-label="Grafic vânzări ' +
        modes[dash.chartMode] +
        '"><defs><linearGradient id="magnetChartGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22e6df"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient><linearGradient id="magnetChartBest" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe66b"/><stop offset="1" stop-color="#ffb800"/></linearGradient></defs>' +
        [0, 1, 2, 3]
          .map(
            (i) =>
              '<line x1="' +
              L +
              '" x2="' +
              (W - R) +
              '" y1="' +
              (T + (i * plotH) / 3) +
              '" y2="' +
              (T + (i * plotH) / 3) +
              '" stroke="#39445a" stroke-width="1"/>'
          )
          .join('') +
        bars +
        '</svg>'
      : '<p class="dashboard-empty">Nu există tranzacții pentru intervalul selectat.</p>') +
    '</div></section>'
  );
}
