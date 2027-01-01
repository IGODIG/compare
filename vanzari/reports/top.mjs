// The best selling products, by day, week, month, season or year.
import { esc } from '../../assets/js/common.mjs?v=63def4e7cb';
import { dash, dashboardISO, dashboardMoney, dashboardToday } from './shared.mjs?v=7dc2367a0c';
import { dashboardLoadHistory } from './data.mjs?v=ac6e7e7ef8';

function dashboardTopRange(type, offset, today) {
  if (type === 'day') {
    const x = new Date(today + 'T12:00:00');
    x.setDate(x.getDate() + offset);
    const d = dashboardISO(x);
    return {
      from: d,
      to: d,
      label:
        offset === 0
          ? 'Azi'
          : offset === -1
            ? 'Ieri'
            : new Intl.DateTimeFormat('ro-MD', { weekday: 'long', day: 'numeric', month: 'long' }).format(x),
    };
  }
  const d = new Date(today + 'T12:00:00'),
    iso = (x) => dashboardISO(x);
  if (type === 'week') {
    const mon = new Date(d);
    mon.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
    const sun = new Date(mon);
    sun.setDate(mon.getDate() + 6);
    return {
      from: iso(mon),
      to: iso(sun),
      label:
        'Săptămâna ' +
        (() => {
          const t = new Date(Date.UTC(mon.getFullYear(), mon.getMonth(), mon.getDate() + 3));
          const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
          return 1 + Math.round(((t - y0) / 864e5 - 3 + ((y0.getUTCDay() + 6) % 7)) / 7);
        })(),
    };
  }
  const y = d.getFullYear();
  let m = d.getMonth(),
    len = 1,
    name;
  if (type === 'season') {
    len = 3;
    const sm = m === 11 ? 11 : m < 2 ? -1 : m - ((m - 2) % 3);
    m = sm;
  }
  if (type === 'year') {
    len = 12;
    m = 0;
  }
  const start = new Date(y, m + offset * len, 1, 12),
    end = new Date(start.getFullYear(), start.getMonth() + len, 0, 12);
  if (type === 'month') name = new Intl.DateTimeFormat('ro-MD', { month: 'long', year: 'numeric' }).format(start);
  else if (type === 'season') {
    const sIdx = Math.floor(((start.getMonth() + 1) % 12) / 3);
    name =
      ['Iarna', 'Primăvara', 'Vara', 'Toamna'][sIdx] +
      ' ' +
      (sIdx === 0 ? start.getFullYear() + '–' + (start.getFullYear() + 1) : start.getFullYear());
  } else name = 'Anul ' + start.getFullYear();
  return { from: iso(start), to: iso(end), label: name.charAt(0).toUpperCase() + name.slice(1) };
}

// Discount cards and prepaid SIM numbers are not goods: keep them out of product counts and rankings.
export const dashboardIsNonProduct = (name) =>
  /card de reducere|^nr (orange|moldcell|unite)/i.test(String(name || '').trim());

function dashboardTopList(rows, from, to) {
  const map = new Map();
  for (const t of rows) {
    if (!t.date || t.date < from || t.date > to || dashboardIsNonProduct(t.product)) continue;
    const n = t.product || 'Necunoscut',
      v = map.get(n) || { name: n, qty: 0, net: 0 };
    const sign = t.type === 'return' ? -1 : 1;
    v.qty += sign * Math.abs(Number(t.quantity) || 0);
    v.net += sign * Math.abs(Number(t.price) || 0);
    map.set(n, v);
  }
  return [...map.values()].filter((v) => v.qty > 0).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ro'));
}

const DASH_CATEGORIES = [
  ['Pelicule', /pelicul|hidrogel|folie/i],
  ['Sticle de protecție', /sticl/i],
  ['Huse', /\bhus|carcas/i],
  ['Cabluri', /cablu|cable/i],
  ['Încărcătoare', /înc[ăa]rc|incarc|adaptor|charger/i],
  ['Suporturi auto', /suport|holder/i],
  ['Căști', /c[ăa][șs]ti|airpods|headset/i],
  ['AUX', /\baux\b/i],
];

function dashboardCategoryOf(name) {
  return (DASH_CATEGORIES.find(([, re]) => re.test(name)) || ['Altele'])[0];
}

function dashboardByCategory(list) {
  const m = new Map();
  for (const v of list) {
    const c = dashboardCategoryOf(v.name),
      o = m.get(c) || { name: c, qty: 0, net: 0 };
    o.qty += v.qty;
    o.net += v.net;
    m.set(c, o);
  }
  return m;
}

function dashboardTopMarkup(rows) {
  const today = dashboardToday(),
    r = dashboardTopRange(dash.topType, dash.topOffset, today);
  // A running period is compared with the same days last year, not with the whole period.
  const curTo = r.to > today ? today : r.to,
    prevYear = {
      from: Number(r.from.slice(0, 4)) - 1 + r.from.slice(4),
      to: Number(curTo.slice(0, 4)) - 1 + curTo.slice(4),
    };
  const list = dashboardTopList(rows, r.from, r.to),
    top = list.slice(0, 5),
    lastList = dashboardTopList(rows, prevYear.from, prevYear.to);
  const totalQty = list.reduce((s, v) => s + v.qty, 0),
    totalNet = list.reduce((s, v) => s + v.net, 0),
    maxQty = Math.max(1, ...top.map((v) => v.qty));
  const types = [
    ['day', 'Zi'],
    ['week', 'Săptămână'],
    ['month', 'Lună'],
    ['season', 'Sezon'],
    ['year', 'An'],
  ];
  const share = (v) => (totalQty ? (v.qty / totalQty) * 100 : 0),
    fmtShare = (p) => p.toLocaleString('ro-MD', { maximumFractionDigits: p < 10 ? 1 : 0 }) + '%';
  const rowsHtml = top.length
    ? top
        .map((v, i) => {
          const li = lastList.findIndex((x) => x.name === v.name),
            pos = 1 + list.filter((x) => x.qty > v.qty).length;
          return (
            '<li class="t5-row"><span class="t5-rank r' +
            pos +
            '">' +
            pos +
            '</span><div class="t5-body"><div class="t5-line"><span class="t5-name" title="' +
            esc(v.name) +
            '">' +
            esc(v.name) +
            '</span><b>' +
            v.qty.toLocaleString('ro-MD') +
            ' buc</b></div><div class="t5-bar"><i style="width:' +
            ((v.qty / maxQty) * 100).toFixed(1) +
            '%"></i></div><div class="t5-meta">' +
            dashboardMoney(v.net) +
            ' · ' +
            fmtShare(share(v)) +
            ' din bucăți' +
            (li >= 0 ? ' · anul trecut locul ' + (li + 1) : '') +
            '</div></div></li>'
          );
        })
        .join('')
    : '<div class="dashboard-empty">Nu există vânzări în această perioadă.</div>';
  const cats = [...dashboardByCategory(list).values()].sort((a, b) => b.net - a.net),
    prevCats = dashboardByCategory(lastList),
    catMax = Math.max(1, ...cats.map((c) => c.net));
  const catHtml = cats.length
    ? cats
        .map((c) => {
          const p = prevCats.get(c.name),
            d = p && p.net > 0 ? ((c.net - p.net) / p.net) * 100 : null;
          return (
            '<li class="t5-cat"><div class="t5-line"><span class="t5-name">' +
            esc(c.name) +
            '</span><b>' +
            dashboardMoney(c.net) +
            '</b></div><div class="t5-bar"><i style="width:' +
            ((Math.max(0, c.net) / catMax) * 100).toFixed(1) +
            '%"></i></div><div class="t5-meta">' +
            c.qty.toLocaleString('ro-MD') +
            ' buc' +
            (d == null
              ? ' · fără date anul trecut'
              : ' · <b class="' +
                (d >= 0 ? 'forecast-up' : 'forecast-down') +
                '">' +
                (d >= 0 ? '+' : '') +
                d.toFixed(0) +
                '%</b> față de anul trecut (' +
                dashboardMoney(p.net) +
                ')') +
            '</div></li>'
          );
        })
        .join('')
    : '';
  return (
    '<section class="dashboard-panel top5-panel"><header class="t5-head"><div><span class="category-kicker">TOP 5 PRODUSE</span><p><b class="t5-dates">' +
    esc(r.label) +
    ' · ' +
    (r.from === curTo
      ? r.from.split('-').reverse().join('.')
      : r.from.split('-').reverse().join('.').slice(0, 5) + ' – ' + curTo.split('-').reverse().join('.')) +
    (curTo < r.to ? ' (până azi)' : '') +
    '</b><br>' +
    totalQty.toLocaleString('ro-MD') +
    ' buc vândute · ' +
    dashboardMoney(totalNet) +
    ' · ' +
    list.length +
    ' produse diferite</p></div><div class="t5-controls"><div class="analytics-switch">' +
    types
      .map(
        ([k, l]) =>
          '<button type="button" data-top-type="' +
          k +
          '" aria-pressed="' +
          (dash.topType === k) +
          '">' +
          l +
          '</button>'
      )
      .join('') +
    '</div><div class="t5-nav"><button type="button" data-top-step="-1" aria-label="Perioada anterioară">‹ Înapoi</button><button type="button" data-top-step="0"' +
    (dash.topOffset === 0 ? ' disabled' : '') +
    '>Acum</button><button type="button" data-top-step="1" aria-label="Perioada următoare"' +
    (dash.topOffset >= 0 ? ' disabled' : '') +
    '>Înainte ›</button></div></div></header><ol class="t5-list">' +
    rowsHtml +
    '</ol>' +
    (catHtml
      ? '<h3 class="t5-sub">Pe categorii <span>față de ' +
        (curTo < r.to
          ? 'aceleași zile (' +
            prevYear.from.slice(8, 10) +
            '.' +
            prevYear.from.slice(5, 7) +
            '–' +
            prevYear.to.slice(8, 10) +
            '.' +
            prevYear.to.slice(5, 7) +
            '.' +
            prevYear.to.slice(0, 4) +
            ')'
          : 'aceeași perioadă de anul trecut') +
        '</span></h3><ol class="t5-list">' +
        catHtml +
        '</ol>'
      : '') +
    '</section>'
  );
}

export async function dashboardRenderTop(slot) {
  slot.innerHTML = '<div class="dashboard-empty">Se încarcă istoricul pentru top produse…</div>';
  try {
    const all = await dashboardLoadHistory();
    if (!slot.isConnected) return;
    const store = document.querySelector('#dash-store')?.value || 'all',
      employee = document.querySelector('#dash-employee')?.value || 'all';
    slot.innerHTML = dashboardTopMarkup(
      all.filter((t) => (store === 'all' || t.store === store) && (employee === 'all' || t.employee === employee))
    );
  } catch (err) {
    slot.innerHTML = '<div class="dashboard-empty">' + esc(err.message) + '</div>';
  }
}
