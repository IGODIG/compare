// Tab "Azi": live sales, the chart of the day, estimates and the receipts.
import { addDays, esc } from '../assets/js/common.mjs?v=63def4e7cb';
import { weekDates, monthDates, isoWeek } from './estimates.mjs?v=f44f3b3838';
import {
  $,
  BASELINE_WEEKS,
  aggregate,
  chisinauNow,
  estimatorFor,
  goalFor,
  lei,
  longDate,
  minutes,
  monthName,
  num,
  page,
  pct,
  receiptKey,
  shortDate,
  state,
  storeMatch,
  weekday,
  weekdayPlural,
} from './shared.mjs?v=58d6cedeb4';

function todayModel() {
  const { date: today, time: now } = chisinauNow();
  const liveRows = (state.live?.transactions || []).filter(storeMatch);
  const base = (state.baseline || []).filter(storeMatch);
  const nowMin = minutes(now);
  const wd = weekday(today);
  const sameDays = [];
  for (let w = 1; w <= BASELINE_WEEKS; w++) sameDays.push(addDays(today, -7 * w));
  const perDay = sameDays
    .map((d) => {
      const rows = base.filter((t) => t.date === d);
      return {
        date: d,
        rows,
        soFar: aggregate(rows.filter((t) => minutes(t.time) <= nowMin)).net,
        full: aggregate(rows).net,
      };
    })
    .filter((d) => d.rows.length);
  const avgSoFar = perDay.length ? perDay.reduce((s, d) => s + d.soFar, 0) / perDay.length : null;
  const avgFull = perDay.length ? perDay.reduce((s, d) => s + d.full, 0) / perDay.length : null;
  const agg = aggregate(liveRows);
  const projection = avgFull != null && avgSoFar != null ? agg.net + Math.max(0, avgFull - avgSoFar) : null;

  // Cumulative by 15-minute step for chart: today vs average same weekday.
  const opening = Math.min(9 * 60, ...[...liveRows, ...perDay.flatMap((d) => d.rows)].map((t) => minutes(t.time)));
  const closing = Math.max(19 * 60, ...[...liveRows, ...perDay.flatMap((d) => d.rows)].map((t) => minutes(t.time)));
  const start = Math.floor(opening / 60) * 60,
    end = Math.ceil(closing / 60) * 60;
  const steps = [];
  for (let m = start; m <= end; m += 15) steps.push(m);
  const cum = (rows, m) => aggregate(rows.filter((t) => minutes(t.time) <= m)).net;
  const avgSeries = perDay.length
    ? steps.map((m) => perDay.reduce((s, d) => s + cum(d.rows, m), 0) / perDay.length)
    : [];
  const todaySeries = steps.filter((m) => m <= nowMin + 15).map((m) => cum(liveRows, m));

  // Store split today
  const stores = new Map();
  for (const t of liveRows) {
    const s = t.store || '—';
    stores.set(s, (stores.get(s) || 0) + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0));
  }

  // Receipts feed
  const receipts = new Map();
  for (const t of liveRows) {
    const k = receiptKey(t);
    if (!receipts.has(k))
      receipts.set(k, {
        key: k,
        time: t.time,
        store: t.store,
        employee: t.employee,
        type: t.type,
        total: 0,
        lines: [],
      });
    const r = receipts.get(k);
    r.total += (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0);
    r.lines.push(t);
  }
  const feed = [...receipts.values()].sort((a, b) => minutes(b.time) - minutes(a.time));

  // Month and goal
  const month = today.slice(0, 7);
  const monthNet = aggregate(base.filter((t) => t.date.startsWith(month))).net + agg.net;
  const goal = goalFor(month, state.store);
  const daysInMonth = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0).getDate();
  const daysLeft = daysInMonth - Number(today.slice(8, 10)) + 1;
  const neededPerDay = goal > monthNet ? (goal - monthNet) / daysLeft : 0;

  const est = estimatorFor(today, agg.net);
  const estToday = est ? est.estimatePeriod([today]).estimate : null;
  const estWeek = est
    ? { ...est.estimatePeriod(weekDates(today)), past: est.pastWeeks(today), week: isoWeek(today).week }
    : null;
  const estMonth = est ? { ...est.estimatePeriod(monthDates(today)), past: est.pastMonths(today) } : null;
  return {
    today,
    now,
    nowMin,
    wd,
    agg,
    avgSoFar,
    avgFull,
    projection,
    perDay,
    steps,
    avgSeries,
    todaySeries,
    stores,
    feed,
    monthNet,
    goal,
    daysLeft,
    neededPerDay,
    est,
    estToday,
    estWeek,
    estMonth,
  };
}

function renderEstimates(m) {
  if (!m.est)
    return state.daily
      ? ''
      : `<section class="card o2 est-card"><h2>Estimări</h2><p class="muted">Se încarcă istoricul…</p></section>`;
  const dd = (iso) =>
    new Intl.DateTimeFormat('ro-MD', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
      .format(new Date(iso + 'T12:00:00Z'))
      .replace(/\./g, '');
  // One comparison per year: the same weekday last year(s) (what a Monday sells vs a Monday).
  const refs = m.est.dayBasis(m.today),
    byYear = new Map();
  for (const r of refs) {
    const y = r.date.slice(0, 4);
    if (!byYear.has(y) || r.kind === 'weekday') byYear.set(y, r);
  }
  const chip = (label, value, est) => {
    const d = value > 0 && est > 0 ? ((est - value) / value) * 100 : null;
    return `<span class="cmp"><small>${label}</small><b>${lei(value)}</b>${d != null ? `<em class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}%</em>` : ''}</span>`;
  };
  const row = (label, hint, actual, estimate, chips, goal) => {
    const p = estimate > 0 ? Math.min(100, (actual / estimate) * 100) : 0;
    const g = goal && estimate ? Math.min(100, (goal / Math.max(goal, estimate)) * 100) : null;
    return `<div class="est-row">
      <div class="est-top"><div><span>${label}</span><small>${hint}</small></div><div class="est-val"><small>estimat</small><strong>~${lei(estimate)}</strong></div></div>
      <div class="est-bar"><i style="width:${p.toFixed(1)}%"></i>${g != null ? `<em style="left:${g.toFixed(1)}%" title="obiectiv"></em>` : ''}</div>
      <div class="est-meta"><span>realizat <b>${lei(actual)}</b></span>${goal ? `<span>obiectiv <b>${lei(goal)}</b></span>` : ''}</div>
      ${chips ? `<div class="cmp-list"><small class="cmp-label">Anii trecuți</small>${chips}</div>` : ''}
    </div>`;
  };
  const dayChips = [...byYear.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((r) => chip(dd(r.date) + ' ' + r.date.slice(0, 4), r.net, m.estToday))
    .join('');
  const yearChips = (list, est) => list.map((x) => chip(String(x.year), x.net, est)).join('');
  const how = m.est.parts
    .map((p) =>
      p.kind === 'history'
        ? `<li><b>${esc(p.store)}</b>: media acelorași zile din anii trecuți, ajustată cu ritmul de acum (${p.est.trend >= 1 ? 'vinde cu ' + Math.round((p.est.trend - 1) * 100) + '% mai mult' : 'vinde cu ' + Math.round((1 - p.est.trend) * 100) + '% mai puțin'} decât în aceleași săptămâni de anul trecut).</li>`
        : `<li><b>${esc(p.store)}</b>: magazin nou (din ${shortDate(p.first)}), deci media lui pe zi a săptămânii din ultimele 8 săptămâni.</li>`
    )
    .join('');
  return `<section class="card o2 est-card">
    <div class="card-head"><h2>Estimări</h2><span class="muted est-sub">ce va ieși până la final, în ritmul de acum</span></div>
    ${row('Azi', esc(dd(m.today)), m.agg.net, m.estToday, dayChips)}
    ${row(`Săptămâna ${m.estWeek.week}`, 'luni – duminică', m.estWeek.actual, m.estWeek.estimate, yearChips(m.estWeek.past, m.estWeek.estimate))}
    ${row(
      monthName(m.today).replace(/^./, (c) => c.toUpperCase()),
      `${m.daysLeft} zile rămase`,
      m.estMonth.actual,
      m.estMonth.estimate,
      yearChips(m.estMonth.past, m.estMonth.estimate),
      m.goal
    )}
    <details class="est-how"><summary>Cum se calculează?</summary><ul>${how}</ul><p>Totalul e suma magazinelor. ▲/▼ arată estimarea de acum față de anul respectiv.</p></details>
  </section>`;
}

export function renderToday() {
  if (!state.live) {
    return state.error
      ? `<section class="mg-error" role="alert"><h2>Nu s-au putut încărca datele</h2><p>${esc(state.error)}</p><button type="button" data-action="refresh">Încearcă din nou</button></section>`
      : `<section class="card skeleton"><div></div><div></div><div></div></section>`;
  }
  const m = todayModel();
  const delta = m.avgSoFar ? ((m.agg.net - m.avgSoFar) / m.avgSoFar) * 100 : null;
  const deltaClass = delta == null ? '' : delta >= 0 ? 'up' : 'down';
  const goalPct = m.goal ? Math.min(100, (m.monthNet / m.goal) * 100) : 0;

  const hero = `
  <section class="card hero-card o1">
    <div class="hero-head"><span class="kicker">${esc(longDate(m.today))}</span><button type="button" class="link-btn" data-action="refresh">Actualizează</button></div>
    <div class="hero-value"><span data-count="net" data-value="${m.agg.net}" data-fmt="lei">${lei(m.agg.net)}</span><span class="delta-badge" id="net-delta" hidden></span></div>
    <div class="hero-sub">${
      m.avgSoFar != null
        ? `<b class="${deltaClass}">${pct(delta)}</b> față de media ultimelor ${m.perDay.length} ${weekdayPlural(m.today)} până la ${esc(m.now)} (${lei(m.avgSoFar)})`
        : 'Nu există încă zile comparabile în istoric.'
    }</div>
    <div class="hero-stats">
      <div><small>Bonuri</small><strong><span data-count="receipts" data-value="${m.agg.receipts}" data-fmt="num">${num(m.agg.receipts)}</span></strong></div>
      <div><small>Bon mediu</small><strong><span data-count="avg" data-value="${m.agg.avg}" data-fmt="lei">${lei(m.agg.avg)}</span></strong></div>
      <div><small>Produse</small><strong><span data-count="items" data-value="${m.agg.items}" data-fmt="num">${num(m.agg.items)}</span> buc</strong></div>
      <div><small>Estimat azi</small><strong>${m.estToday != null ? lei(m.estToday) : m.projection != null ? lei(m.projection) : '—'}</strong></div>
    </div>
  </section>`;

  const goal = `
  <section class="card goal-card o3">
    <div class="goal-ring" data-ring="${goalPct.toFixed(1)}" style="--p:${state.drawn ? goalPct.toFixed(1) : 0}"><span>${m.goal ? goalPct.toFixed(0) + '%' : '—'}</span></div>
    <div class="goal-body">
      <span class="kicker">Obiectiv ${esc(new Intl.DateTimeFormat('ro-MD', { month: 'long', timeZone: 'UTC' }).format(new Date(m.today + 'T12:00:00Z')))}</span>
      <strong><span data-count="month" data-value="${m.monthNet}" data-fmt="lei">${lei(m.monthNet)}</span> <small>/ ${m.goal ? lei(m.goal) : 'nesetat'}</small></strong>
      <p>${!m.goal ? 'Setează obiectivul în tab-ul Plan.' : m.monthNet >= m.goal ? 'Obiectiv atins. 🎉' : `Rămân ${lei(m.goal - m.monthNet)} · ~${lei(m.neededPerDay)} pe zi în următoarele ${m.daysLeft} zile`}${m.estMonth && m.goal ? `<br>Estimarea lunii: <b class="${m.estMonth.estimate >= m.goal ? 'up' : 'down'}">~${lei(m.estMonth.estimate)}</b> (${pct((m.estMonth.estimate / m.goal - 1) * 100)} față de obiectiv)` : ''}</p>
    </div>
  </section>`;

  const chart = renderDayChart(m);

  const storeTotal = [...m.stores.values()].reduce((s, v) => s + Math.max(0, v), 0) || 1;
  const stores =
    state.store === 'all' && m.stores.size > 1
      ? `
  <section class="card o5">
    <h2>Pe magazine azi</h2>
    <div class="split">${[...m.stores.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(
        ([s, v], i) =>
          `<div class="split-row"><span>${esc(s)}</span><div class="bar"><i class="c${i % 3}" style="width:${((Math.max(0, v) / storeTotal) * 100).toFixed(1)}%"></i></div><b>${lei(v)}</b></div>`
      )
      .join('')}</div>
  </section>`
      : '';

  const feed = `
  <section class="card o6">
    <div class="card-head"><h2>Ultimele vânzări</h2><span class="muted">${m.feed.length} bonuri azi</span></div>
    ${
      m.feed.length
        ? `<ol class="feed">${m.feed
            .slice(0, 20)
            .map(
              (r) => `
      <li class="${state.freshReceipts.has(r.key) ? 'is-new' : ''}${r.type === 'return' ? ' is-return' : ''}${state.openReceipt === r.key ? ' is-open' : ''}" data-receipt="${esc(r.key)}" tabindex="0" role="button" aria-expanded="${state.openReceipt === r.key}">
        <time>${esc(r.time)}</time>
        <div class="feed-main">
          <div class="feed-products">${r.lines
            .slice(0, 3)
            .map((l) => esc(l.product) + (Number(l.quantity) > 1 ? ` <span>×${num(l.quantity)}</span>` : ''))
            .join(' · ')}${r.lines.length > 3 ? ` <span>+${r.lines.length - 3}</span>` : ''}</div>
          <div class="feed-meta">${esc(r.store)} · ${esc(r.employee)}${r.type === 'return' ? ' · retur' : ''}</div>
        </div>
        <b>${lei(r.total)}</b>
        ${state.openReceipt === r.key ? `<div class="receipt-detail">${r.lines.map((l) => `<div><span>${esc(l.product)}</span><span>${num(l.quantity)} × ${lei(Math.abs(Number(l.price) || 0) / (Number(l.quantity) || 1))}</span><b>${lei(Math.abs(Number(l.price) || 0))}</b></div>`).join('')}<div class="receipt-foot"><span>Bon ${esc(r.lines[0]?.receipt || '')}</span><b>${lei(r.total)}</b></div></div>` : ''}
      </li>`
            )
            .join('')}</ol>`
        : `<p class="muted">Încă nicio vânzare azi.</p>`
    }
  </section>`;

  const err = state.error ? `<div class="notice">⚠ ${esc(state.error)} Afișez ultimele date primite.</div>` : '';
  return (
    err +
    `<div class="grid-today"><div class="col c1">${hero}${chart}</div><div class="col c2">${renderEstimates(m)}</div><div class="col c3">${goal}${stores}${feed}</div></div>`
  );
}

function renderDayChart(m) {
  if (!m.steps.length) return '';
  // On a wide screen the drawing gets the real size of its card (fitDayChart), so it fills it and the text keeps its size.
  const [W, H] = state.chartSize || [640, 220];
  const L = 44,
    R = 10,
    T = 12,
    B = 26;
  const pw = W - L - R,
    ph = H - T - B;
  const max = Math.max(1, ...m.avgSeries, ...m.todaySeries) * 1.1;
  const x = (i) => L + (i / (m.steps.length - 1)) * pw;
  const y = (v) => T + ph - (Math.max(0, v) / max) * ph;
  const path = (series) => series.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1)).join('');
  const area = m.todaySeries.length
    ? path(m.todaySeries) +
      `L${x(m.todaySeries.length - 1).toFixed(1)},${(T + ph).toFixed(1)}L${x(0).toFixed(1)},${(T + ph).toFixed(1)}Z`
    : '';
  const hours = m.steps.map((s, i) => [s, i]).filter(([s]) => s % 120 === 0);
  const grid = [0.5, 1]
    .map(
      (p) =>
        `<line x1="${L}" x2="${W - R}" y1="${y((max * p) / 1.1).toFixed(1)}" y2="${y((max * p) / 1.1).toFixed(1)}"/><text x="${L - 6}" y="${(y((max * p) / 1.1) + 4).toFixed(1)}" text-anchor="end">${Math.round(((max * p) / 1.1 / 1000) * 10) / 10}k</text>`
    )
    .join('');
  const nowIdx = m.todaySeries.length - 1;
  state.chart = { W, H, L, T, pw, ph, steps: m.steps, today: m.todaySeries, avg: m.avgSeries, x, y };
  return `
  <section class="card o4">
    <div class="card-head"><h2>Cum merge ziua</h2><div class="legend"><span><i class="lg-today"></i>Azi</span><span><i class="lg-avg"></i>Media ${esc(weekdayPlural(m.today))}</span></div></div>
    <svg class="day-chart${state.drawn ? '' : ' draw'}" id="day-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vânzări cumulate azi față de media zilelor similare">
      <defs><linearGradient id="todayFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd400" stop-opacity=".35"/><stop offset="1" stop-color="#ffd400" stop-opacity="0"/></linearGradient></defs>
      <g class="grid">${grid}</g>
      ${m.avgSeries.length ? `<path class="avg-line" d="${path(m.avgSeries)}"/>` : ''}
      ${area ? `<path d="${area}" fill="url(#todayFill)"/><path class="today-line" pathLength="1" d="${path(m.todaySeries)}"/>` : ''}
      ${nowIdx >= 0 ? `<circle class="now-dot" cx="${x(nowIdx).toFixed(1)}" cy="${y(m.todaySeries[nowIdx]).toFixed(1)}" r="5"/>` : ''}
      <g class="cursor" id="chart-cursor" visibility="hidden"><line y1="${T}" y2="${T + ph}"/><circle class="c-today" r="5"/><circle class="c-avg" r="4"/></g>
      <rect class="hit" x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"/>
      <g class="axis">${hours.map(([s, i]) => `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === m.steps.length - 1 ? 'end' : 'middle'}">${String(s / 60).padStart(2, '0')}:00</text>`).join('')}</g>
    </svg>
    <div class="chart-tip" id="chart-tip" hidden></div>
  </section>`;
}

export const prevValues = new Map();

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const ease = (t) => 1 - Math.pow(1 - t, 3);

function animateCounts() {
  document.querySelectorAll('[data-count]').forEach((el) => {
    const key = el.dataset.count,
      to = Number(el.dataset.value) || 0,
      fmt = el.dataset.fmt === 'lei' ? lei : num;
    const from = prevValues.has(key) ? prevValues.get(key) : 0;
    prevValues.set(key, to);
    if (key === 'net' && prevValues.has('__net_seen') && to > from) {
      const badge = $('#net-delta');
      if (badge) {
        badge.textContent = '+' + lei(to - from);
        badge.hidden = false;
        badge.classList.remove('pop');
        void badge.offsetWidth;
        badge.classList.add('pop');
      }
    }
    if (key === 'net') prevValues.set('__net_seen', 1);
    if (from === to || reduceMotion) {
      el.textContent = fmt(to);
      return;
    }
    const start = performance.now(),
      dur = 900;
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      el.textContent = fmt(from + (to - from) * ease(t));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// One screen without scrolling: the same condition as in styles.css ("one screen").
const oneScreen = matchMedia('(min-width: 1200px) and (min-height: 740px)');

function fitDayChart() {
  const svg = $('#day-chart');
  if (!svg) return;
  const size = oneScreen.matches ? [Math.round(svg.clientWidth), Math.round(svg.clientHeight)] : null;
  if (size && (size[0] < 200 || size[1] < 100)) return;
  if (String(size) === String(state.chartSize || null)) return;
  state.chartSize = size;
  svg.closest('.card').outerHTML = renderDayChart(todayModel());
}

let resizeTimer = 0;

window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.tab !== 'today' || !$('#day-chart')) return;
    fitDayChart();
    bindChartCursor();
  }, 150);
});

export function afterTodayRender() {
  fitDayChart();
  animateCounts();
  const ring = document.querySelector('[data-ring]');
  if (ring && !state.drawn)
    requestAnimationFrame(() => requestAnimationFrame(() => ring.style.setProperty('--p', ring.dataset.ring)));
  if (state.live) state.drawn = true;
  bindChartCursor();
}

function bindChartCursor() {
  const svg = $('#day-chart'),
    tip = $('#chart-tip'),
    cur = $('#chart-cursor'),
    c = state.chart;
  if (!svg || !c) return;
  const move = (ev) => {
    const box = svg.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * c.W;
    const i = Math.max(0, Math.min(c.steps.length - 1, Math.round(((px - c.L) / c.pw) * (c.steps.length - 1))));
    const xx = c.x(i),
      t = c.today[i],
      a = c.avg[i];
    cur.setAttribute('visibility', 'visible');
    cur.querySelector('line').setAttribute('x1', xx);
    cur.querySelector('line').setAttribute('x2', xx);
    const ct = cur.querySelector('.c-today'),
      ca = cur.querySelector('.c-avg');
    if (t != null) {
      ct.setAttribute('cx', xx);
      ct.setAttribute('cy', c.y(t));
      ct.style.display = '';
    } else ct.style.display = 'none';
    if (a != null) {
      ca.setAttribute('cx', xx);
      ca.setAttribute('cy', c.y(a));
      ca.style.display = '';
    } else ca.style.display = 'none';
    const hh = String(Math.floor(c.steps[i] / 60)).padStart(2, '0') + ':' + String(c.steps[i] % 60).padStart(2, '0');
    tip.innerHTML = `<b>${hh}</b>${t != null ? `<span><i class="lg-today"></i>Azi ${lei(t)}</span>` : ''}${a != null ? `<span><i class="lg-avg"></i>Media ${lei(a)}</span>` : ''}${t != null && a ? `<span class="${t >= a ? 'up' : 'down'}">${pct((t / a - 1) * 100)}</span>` : ''}`;
    tip.hidden = false;
    const left = (xx / c.W) * box.width;
    tip.style.left = Math.max(8, Math.min(box.width - tip.offsetWidth - 8, left - tip.offsetWidth / 2)) + 'px';
  };
  const leave = () => {
    cur.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', leave);
}

document.addEventListener('click', (e) => {
  const receipt = e.target.closest('[data-receipt]');
  if (receipt) {
    state.openReceipt = state.openReceipt === receipt.dataset.receipt ? null : receipt.dataset.receipt;
    page.render();
    return;
  }
});

document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-receipt]')) {
    e.preventDefault();
    e.target.click();
  }
});
