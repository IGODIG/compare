// This month next to the same month in past years.
import { dash, dashboardMoney, dashboardToday } from './shared.mjs?v=7dc2367a0c';

function dashboardTodayInPastYears(rows, stats, m) {
  const today = dashboardToday(),
    Y = Number(today.slice(0, 4)),
    day = Number(today.slice(8, 10));
  if (Number(today.slice(5, 7)) !== m || !stats.length) return '';
  const net = (d) =>
    rows
      .filter((t) => t.date === d)
      .reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0);
  const iso = (d) => {
    const x = new Date(d + 'T12:00:00Z'),
      wd = x.getUTCDay() || 7;
    x.setUTCDate(x.getUTCDate() + 4 - wd);
    const y = x.getUTCFullYear();
    return { y, w: Math.ceil(((x - Date.UTC(y, 0, 1, 12)) / 864e5 + 1) / 7), wd };
  };
  const fromIso = (y, w, wd) => {
    const j = new Date(Date.UTC(y, 0, 4, 12));
    j.setUTCDate(j.getUTCDate() - ((j.getUTCDay() || 7) - 1) + (w - 1) * 7 + wd - 1);
    const r = j.toISOString().slice(0, 10);
    return iso(r).w === w ? r : null;
  };
  const t = iso(today),
    dn = (d) =>
      new Intl.DateTimeFormat('ro-MD', { weekday: 'short', timeZone: 'UTC' })
        .format(new Date(d + 'T12:00:00Z'))
        .replace('.', '');
  const mm = String(m).padStart(2, '0'),
    dd = String(day).padStart(2, '0');
  const label = new Intl.DateTimeFormat('ro-MD', { day: 'numeric', month: 'long' }).format(
      new Date(today + 'T12:00:00')
    ),
    rangeLabel =
      '1–' +
      day +
      ' ' +
      new Intl.DateTimeFormat('ro-MD', { month: 'short' }).format(new Date(today + 'T12:00:00')).replace('.', '');
  const body = stats
    .map((s) => {
      const sameDate = s.y + '-' + mm + '-' + dd;
      const wdDate = s.y === Y ? today : fromIso(s.y, t.w, t.wd),
        cur = s.y === Y;
      const toDay = s.cum[Math.min(day, s.cum.length) - 1] || 0;
      return (
        '<tr' +
        (cur ? ' class="forecast-current"' : '') +
        '><td data-label="An"><b>' +
        s.y +
        '</b></td><td data-label="' +
        label +
        '">' +
        dashboardMoney(net(sameDate)) +
        ' <small>' +
        dn(sameDate) +
        (cur ? ' · până acum' : '') +
        '</small></td><td data-label="Aceeași zi din săpt. ' +
        t.w +
        '">' +
        (wdDate
          ? dashboardMoney(net(wdDate)) +
            ' <small>' +
            dn(wdDate) +
            ' ' +
            wdDate.slice(8, 10) +
            '.' +
            wdDate.slice(5, 7) +
            '</small>'
          : '—') +
        '</td><td data-label="' +
        rangeLabel +
        '">' +
        dashboardMoney(toDay) +
        '</td><td data-label="Toată luna">' +
        (cur ? '<small>în curs</small>' : dashboardMoney(s.net)) +
        '</td></tr>'
      );
    })
    .join('');
  return (
    '<div class="dashboard-table-wrap today-past"><table class="dashboard-table"><thead><tr><th>An</th><th>' +
    label +
    '</th><th>Aceeași zi din săpt. ' +
    t.w +
    '</th><th>' +
    rangeLabel +
    '</th><th>Toată luna</th></tr></thead><tbody>' +
    body +
    '</tbody></table></div>'
  );
}

export function dashboardMonthCompareMarkup(rows, f) {
  const m = dash.compareMonth || f.curM,
    mm = String(m).padStart(2, '0'),
    today = dashboardToday();
  const years = [...new Set(rows.map((t) => Number((t.date || '').slice(0, 4))).filter(Boolean))].sort();
  const stats = years
    .map((y) => {
      const r = rows.filter((t) => (t.date || '').startsWith(y + '-' + mm)),
        sales = r.filter((t) => t.type !== 'return');
      const net = r.reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0),
        receipts = new Set(sales.map((t) => t.receipt)).size,
        items = sales.reduce((s, t) => s + Number(t.quantity || 0), 0);
      const days = new Date(y, m, 0).getDate(),
        partial = today.startsWith(y + '-' + mm);
      const daily = Array.from({ length: days }, (_, i) =>
        r
          .filter((t) => Number(t.date.slice(8, 10)) === i + 1)
          .reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0)
      );
      let c = 0;
      const cum = daily.map((v) => (c += v));
      return {
        y,
        net,
        receipts,
        items,
        avg: receipts ? sales.reduce((s, t) => s + Math.abs(Number(t.price) || 0), 0) / receipts : 0,
        partial,
        cum,
        days,
        has: r.length > 0,
      };
    })
    .filter((x) => x.has);
  const colors = ['#64748b', '#8b5cf6', '#22e6df', '#ffd60a'];
  const opts = Array.from(
    { length: 12 },
    (_, i) =>
      '<option value="' +
      (i + 1) +
      '"' +
      (i + 1 === m ? ' selected' : '') +
      '>' +
      new Intl.DateTimeFormat('ro-MD', { month: 'long' }).format(new Date(2024, i, 15)) +
      '</option>'
  ).join('');
  if (!stats.length)
    return (
      '<section class="dashboard-panel"><header><div><span class="category-kicker">COMPARĂ O LUNĂ</span><h2>Aceeași lună în fiecare an</h2></div><label class="forecast-month">Luna<select id="dash-compare-month">' +
      opts +
      '</select></label></header><div class="dashboard-empty">Nu există vânzări pentru luna aleasă.</div></section>'
    );
  const W = 900,
    H = 250,
    L = 56,
    R = 12,
    T = 14,
    B = 30,
    plotW = W - L - R,
    plotH = H - T - B,
    max = Math.max(1, ...stats.flatMap((s) => s.cum)) * 1.06,
    x = (d) => L + ((d - 1) / 30) * plotW,
    y = (v) => T + plotH - (Math.max(0, v) / max) * plotH;
  const grid =
    [0, 0.5, 1]
      .map(
        (p) =>
          '<line x1="' +
          L +
          '" x2="' +
          (W - R) +
          '" y1="' +
          y(max * p).toFixed(1) +
          '" y2="' +
          y(max * p).toFixed(1) +
          '" stroke="#39445a"/><text x="' +
          (L - 8) +
          '" y="' +
          (y(max * p) + 4).toFixed(1) +
          '" text-anchor="end">' +
          Math.round((max * p) / 1000) +
          'k</text>'
      )
      .join('') +
    [1, 5, 10, 15, 20, 25, 31]
      .map((d) => '<text x="' + x(d).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + d + '</text>')
      .join('');
  const lines = stats
    .map((s, i) => {
      const upto = s.partial ? Number(today.slice(8, 10)) : s.days,
        pts = s.cum
          .slice(0, upto)
          .map((v, d) => x(d + 1).toFixed(1) + ',' + y(v).toFixed(1))
          .join(' ');
      return (
        '<polyline points="' +
        pts +
        '" fill="none" stroke="' +
        colors[(colors.length - stats.length + i) % colors.length] +
        '" stroke-width="' +
        (i === stats.length - 1 ? 3 : 2) +
        '" stroke-linejoin="round"><title>' +
        s.y +
        ': ' +
        dashboardMoney(s.net) +
        '</title></polyline>'
      );
    })
    .join('');
  const cards = stats
    .map((s, i) => {
      const prev = stats[i - 1],
        upto = s.partial ? Number(today.slice(8, 10)) : null,
        prevNet = prev ? (upto ? prev.cum[Math.min(upto, prev.cum.length) - 1] || 0 : prev.net) : 0,
        d = prev && prevNet ? ((s.net - prevNet) / prevNet) * 100 : null;
      return (
        '<article class="dashboard-kpi forecast-year-card" style="--year-color:' +
        colors[(colors.length - stats.length + i) % colors.length] +
        '"><small>' +
        s.y +
        (s.partial ? ' · până azi' : '') +
        '</small><strong>' +
        dashboardMoney(s.net) +
        '</strong><span>' +
        s.receipts.toLocaleString('ro-MD') +
        ' bonuri · ' +
        s.items.toLocaleString('ro-MD') +
        ' buc · bon mediu ' +
        dashboardMoney(s.avg) +
        (d == null
          ? ''
          : ' · <b class="' +
            (d >= 0 ? 'forecast-up' : 'forecast-down') +
            '">' +
            (d >= 0 ? '+' : '') +
            d.toFixed(0) +
            '% față de ' +
            prev.y +
            (upto ? ' (aceleași ' + upto + ' zile: ' + dashboardMoney(prevNet) + ')' : '') +
            '</b>') +
        '</span></article>'
      );
    })
    .join('');
  return (
    '<section class="dashboard-panel analytics-panel"><header><div><span class="category-kicker">COMPARĂ O LUNĂ</span><h2>' +
    new Intl.DateTimeFormat('ro-MD', { month: 'long' }).format(new Date(2024, m - 1, 15)) +
    ' în fiecare an</h2><p>Vânzări nete cumulate pe zilele lunii. Linia groasă e anul cel mai recent.</p></div><label class="forecast-month">Luna<select id="dash-compare-month">' +
    opts +
    '</select></label></header><div class="forecast-legend">' +
    stats
      .map(
        (s, i) =>
          '<span><i style="background:' +
          colors[(colors.length - stats.length + i) % colors.length] +
          '"></i>' +
          s.y +
          '</span>'
      )
      .join('') +
    '</div><div class="analytics-chart-wrap"><svg class="analytics-chart" viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" role="img" aria-label="Comparație pe ani pentru luna aleasă">' +
    grid +
    lines +
    '</svg></div>' +
    dashboardTodayInPastYears(rows, stats, m) +
    '<div class="dashboard-summary forecast-kpis">' +
    cards +
    '</div></section>'
  );
}
