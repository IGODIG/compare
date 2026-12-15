// Prețuri service: the client price of a screen, battery or back cover, per phone model.
// Data: preturi.json, built from the extra.md parts list. It holds only client prices;
// the cost of each part comes from the Worker, and only with the dashboard password.
import { API, esc } from '../assets/js/common.mjs';

const SERVICES = [
  ['lcd', 'Ecran'],
  ['bat', 'Baterie'],
  ['cov', 'Capac spate'],
];
const BRANDS = ['Apple', 'Samsung', 'Xiaomi', 'Oppo / Realme'];
const SERIES = ['SE', '11', '12', '13', '14', '15', '16', '17'];
const VARIANTS = [
  ['', 'Simplu'],
  ['mini', 'Mini'],
  ['plus', 'Plus'],
  ['pro', 'Pro'],
  ['promax', 'Pro Max'],
];
const QUALITIES = ['Toate', 'Original', 'Compatibil'];

const state = { q: '', brand: 'Apple', series: '', variant: null, service: 'lcd', quality: 'Toate' };
let items = [];
let meta = {};
let costs = null; // { [part id]: cost } once logged in

const KEY = 'magnet-dashboard-key'; // same password and storage as Vânzări and Taxe
const savedKey = () => localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || '';

const $ = (id) => document.getElementById(id);
const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const money = (n) => n.toLocaleString('ro-RO').replace(/ /g, ' ') + ' lei';

// iPhone series and variant read from the part's name ("IPHONE 13 PRO MAX (GX)", "iPhone 13 Mini (JCID)").
function iphoneModel(name) {
  const m = norm(name).match(/iphone (se|\d{1,2})( (mini|plus|pro max|pro|max|air))?\b/);
  if (!m) return null;
  const v = m[3] === 'pro max' ? 'promax' : m[3] === 'max' ? 'promax' : m[3] || '';
  return { series: m[1].toUpperCase() === 'SE' ? 'SE' : m[1], variant: v };
}

function visible() {
  const tokens = norm(state.q).split(' ').filter(Boolean);
  return items.filter((it) => {
    if (it.c !== state.service) return false;
    if (!tokens.length && it.b !== state.brand) return false;
    if (tokens.length && !tokens.every((t) => it.key.includes(t))) return false;
    if (!tokens.length && state.brand === 'Apple' && state.series) {
      if (!it.model || it.model.series !== state.series) return false;
      if (state.variant !== null && it.model.variant !== state.variant) return false;
    }
    if (state.quality === 'Original' && it.q === 'Compatibil') return false;
    if (state.quality === 'Compatibil' && it.q !== 'Compatibil') return false;
    return true;
  });
}

const chip = (group, value, label, on) =>
  `<button type="button" class="svc-chip" data-${group}="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;

function render() {
  const searching = norm(state.q) !== '';
  const brands = BRANDS.filter((b) => items.some((it) => it.b === b));
  $('brands').innerHTML = brands.map((b) => chip('brand', b, b, !searching && b === state.brand)).join('');
  const showSeries = !searching && state.brand === 'Apple';
  $('series').hidden = !showSeries;
  $('variants').hidden = !showSeries || !state.series;
  $('series').innerHTML =
    chip('series', '', 'Toate', !state.series) +
    SERIES.map((s) => chip('series', s, s === 'SE' ? 'SE' : 'iPhone ' + s, state.series === s)).join('');
  const variantsHere = VARIANTS.filter(([v]) =>
    items.some((it) => it.model && it.model.series === state.series && it.model.variant === v)
  );
  $('variants').innerHTML =
    chip('variant', 'all', 'Toate', state.variant === null) +
    variantsHere.map(([v, l]) => chip('variant', v, l, state.variant === v)).join('');

  $('art').dataset.active = state.service;
  $('tabs').innerHTML = SERVICES.map(
    ([k, l]) =>
      `<button type="button" role="tab" class="svc-tab" data-service="${k}" aria-selected="${state.service === k}">${l}</button>`
  ).join('');
  $('quality').innerHTML = QUALITIES.map((q) => chip('quality', q, q, state.quality === q)).join('');

  const list = visible().sort((a, b) => a.p - b.p);
  const what = SERVICES.find(([k]) => k === state.service)[1].toLowerCase();
  $('count').textContent = list.length
    ? `${list.length} ${list.length === 1 ? 'variantă' : 'variante'} de ${what}, de la ${money(list[0].p)}`
    : searching
      ? 'Nu am găsit piesa. Încearcă doar numărul modelului (ex: „13 pro”, „a54”).'
      : 'Alege seria telefonului.';
  $('list').innerHTML = list
    .slice(0, 150)
    .map(
      (it) => `<li class="svc-item">
  <div class="svc-name"><b>${esc(it.n)}</b><span class="svc-q ${it.q === 'Compatibil' ? '' : 'is-orig'}">${esc(it.q)}</span></div>
  <div class="svc-prices"><strong class="svc-price">${money(it.p)}</strong>${
    costs && costs[it.id] != null
      ? `<span class="svc-part">Piesa: ${money(Math.round(costs[it.id]))}</span>`
      : costs
        ? '<span class="svc-part">Piesa: —</span>'
        : ''
  }</div>
</li>`
    )
    .join('');
  $('foot').textContent = `Prețuri actualizate pe ${meta.updated || '—'}.`;
}

// Tapping a layer of the drawn phone picks that repair, like the tabs.
$('art').addEventListener('click', (e) => {
  const layer = e.target.closest('.svc-layer');
  if (!layer) return;
  state.service = layer.dataset.service;
  render();
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.brand !== undefined) {
    state.brand = b.dataset.brand;
    state.series = '';
    state.variant = null;
    state.q = '';
    $('q').value = '';
  } else if (b.dataset.series !== undefined) {
    state.series = b.dataset.series;
    state.variant = null;
  } else if (b.dataset.variant !== undefined) state.variant = b.dataset.variant === 'all' ? null : b.dataset.variant;
  else if (b.dataset.service) state.service = b.dataset.service;
  else if (b.dataset.quality) state.quality = b.dataset.quality;
  else return;
  render();
});
$('q').addEventListener('input', (e) => {
  state.q = e.target.value;
  render();
});

try {
  const data = await (await fetch('./preturi.json')).json();
  meta = data.meta;
  items = data.items.map(([c, brand, n, q, p, id]) => ({
    c,
    b: brand === 'Realme' ? 'Oppo / Realme' : brand, // Realme batteries go with Oppo / Realme screens and covers
    n,
    q,
    p,
    id,
    key: norm(brand + ' ' + n),
    model: brand === 'Apple' ? iphoneModel(n) : null,
  }));
  render();
} catch (_) {
  $('count').textContent = 'Nu am putut încărca prețurile. Reîncarcă pagina.';
}

// Part costs: shown only after login with the dashboard password.
function showCostState() {
  const on = !!costs;
  $('costInfo').textContent = on
    ? 'Se vede și prețul piesei. Nu arăta ecranul clientului.'
    : 'Prețul piesei se vede doar după logare.';
  $('costOpen').textContent = on ? 'Ieși' : 'Arată';
  $('cost').classList.toggle('is-on', on);
}
async function loadCosts(key) {
  const r = await fetch(API + '?action=service-costs', {
    headers: { Accept: 'application/json', 'X-Dashboard-Key': key },
    cache: 'no-store',
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(d.error || 'Eroare ' + r.status);
  return d.costs || {};
}
$('costOpen').addEventListener('click', async () => {
  if (costs) {
    costs = null;
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
    showCostState();
    render();
    return;
  }
  const form = $('costForm');
  form.hidden = !form.hidden;
  $('costOpen').setAttribute('aria-expanded', String(!form.hidden));
  $('costOpen').textContent = form.hidden ? 'Arată' : 'Închide';
  if (!form.hidden) $('password').focus();
});
$('costForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const k = $('password').value;
  $('costError').textContent = '';
  try {
    costs = await loadCosts(k);
    if ($('remember').checked) {
      localStorage.setItem(KEY, k);
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(KEY, k);
      localStorage.removeItem(KEY);
    }
    $('password').value = '';
    $('costForm').hidden = true;
    $('costOpen').setAttribute('aria-expanded', 'false');
    showCostState();
    render();
  } catch (err) {
    $('costError').textContent = err.message;
  }
});
if (savedKey()) {
  loadCosts(savedKey())
    .then((c) => {
      costs = c;
      showCostState();
      render();
    })
    .catch(() => {});
}
