// Stocuri & aprovizionare: what to buy for MAGNET 1 and MAGNET 2, what to move between them, and the supplier order.
// All calculations come from the Worker (worker/stock.js); this page shows them and keeps the manual changes.
import { esc, secret, apiRequest, ask, notify, fmtDate, lei } from '../assets/js/common.mjs?v=417c1e8e54';
import { passwordLogin } from '../assets/js/login.mjs?v=16fc15f09b';
import { orderXlsx } from './xlsx.mjs?v=49033b39dd';

const $ = (s, root = document) => root.querySelector(s);
const view = $('#view');
const KEY = 'magnet-dashboard-key'; // same password as Vânzări
const DRAFT = 'stock-draft';
const DRAFT_DAYS = 7;
const PAGE = 100;
const MAX = 999;
const STORES = ['MAGNET 1', 'MAGNET 2'];
const CLASS = {
  A: 'se vinde repede (20+ pe lună)',
  B: 'vânzare stabilă (8–19 pe lună)',
  C: 'se vinde încet (1–7 pe lună)',
  R: 'se vinde rar, doar la cerere',
  D: 'fără vânzări în 180 de zile',
};
// Outline icons in the style of the Control page.
const ICON = {
  why: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .8c0 1.8-2.5 2.2-2.5 3.8M12 17.2v.1"/></svg>',
  date: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>',
  buy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.6 12h11L21 7H6"/></svg>',
  move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4"/></svg>',
  idle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2h12M6 22h12M7 2v4c0 3 5 4 5 6s-5 3-5 6v4M17 2v4c0 3-5 4-5 6s5 3 5 6v4"/></svg>',
  rest: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 8-9-5-9 5v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>',
  print:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9V3h10v6M7 17H4v-7h16v7h-3"/><path d="M7 14h10v7H7z"/></svg>',
  sheet:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2h8l5 5v15H6z"/><path d="M14 2v5h5M9 12h7M9 16h7M12.5 12v6"/></svg>',
};
const state = {
  data: null,
  tab: 'buy',
  from: 0,
  days: 180,
  optional: false, // Mutări: also show the optional ones
  q: '',
  filter: '',
  shown: PAGE,
  draft: {},
  requestId: '',
  syncing: false,
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : n % 100 === 0 || n % 100 > 19 ? 'de ' + many : many}`;
const pieces = (n) => plural(n, 'bucată', 'bucăți');
const sum = (a) => a[0] + a[1];
const fold = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
const when = (iso) =>
  iso
    ? new Date(iso).toLocaleString('ro-RO', {
        timeZone: 'Europe/Chisinau',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'niciodată';
const api = (params, body) => apiRequest({ action: 'stock', ...params }, { key: secret.read(KEY), body });

// ---------- manual changes (kept on this device until the order is generated) ----------
function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) || 'null');
    state.draft = d && Date.now() - d.at < DRAFT_DAYS * 864e5 ? d.items : {};
  } catch (_) {
    state.draft = {};
  }
}
function saveDraft() {
  try {
    localStorage.setItem(DRAFT, JSON.stringify({ at: Date.now(), items: state.draft }));
  } catch (_) {
    /* storage blocked: the changes live until the page is closed */
  }
}
const off = (i) => Boolean(state.draft[i.id]?.off);
const qty = (i) => (off(i) ? [0, 0] : state.draft[i.id]?.qty || i.order);
const changed = (i) => off(i) || Boolean(state.draft[i.id]?.qty);
function setDraft(i, value) {
  if (!value || (!value.off && String(value.qty) === String(i.order))) delete state.draft[i.id];
  else state.draft[i.id] = value;
  state.requestId = '';
  saveDraft();
}

// ---------- lists ----------
const inBuy = (i) => sum(i.order) > 0 || changed(i);
const LISTS = {
  buy: inBuy,
  move: (i) => Boolean(i.move),
  way: (i) => i.move?.from === state.from, // one direction of the transfers
  idle: (i) => i.idle >= state.days && !inBuy(i) && !i.move, // in stock, not sold for a long time
  rest: (i) => !inBuy(i) && !i.move && i.idle < state.days,
};
const FILTERS = {
  '': () => true,
  urgent: (i) => i.urgent,
  m1: (i) => qty(i)[0] > 0 || i.move?.to === 0,
  m2: (i) => qty(i)[1] > 0 || i.move?.to === 1,
};
const onShelf = (i) => Math.max(0, shelf(i, 0)) + Math.max(0, shelf(i, 1));
const monthly = (i) => i.sold[0][0] + i.sold[1][0];
// What deserves attention first. An order line: sold at least twice in 30 days or with a manual minimum.
// A transfer: the same, but in the store that receives the goods. Only the order of the lists depends on it.
const matters = (i) =>
  state.tab === 'move' ? i.sold[i.move.to][0] >= 2 || i.min[i.move.to] > 0 : monthly(i) >= 2 || sum(i.min) > 0;
// The small lines that "Exclude toată completarea" acts on; quantities typed by hand are left alone.
const fillers = () =>
  state.data.items.filter((i) => inBuy(i) && monthly(i) < 2 && !sum(i.min) && !state.draft[i.id]?.qty);
function visible() {
  const words = fold(state.q).split(/\s+/).filter(Boolean);
  const moving = state.tab === 'move';
  const list = state.data.items
    .filter((i) => (moving ? LISTS.way(i) : LISTS[state.tab](i) && (state.tab !== 'buy' || FILTERS[state.filter](i))))
    .filter((i) => words.every((w) => fold(i.name).includes(w)));
  // Transfers are picked from the shelf by name; the rest starts with what matters most.
  if (moving)
    return list
      .filter((i) => state.optional || matters(i))
      .sort((a, b) => matters(b) - matters(a) || a.name.localeCompare(b.name, 'ro', { numeric: true }));
  if (state.tab === 'idle') return list.sort((a, b) => onShelf(b) - onShelf(a) || b.idle - a.idle);
  if (state.tab === 'rest') return list.sort((a, b) => monthly(b) - monthly(a) || a.name.localeCompare(b.name, 'ro'));
  return list.sort(
    (a, b) =>
      matters(b) - matters(a) || b.urgent - a.urgent || monthly(b) - monthly(a) || a.name.localeCompare(b.name, 'ro')
  );
}
const totals = () =>
  state.data.items.reduce(
    (t, i) => {
      const q = qty(i);
      return [t[0] + q[0], t[1] + q[1], t[2] + (sum(q) > 0 ? 1 : 0)];
    },
    [0, 0, 0]
  );

const shelf = (i, k) => i.stock[k] ?? 0;
function reason(i) {
  if (off(i)) return 'Exclus din această comandă';
  const out = [];
  for (const k of [0, 1]) {
    const lack = i.need[k] - Math.max(0, shelf(i, k));
    if (lack > 0) out.push(shelf(i, k) <= 0 ? `raft gol în M${k + 1}` : `lipsesc ${lack} în M${k + 1}`);
    if (i.on_order[k]) out.push(`${i.on_order[k]} în drum spre M${k + 1}`);
  }
  if (!out.length) out.push(sum(i.need) ? 'stoc suficient' : CLASS[i.cls[0] < i.cls[1] ? i.cls[0] : i.cls[1]]);
  const text = out.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}
const moveText = (i) => `Mută ${i.move.qty} buc. din M${i.move.from + 1} în M${i.move.to + 1}`;

const NO_PIC =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 8-9-5-9 5v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>';
const pic = (i) =>
  NO_PIC + (i.img ? `<img src="${esc(i.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '');

function rowHtml(i) {
  const q = qty(i);
  const level = (k) =>
    `<span class="st-n${k ? '' : ' st-l'}"><b class="${shelf(i, k) < i.need[k] ? 'low' : 'fine'}">${shelf(i, k)}</b>/${i.need[k]}</span>`;
  const input = (k) =>
    `<span class="st-n${k ? '' : ' st-l'}"><input class="st-q" data-k="${k}" type="text" inputmode="numeric" maxlength="3" value="${q[k]}" aria-label="Comandă ${STORES[k]}: ${esc(i.name)}"${off(i) ? ' disabled' : ''}></span>`;
  return `<li class="st-row${off(i) ? ' off' : ''}" data-id="${esc(i.id)}">
    <button type="button" class="st-pic" data-open aria-label="Detalii: ${esc(i.name)}">${pic(i)}</button>
    <div class="st-name"><button type="button" data-open>${esc(i.name)}</button>${i.urgent && !off(i) ? '<em class="st-tag">Urgent</em>' : ''}${i.fresh ? '<em class="st-tag new">Nou</em>' : ''}
      ${i.move ? `<span class="st-move">${esc(moveText(i))}</span>` : ''}<span class="st-why">${esc(reason(i))}</span></div>
    <span class="st-n st-wide st-l">${monthly(i)}</span><span class="st-n st-wide">${i.sold[0][1] + i.sold[1][1]}</span>
    ${level(0)}${level(1)}${input(0)}${input(1)}
    <b class="st-n st-l st-sum">${sum(q)}</b>
    <span class="st-acts st-wide st-l"><button type="button" data-auto${changed(i) && !off(i) ? '' : ' hidden'}>Automat</button><button type="button" data-off>${off(i) ? 'Pune înapoi' : 'Exclude'}</button></span>
  </li>`;
}
// A transfer: how many pieces to take, and both stocks before → after.
const after = (i, k) => shelf(i, k) + (k === i.move.to ? i.move.qty : -i.move.qty);
function moveHtml(i) {
  const store = (k) =>
    `<span>${STORES[k]}: ${shelf(i, k)} → <b class="${k === i.move.to ? 'fine' : ''}">${after(i, k)}</b></span>`;
  const more = qty(i)[i.move.to];
  return `<li class="st-mv" data-id="${esc(i.id)}">
    <button type="button" class="st-pic" data-open aria-label="Detalii: ${esc(i.name)}">${pic(i)}</button>
    <div class="st-name"><button type="button" data-open>${esc(i.name)}</button><span class="st-ba">${store(i.move.from)}${store(i.move.to)}</span>${more ? `<span class="st-rest">Încă ${more} buc. ${more === 1 ? 'este' : 'sunt'} în „Comandă”</span>` : ''}</div>
    <span class="st-take"><b>${i.move.qty}</b>buc.</span></li>`;
}
const lastSale = (i) => (i.last ? 'Ultima vânzare: ' + fmtDate(i.last) : 'Nicio vânzare sub acest nume');
function idleHtml(i) {
  return `<li class="st-mv st-idle" data-id="${esc(i.id)}">
    <button type="button" class="st-pic" data-open aria-label="Detalii: ${esc(i.name)}">${pic(i)}</button>
    <div class="st-name"><button type="button" data-open>${esc(i.name)}</button><span class="st-ba"><span>M1: <b>${shelf(i, 0)}</b></span><span>M2: <b>${shelf(i, 1)}</b></span>${i.price ? `<span>${esc(lei(i.price))}</span>` : ''}</span><span class="st-rest">${lastSale(i)}</span></div>
    <span class="st-take"><b>${onShelf(i)}</b>buc.</span></li>`;
}
const htmlOf = () => ({ move: moveHtml, idle: idleHtml })[state.tab] || rowHtml;
const EMPTY = {
  buy: 'Nu este nimic de comandat.',
  move: 'Nu este nimic de mutat în această direcție.',
  idle: 'Niciun produs cu stoc nu stă de atâta timp.',
  rest: 'Nu sunt alte produse.',
};
// Section headers of Comandă and Mutări.
function sections(list) {
  const buy = state.tab === 'buy';
  if (!buy && state.tab !== 'move') return { main: '', minor: '', after: '' };
  const units = (items) => items.reduce((t, i) => t + (buy ? sum(qty(i)) : i.move.qty), 0);
  const box = (title, note, items, button = '') =>
    `<li class="st-sec"><div><h2>${title} · ${items.length}</h2><p>${note}</p></div><b>${units(items)} buc.</b>${button}</li>`;
  const first = list.filter(matters);
  // The optional transfers are counted even while they are hidden (unless a search is on).
  const second =
    buy || state.optional || state.q
      ? list.filter((i) => !matters(i))
      : state.data.items.filter((i) => LISTS.way(i) && !matters(i));
  const main = first.length
    ? box('Importante', buy ? 'Se vând de cel puțin 2 ori pe lună' : 'Se caută în magazinul unde ajung', first)
    : '';
  if (!second.length) return { main, minor: '', after: '' };
  if (buy) {
    const auto = state.q || state.filter ? [] : fillers();
    const button = auto.length
      ? `<button type="button" id="fillers">${auto.every(off) ? 'Pune completarea înapoi' : 'Exclude toată completarea'}</button>`
      : '';
    return { main, minor: box('Completare', 'Vândute cel mult o dată în 30 de zile', second, button), after: '' };
  }
  const head = box(
    'Opționale',
    'S-au vândut o singură dată acolo',
    second,
    state.q && !state.optional
      ? ''
      : `<button type="button" id="optional">${state.optional ? 'Ascunde' : 'Arată'}</button>`
  );
  return state.optional ? { main, minor: head, after: '' } : { main, minor: '', after: head };
}
function paintList() {
  const list = visible();
  const html = htmlOf();
  const head = sections(list);
  const shown = list.slice(0, state.shown);
  const split = head.minor ? shown.findIndex((i) => !matters(i)) : -1;
  const rows = shown.map((i, n) => (n === split ? head.minor : '') + html(i)).join('');
  $('#list').innerHTML =
    list.length || head.after
      ? head.main +
        rows +
        head.after +
        (list.length > state.shown
          ? `<li class="st-more"><button type="button" id="more">Arată încă ${Math.min(PAGE, list.length - state.shown)} din ${list.length - state.shown}</button></li>`
          : '')
      : `<li class="st-empty">${state.q || (state.tab === 'buy' && state.filter) ? 'Niciun produs nu se potrivește căutării.' : EMPTY[state.tab]}</li>`;
}
function paintTotals() {
  const [a, b] = totals();
  const count = (f) => state.data.items.filter(f).length;
  const counts = { buy: count(LISTS.buy), move: count(LISTS.move), idle: count(LISTS.idle), rest: count(LISTS.rest) };
  for (const t of view.querySelectorAll('[data-tab]')) $('b', t).textContent = counts[t.dataset.tab];
  $('#k-buy').textContent = counts.buy;
  $('#k-urgent').textContent = count((i) => i.urgent && !off(i));
  $('#k-move').textContent = counts.move;
  $('#k-ok').textContent = count((i) => sum(i.need) > 0 && !inBuy(i) && !i.move);
  // Mutări and Stau demult have their own total and a print button: nothing about the supplier order.
  const moving = state.tab === 'move';
  const idle = state.tab === 'idle';
  const list = state.data.items.filter(idle ? LISTS.idle : LISTS.way);
  $('#days').hidden = !idle;
  $('.st').classList.toggle('moving', moving || idle);
  $('#filter').hidden = state.tab !== 'buy';
  $('#dir').hidden = !moving;
  for (const x of view.querySelectorAll('[data-from]')) {
    const from = Number(x.dataset.from);
    x.setAttribute('aria-pressed', String(from === state.from));
    $('small', x).textContent = plural(
      count((i) => i.move?.from === from),
      'produs',
      'produse'
    );
  }
  $('#dir-title').textContent = `Ia din ${STORES[state.from]}, du în ${STORES[1 - state.from]}`;
  const way = moving ? list.filter((i) => state.optional || matters(i)) : list;
  // Money is at the selling price; products without a price in CloudShop are counted apart.
  const money = (items, pieces) => {
    const total = Math.round(items.reduce((t, i) => t + pieces(i) * i.price, 0));
    const missing = items.filter((i) => !i.price).length;
    if (!total) return '';
    return missing
      ? `Cel puțin ${lei(total)} · ${plural(missing, 'produs', 'produse')} fără preț`
      : `${lei(total)} la preț de vânzare`;
  };
  $('#sum-money').textContent = moving
    ? ''
    : idle
      ? money(list, onShelf)
      : money(
          state.data.items.filter((i) => sum(qty(i)) > 0),
          (i) => sum(qty(i))
        );
  if (moving || idle) {
    $('#sum-stores').textContent = plural(way.length, 'produs', 'produse');
    $('#sum-all').textContent = moving
      ? `De mutat: ${way.reduce((t, i) => t + i.move.qty, 0)} buc.`
      : `${list.reduce((t, i) => t + onShelf(i), 0)} buc.`;
  } else {
    $('#sum-stores').innerHTML = `<span>MAGNET 1: <b>${a}</b></span> <span>MAGNET 2: <b>${b}</b></span>`;
    $('#sum-all').textContent = `Total: ${a + b} buc.`;
  }
  $('#orders').hidden = moving || idle;
  $('#make').innerHTML = moving || idle ? ICON.print + 'Tipărește lista' : ICON.sheet + 'Generează comanda';
}
function paintNotes() {
  const d = state.data;
  $('#when').textContent = `Stoc: ${when(d.stock_at)} · Vânzări: ${when(d.sales_at)}`;
  $('#warn').hidden = !d.warnings.length || state.syncing;
  $('#warn').textContent = d.warnings.join(' ');
}

function render() {
  view.className = 'st';
  $('#tools').hidden = false;
  const tab = (id, label) =>
    `<button type="button" data-tab="${id}" aria-pressed="${state.tab === id}">${ICON[id]}<span>${label}</span><b></b></button>`;
  view.innerHTML = `<div class="st-head">
    <div class="st-info"><p class="muted" id="when"></p><p class="st-sync" id="progress" role="status" hidden></p>
      <dl class="st-kpis"><div><dt>De comandat</dt><dd id="k-buy"></dd></div><div class="bad"><dt>Urgente</dt><dd id="k-urgent"></dd></div><div class="move"><dt>De mutat</dt><dd id="k-move"></dd></div><div class="ok"><dt>Stoc suficient</dt><dd id="k-ok"></dd></div></dl></div>
    <p class="st-warn" id="warn" role="alert" hidden></p>
    <div class="st-bar"><div class="st-tabs">${tab('buy', 'Comandă')}${tab('move', 'Mutări')}${tab('idle', 'Stau demult')}${tab('rest', 'Restul')}</div>
      <div class="st-find"><input id="q" type="search" placeholder="Caută produs" aria-label="Caută produs" value="${esc(state.q)}">
      <select id="filter" aria-label="Filtru"><option value="">Toate</option><option value="urgent">Urgente</option><option value="m1">MAGNET 1</option><option value="m2">MAGNET 2</option></select>
      <select id="days" aria-label="Fără vânzări de" hidden><option value="180">180+ zile</option><option value="90">90+ zile</option></select></div></div>
    <div id="dir" hidden><div class="st-dir"><button type="button" data-from="0">M1 → M2<small></small></button><button type="button" data-from="1">M2 → M1<small></small></button></div>
      <h2 id="dir-title" aria-live="polite"></h2><p class="muted">Stocul acum → după mutare</p></div>
  </div>
  <div class="st-scroll">
    <div class="st-cols" aria-hidden="true"><span class="c-name">Produs</span><span class="c-sold st-wide st-l">Vândute</span><span class="c-stock st-l">Stoc / necesar</span><span class="c-order st-l">Comandă</span><span class="c-sum st-l">Total</span><span class="c-acts st-wide st-l"></span>
      <span class="s1 st-wide st-l">30 zile</span><span class="s2 st-wide">90 zile</span><span class="s3 st-l">M1</span><span class="s4">M2</span><span class="s5 st-l">M1</span><span class="s6">M2</span><span class="s7 st-l">buc.</span><span class="s8 st-wide st-l"></span></div>
    <ul class="st-list" id="list"></ul>
  </div>
  <footer class="st-foot"><div class="st-sums" aria-live="polite"><span id="sum-stores"></span><b id="sum-all"></b><small id="sum-money"></small></div>
    <button type="button" class="st-ghost" id="orders">Comenzi anterioare</button><button type="button" class="team-primary" id="make">Generează comanda</button></footer>`;
  $('#filter').value = state.filter;
  paintNotes();
  paintTotals();
  paintList();

  for (const b of view.querySelectorAll('[data-tab]'))
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      state.shown = PAGE;
      for (const x of view.querySelectorAll('[data-tab]')) x.setAttribute('aria-pressed', String(x === b));
      // Open the direction that has something to move.
      if (state.tab === 'move' && !state.data.items.some(LISTS.way)) state.from = 1 - state.from;
      paintTotals();
      paintList();
      $('.st-scroll').scrollTop = 0;
    });
  for (const b of view.querySelectorAll('[data-from]'))
    b.addEventListener('click', () => {
      state.from = Number(b.dataset.from);
      state.shown = PAGE;
      paintTotals();
      paintList();
    });
  $('#q').addEventListener('input', (e) => {
    state.q = e.target.value;
    state.shown = PAGE;
    paintList();
  });
  $('#filter').addEventListener('change', (e) => {
    state.filter = e.target.value;
    state.shown = PAGE;
    paintList();
  });
  $('#days').value = String(state.days);
  $('#days').addEventListener('change', (e) => {
    state.days = Number(e.target.value);
    state.shown = PAGE;
    paintTotals();
    paintList();
  });
  $('#orders').addEventListener('click', showOrders);
  $('#make').addEventListener('click', () => (['move', 'idle'].includes(state.tab) ? printList() : makeOrder()));
  const list = $('#list');
  const itemOf = (el) => state.data.items.find((i) => i.id === el.closest('[data-id]')?.dataset.id);
  list.addEventListener('click', (e) => {
    if (e.target.closest('#more')) {
      state.shown += PAGE;
      return paintList();
    }
    if (e.target.closest('#optional')) {
      state.optional = !state.optional;
      paintTotals();
      return paintList();
    }
    if (e.target.closest('#fillers')) {
      const all = fillers();
      const back = all.every(off);
      for (const i of all) {
        if (back) delete state.draft[i.id];
        else state.draft[i.id] = { off: true };
      }
      state.requestId = '';
      saveDraft();
      paintTotals();
      return paintList();
    }
    const i = itemOf(e.target);
    if (!i) return;
    if (e.target.closest('[data-auto]')) setDraft(i, null);
    else if (e.target.closest('[data-off]')) setDraft(i, off(i) ? null : { off: true });
    // Anywhere else on the row opens the details; the quantity field stays for typing.
    else return e.target.closest('.st-q') ? undefined : details(i);
    refreshRow(i);
  });
  list.addEventListener('focusin', (e) => e.target.matches('.st-q') && e.target.select());
  // Typing only accepts whole numbers; the row is not redrawn, so the cursor stays in place.
  list.addEventListener('input', (e) => {
    if (!e.target.matches('.st-q')) return;
    const clean = e.target.value.replace(/\D/g, '');
    if (clean !== e.target.value) e.target.value = clean;
    const i = itemOf(e.target);
    const q = [...qty(i)];
    q[Number(e.target.dataset.k)] = Math.min(MAX, Number(clean) || 0);
    setDraft(i, { qty: q });
    const row = e.target.closest('.st-row');
    $('.st-sum', row).textContent = sum(q);
    $('[data-auto]', row).hidden = !changed(i);
    paintTotals();
  });
  list.addEventListener('focusout', (e) => {
    if (e.target.matches('.st-q')) e.target.value = qty(itemOf(e.target))[Number(e.target.dataset.k)];
  });
  list.addEventListener('error', (e) => e.target.matches?.('img') && e.target.remove(), true);
}
function refreshRow(i) {
  const row = [...view.querySelectorAll('.st-row, .st-mv')].find((r) => r.dataset.id === i.id);
  if (row) row.outerHTML = htmlOf()(i);
  paintTotals();
}

// ---------- one product: why it is in the list, how it was calculated, when it was sold ----------
// Plain sentences, in the order a person asks.
function why(i) {
  const out = [];
  for (const k of [0, 1]) {
    const lack = i.need[k] - Math.max(0, shelf(i, k));
    if (lack <= 0) continue;
    const sold = i.sold[k][0];
    const cause =
      i.min[k] && i.min[k] === i.need[k]
        ? `minimul fixat manual este ${i.min[k]}`
        : `acolo s-${sold === 1 ? 'a vândut' : 'au vândut'} ${pieces(sold)} în 30 de zile`;
    out.push(
      (shelf(i, k) <= 0
        ? `Raftul din ${STORES[k]} este gol`
        : `În ${STORES[k]} ${lack === 1 ? 'lipsește' : 'lipsesc'} ${pieces(lack)}`) + `; ${cause}.`
    );
  }
  if (i.move) {
    const from = i.move.from;
    out.push(
      `În ${STORES[from]} sunt ${shelf(i, from) - i.need[from]} în plus` +
        (i.sold[from][0] ? '.' : ', pentru că acolo nu s-a vândut în 30 de zile.')
    );
  }
  if (out.length) return out;
  if (i.idle >= 90 && !i.last)
    return [
      'Este pe stoc, dar nu am găsit nicio vânzare sub acest nume.',
      `Fișa din CloudShop este creată acum ${plural(i.idle, 'zi', 'zile')}.`,
    ];
  if (i.idle >= 90) return [`Este pe stoc, dar nu s-a vândut de ${plural(i.idle, 'zi', 'zile')}.`, lastSale(i) + '.'];
  if (sum(i.need)) return ['Stocul ajunge în ambele magazine. Nu trebuie comandat.'];
  if (i.cls.includes('R')) return ['Se vinde rar: nimic în ultimele 30 de zile. Se comandă doar la cerere.'];
  return ['Nu s-a vândut în ultimele 180 de zile. Nu se comandă.'];
}
// What the needed quantity of one store is based on.
function basis(i, k) {
  if (i.min[k] && i.min[k] === i.need[k]) return 'Minim fixat manual';
  const sold = i.sold[k][0];
  if (sold >= 4) {
    const daily = i.daily[k].toLocaleString('ro-RO', { maximumFractionDigits: 2 });
    return `${daily} pe zi × ${plural(state.data.coverage[i.cls[k]] || 0, 'zi', 'zile')}`;
  }
  if (sold >= 1) return sold === 1 ? '1 vândută pe lună' : '2–3 vândute pe lună';
  return i.cls[k] === 'R' ? 'Se vinde rar' : 'Fără vânzări';
}
function details(i) {
  const q = qty(i);
  const dlg = document.createElement('dialog');
  dlg.className = 'mg-dialog st-dialog';
  dlg.setAttribute('aria-label', i.name);
  const line = (label, value, cls = '') =>
    `<div class="st-dl"><span>${label}</span><b class="${cls}">${esc(value)}</b></div>`;
  const store = (k) => {
    const diff = Math.max(0, shelf(i, k)) + i.on_order[k] - i.need[k];
    return `<div class="st-box"><b>${STORES[k]}</b>${line('Necesar', i.need[k])}${line('Stoc acum', i.stock[k] === null ? '—' : i.stock[k])}${i.on_order[k] ? line('În drum', i.on_order[k]) : ''}${diff < 0 ? line('Lipsesc', -diff, 'low') : line('În plus', diff, 'fine')}<small>${esc(basis(i, k))}</small></div>`;
  };
  const steps = [];
  if (i.move)
    steps.push(`<li class="move">Mută ${i.move.qty} buc. din ${STORES[i.move.from]} în ${STORES[i.move.to]}</li>`);
  for (const k of [0, 1]) if (q[k]) steps.push(`<li class="buy">Comandă ${q[k]} buc. pentru ${STORES[k]}</li>`);
  const title = (icon, text) => `<h3>${ICON[icon]}${text}</h3>`;
  const total = (n) => i.sold[0][n] + i.sold[1][n];
  dlg.innerHTML = `<form method="dialog"><div class="st-top"><div class="st-big">${pic(i)}</div><div><h2>${esc(i.name)}</h2>${i.urgent && !off(i) ? '<em class="st-tag">Urgent</em>' : ''}${i.fresh ? '<em class="st-tag new">Nou</em>' : ''}</div></div>
    <section>${title('why', 'De ce este în listă')}${off(i) ? '<p>L-ai exclus din această comandă.</p>' : ''}${why(i)
      .map((t) => `<p>${esc(t)}</p>`)
      .join('')}${steps.length ? `<ol>${steps.join('')}</ol>` : ''}
    ${i.stock.some((s) => s < 0) ? '<p class="st-warn">Stoc negativ în CloudShop. Numără produsul pe raft.</p>' : ''}</section>
    <section>${title('sheet', 'Cum s-a calculat')}<div class="st-two">${store(0)}${store(1)}</div></section>
    <section>${title('date', 'Când s-a vândut')}<div id="st-sales"><p class="muted">Se încarcă…</p></div><p class="muted">30 de zile: ${total(0)} buc. · 90 de zile: ${total(1)} · 180 de zile: ${total(2)}</p></section>
    <section><fieldset><legend>Stoc minim fixat manual (0 = automat)</legend><label>M1<input name="min0" type="text" inputmode="numeric" maxlength="3" value="${i.min[0]}"></label><label>M2<input name="min1" type="text" inputmode="numeric" maxlength="3" value="${i.min[1]}"></label></fieldset>
    <p class="team-error" role="alert"></p></section>
    ${inBuy(i) ? `<div class="mg-dialog-actions"><button value="auto" class="mg-dialog-cancel"${changed(i) && !off(i) ? '' : ' hidden'}>Automat</button><button value="off" class="mg-dialog-cancel">${off(i) ? 'Pune înapoi' : 'Exclude'}</button></div>` : ''}
    <div class="mg-dialog-actions"><button value="no" class="mg-dialog-cancel" autofocus>Închide</button><button value="save" type="button" class="mg-dialog-ok">Salvează minimul</button></div></form>`;
  api({ do: 'product', id: i.id })
    .then(({ sales, orders }) => {
      const day = (r) =>
        `<div class="st-dl st-day"><span>${esc(fmtDate(r.date))}</span><span>${STORES[r.store === 'M2' ? 1 : 0]}</span><b>${r.qty < 0 ? 'retur ' : ''}${Math.abs(r.qty)} buc.</b></div>`;
      const way = orders.map(
        (o) =>
          `<p class="st-way">În comanda nr. ${Number(o.id)} din ${esc(fmtDate(o.order_date))}: ${o.qty1} buc. M1, ${o.qty2} buc. M2</p>`
      );
      $('#st-sales', dlg).innerHTML =
        (sales.length ? sales.slice(0, 5).map(day).join('') : `<p>${esc(lastSale(i))}.</p>`) + way.join('');
    })
    .catch(() => {
      const box = $('#st-sales', dlg);
      if (box) box.innerHTML = '<p class="muted">Zilele de vânzare nu s-au putut încărca.</p>';
    });
  document.body.appendChild(dlg);
  $('img', dlg)?.addEventListener('error', (e) => e.target.remove());
  $('[value=save]', dlg).addEventListener('click', async (e) => {
    const min = [0, 1].map((k) => $(`[name=min${k}]`, dlg).value.trim());
    if (!min.every((v) => /^\d{1,3}$/.test(v))) {
      $('.team-error', dlg).textContent = 'Scrie un număr întreg între 0 și 999.';
      return;
    }
    e.target.disabled = true;
    try {
      await api({ do: 'rule' }, { product_id: i.id, min: min.map(Number) });
      dlg.close('saved');
      await load();
      notify('Minimul a fost salvat.');
    } catch (err) {
      if (dlg.open) $('.team-error', dlg).textContent = err.message;
      e.target.disabled = false;
    }
  });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'auto') setDraft(i, null);
    if (dlg.returnValue === 'off') setDraft(i, off(i) ? null : { off: true });
    dlg.remove();
    if (['auto', 'off'].includes(dlg.returnValue)) refreshRow(i);
  });
  dlg.showModal();
}

// ---------- supplier order ----------
const orderTitle = (o) => `Comandă furnizor MAGNET nr. ${o.id}`;
function download(o) {
  const blob = orderXlsx({ title: orderTitle(o), date: fmtDate(o.order_date), ...o });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Comanda-MAGNET-${o.id}-${o.order_date}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function makeOrder() {
  const [a, b, products] = totals();
  if (!products) return notify('Nu ai nicio cantitate în comandă.', { error: true });
  const yes = await ask({
    title: 'Generezi comanda?',
    text: `${plural(products, 'produs', 'produse')}, ${pieces(a + b)} în total: ${a} pentru MAGNET 1 și ${b} pentru MAGNET 2.`,
    ok: 'Generează',
  });
  if (!yes) return;
  const button = $('#make');
  button.disabled = true;
  // The same id is sent again after a lost connection, so a retry cannot create a second order.
  state.requestId ||= crypto.randomUUID();
  const body = {
    request_id: state.requestId,
    lines: state.data.items.filter((i) => sum(qty(i)) > 0).map((i) => ({ product_id: i.id, qty: qty(i) })),
  };
  try {
    let r;
    try {
      r = await api({ do: 'order' }, body);
    } catch (e) {
      if (e.status !== 409 || e.data?.blocked) throw e;
      const go = await ask({
        title: 'Date incomplete sau vechi',
        text: e.data.warnings.join(' ') + ' Generezi totuși comanda?',
        ok: 'Generează oricum',
        danger: true,
      });
      if (!go) return;
      r = await api({ do: 'order' }, { ...body, accept_warnings: true });
    }
    state.draft = {};
    state.requestId = '';
    saveDraft();
    state.data = null;
    showOrder(r.order);
    download(r.order);
  } catch (e) {
    if (!loggedOut(e)) notify(e.message, { error: true });
  } finally {
    button.disabled = false;
  }
}
function showOrder(o) {
  $('#tools').hidden = true;
  view.className = 'st st-doc';
  view.innerHTML = `<div class="st-docbar"><button type="button" class="st-ghost" id="back">Înapoi la listă</button><button type="button" class="st-ghost" id="print">Tipărește / PDF</button><button type="button" class="team-primary" id="excel">Descarcă Excel</button></div>
    <article class="st-paper"><h1>${esc(orderTitle(o))}</h1><p>Data generării: ${esc(fmtDate(o.order_date))}</p>${o.warnings ? `<p class="st-note">Atenție: ${esc(o.warnings)}</p>` : ''}
    <table><thead><tr><th>Produs</th><th>Total comandat</th><th>MAGNET 1</th><th>MAGNET 2</th></tr></thead><tbody>${o.lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.qty1 + l.qty2}</td><td>${l.qty1}</td><td>${l.qty2}</td></tr>`).join('')}
    <tr class="total"><td>TOTAL</td><td>${o.total1 + o.total2}</td><td>${o.total1}</td><td>${o.total2}</td></tr></tbody></table>
    <p class="st-dest"><b>TOTAL FURNIZOR: ${o.total1 + o.total2} bucăți</b><b>DESTINAȚIE MAGNET 1: ${o.total1} bucăți</b><b>DESTINAȚIE MAGNET 2: ${o.total2} bucăți</b></p></article>`;
  $('#back').addEventListener('click', () => load());
  $('#excel').addEventListener('click', () => download(o));
  $('#print').addEventListener('click', () => window.print());
  window.scrollTo(0, 0);
}
// Printed lists: the transfers in one direction (with boxes to tick) or the goods that do not sell.
function printList() {
  state.q = '';
  const idle = state.tab === 'idle';
  const list = visible();
  if (!list.length) return notify(EMPTY[state.tab], { error: true });
  const total = list.reduce((t, i) => t + (idle ? onShelf(i) : i.move.qty), 0);
  const value = idle ? Math.round(list.reduce((t, i) => t + onShelf(i) * i.price, 0)) : 0;
  const title = idle
    ? `Nevândute de peste ${state.days} de zile`
    : `De mutat: ${STORES[state.from]} → ${STORES[1 - state.from]}`;
  const head = idle ? ['Produs', 'M1', 'M2', 'Preț', 'Ultima vânzare'] : ['Produs', 'Bucăți', 'Luat', 'Primit'];
  const cells = (i) =>
    idle
      ? [shelf(i, 0), shelf(i, 1), i.price ? lei(i.price) : '—', i.last ? fmtDate(i.last) : 'necunoscută']
      : [i.move.qty, '☐', '☐'];
  const rows = list.map((i) => `<tr>${[i.name, ...cells(i)].map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`);
  $('#tools').hidden = true;
  view.className = 'st st-doc';
  view.innerHTML = `<div class="st-docbar"><button type="button" class="st-ghost" id="back">Înapoi la listă</button><button type="button" class="team-primary" id="print">Tipărește / PDF</button></div>
    <article class="st-paper"><h1>${esc(title)}</h1><p>Data: ${esc(fmtDate(state.data.today))} · Stoc din ${esc(when(state.data.stock_at))}</p>
    <table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="st-dest"><b>TOTAL: ${plural(list.length, 'produs', 'produse')}, ${pieces(total)}${value ? ', ' + esc(lei(value)) + ' la preț de vânzare' : ''}</b></p></article>`;
  $('#back').addEventListener('click', () => load());
  $('#print').addEventListener('click', () => window.print());
  window.scrollTo(0, 0);
  window.print();
}
async function showOrders() {
  try {
    const { orders } = await api({ do: 'orders' });
    $('#tools').hidden = true;
    view.className = 'st st-doc';
    view.innerHTML = `<div class="st-docbar"><button type="button" class="st-ghost" id="back">Înapoi la listă</button></div><h1>Comenzi anterioare</h1>
      <ul class="st-orders">${
        orders
          .map(
            (o) =>
              `<li><div><b>Nr. ${o.id} · ${esc(fmtDate(o.order_date))}</b><span class="muted">${plural(o.products, 'produs', 'produse')}, ${pieces(o.total1 + o.total2)} (M1: ${o.total1}, M2: ${o.total2})</span><span class="${o.status === 'open' ? 'st-open' : 'st-done'}">${o.status === 'open' ? 'În așteptare' : 'Primită'}</span></div>
              <button type="button" class="st-ghost" data-see="${o.id}">Deschide</button>${o.status === 'open' ? `<button type="button" class="st-ghost" data-close="${o.id}">Marchează primită</button>` : ''}</li>`
          )
          .join('') || '<li class="st-empty">Nu ai generat încă nicio comandă.</li>'
      }</ul>`;
    $('#back').addEventListener('click', () => load());
    for (const b of view.querySelectorAll('[data-see]'))
      b.addEventListener('click', async () => {
        try {
          showOrder((await api({ do: 'orders', id: b.dataset.see })).order);
        } catch (e) {
          if (!loggedOut(e)) notify(e.message, { error: true });
        }
      });
    for (const b of view.querySelectorAll('[data-close]'))
      b.addEventListener('click', async () => {
        const yes = await ask({
          title: `Comanda nr. ${b.dataset.close} a fost primită?`,
          text: 'Produsele ei nu vor mai fi socotite „în drum”.',
          ok: 'Da, am primit-o',
        });
        if (!yes) return;
        try {
          await api({ do: 'close' }, { id: Number(b.dataset.close) });
          showOrders();
        } catch (e) {
          if (!loggedOut(e)) notify(e.message, { error: true });
        }
      });
  } catch (e) {
    if (!loggedOut(e)) notify(e.message, { error: true });
  }
}

// ---------- CloudShop refresh, loading, login ----------
async function sync() {
  if (state.syncing) return;
  state.syncing = true;
  const button = $('#sync');
  button.disabled = true;
  button.classList.add('busy');
  let error = '';
  try {
    // One month of sales per step; the first time there are 180 days to bring in.
    for (let step = 1; step <= 8; step++) {
      const p = $('#progress');
      if (p) {
        p.hidden = false;
        p.textContent = step === 1 ? 'Se actualizează din CloudShop…' : `Se aduce istoricul vânzărilor… pasul ${step}`;
      }
      if ((await api({ do: 'sync' }, {})).complete) break;
    }
  } catch (e) {
    if (loggedOut(e)) return;
    error = e.message;
  } finally {
    state.syncing = false;
    button.disabled = false;
    button.classList.remove('busy');
  }
  // The list is redrawn only if it is still on the screen (an order may have been opened meanwhile).
  if ($('#list')) await load({ auto: false });
  notify(error || 'Stocul este la zi.', { error: Boolean(error) });
}
function loggedOut(e) {
  if (e.status !== 401 && e.status !== 429) return false;
  secret.forget(KEY);
  login(e.message);
  return true;
}
function login(error = '') {
  $('#tools').hidden = true;
  state.data = null;
  view.className = 'st-login';
  passwordLogin(view, {
    title: 'Stocuri & aprovizionare',
    what: 'Ce trebuie comandat, câte bucăți și cât merge în fiecare magazin.',
    error,
    onSubmit: (password, remember) => {
      secret.keep(KEY, password, remember);
      return load();
    },
  });
}
async function load({ auto = true } = {}) {
  if (!secret.read(KEY)) return login();
  try {
    state.data = await api({});
  } catch (e) {
    if (loggedOut(e)) return;
    $('#tools').hidden = true;
    view.className = 'st st-doc';
    view.innerHTML = `<p class="st-warn" role="alert">${esc(e.message)}</p><button type="button" class="st-ghost" id="retry">Încearcă din nou</button>`;
    $('#retry').addEventListener('click', () => load());
    return;
  }
  render();
  const old = !state.data.stock_at || Date.now() - Date.parse(state.data.stock_at) > 3600000;
  if (auto === true && (old || !state.data.complete)) sync();
}

$('#sync').addEventListener('click', sync);
$('#logout').addEventListener('click', () => {
  secret.forget(KEY);
  login();
});
loadDraft();
load();
