// Prețuri reparații: the client price of a screen, battery or back cover, per phone model.
// Data: preturi.json, built from the extra.md parts list. It holds only client prices;
// the cost of each part comes from the Worker, and only with the dashboard password.
import { API, esc, request } from '../assets/js/common.mjs?v=63def4e7cb';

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

// Which phone a part is for, so the variants of one model can be shown together.
const VARIANT_NAMES = { '': '', mini: ' mini', plus: ' Plus', pro: ' Pro', promax: ' Pro Max', air: ' Air' };
const STOP = new RegExp(
  '\\b(?:black|white|blue|green|gold|silver|gray|grey|graphite|purple|pink|red|yellow|violet|lavender|mint|cream|navy|' +
    'lime|midnight|starlight|titanium|orange|bronze|phantom|aura|cosmic|mystic|onyx|teal|coral|with frame|n f|original|' +
    'service pack|oled|incell|in cell|tft|amoled|premium|packing|aaa+|aa|soft|hard|gx|jk|zy|\\d{3,5}mah)\\b'
);
function modelOf(brand, name, iphone) {
  if (iphone) {
    const label = 'iPhone ' + iphone.series + VARIANT_NAMES[iphone.variant];
    return { key: label.toLowerCase(), label };
  }
  let s = String(name)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace('n/f', 'n f');
  const stop = s.search(STOP);
  if (stop > 0) s = s.slice(0, stop);
  s = s.replace(/^\s*(?:for\s+)?(?:apple|samsung|xiaomi|battery|cover)\s+/, '').split('/')[0];
  s = s
    .replace(/[^a-z0-9+ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return { key: 'piece:' + name, label: name };
  let label = s
    .split(' ')
    .map((t) =>
      /^\d+e$/.test(t) // iPhone 16e
        ? t
        : (/\d/.test(t) && t.length <= 5) || /^x[rs]?$/.test(t) // A54, 5G, iPhone XR
          ? t.toUpperCase()
          : t[0].toUpperCase() + t.slice(1)
    )
    .join(' ');
  label = label.replace(/\bIphone\b/g, 'iPhone');
  if (brand === 'Samsung') label = 'Samsung ' + label;
  else if (brand === 'Oppo / Realme' && !/^(oppo|realme)\b/i.test(label)) label = 'Oppo / Realme ' + label;
  else if (brand === 'Xiaomi' && !/^(redmi|poco|mi|black)\b/i.test(label)) label = 'Xiaomi ' + label;
  return { key: s, label };
}

const collator = new Intl.Collator('ro', { numeric: true, sensitivity: 'base' });
const VARIANT_ORDER = ['', 'mini', 'plus', 'air', 'pro', 'promax'];
const OLD_IPHONES = { xs: 10.5, xr: 10.4, x: 10.3, se: 9.5, 8: 8, 7: 7, '6s': 6.5, 6: 6, 5: 5 };
// [rank, variant]: iPhones newest first; every other model after them, by name
function modelOrder(it) {
  if (it.model) {
    const n = it.model.series === 'SE' ? 9.5 : Number(it.model.series);
    return [-n, VARIANT_ORDER.indexOf(it.model.variant)];
  }
  const m = it.b === 'Apple' && it.group.key.match(/iphone (xs|xr|x|se|6s|\d+)/);
  return m ? [-(OLD_IPHONES[m[1]] ?? Number(m[1])), /max|plus/.test(it.group.key) ? 5 : 0] : [0, 0];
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

// title: the model name for a card on its own; inside an opened model, the part name is enough
const itemHtml = (it, title) => `<li class="svc-item">
  <div class="svc-name">${
    title
      ? `<b class="svc-model">${esc(title)}</b><span class="svc-part-name">${esc(it.n)}</span>`
      : `<b>${esc(it.n)}</b>`
  }<span class="svc-q ${it.q === 'Compatibil' ? '' : 'is-orig'}">${esc(it.q)}</span></div>
  <div class="svc-prices"><strong class="svc-price">${money(it.p)}</strong>${
    costs && costs[it.id] != null
      ? `<span class="svc-part">Piesa: ${money(Math.round(costs[it.id]))}</span><span class="svc-profit">Câștig: ${money(
          Math.round(it.p - costs[it.id])
        )}</span>`
      : costs
        ? '<span class="svc-part">Piesa: —</span>'
        : ''
  }</div>
</li>`;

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
    ? `${list.length} ${list.length === 1 ? 'variantă' : 'variante'} de ${what}, de la ${money(list[0].p)}.` +
      (list.length > 1 && !(state.series && state.variant !== null) ? ' Apasă pe model ca să vezi variantele.' : '')
    : searching
      ? 'Nu am găsit piesa. Încearcă doar numărul modelului (ex: „13 pro”, „a54”).'
      : 'Alege seria telefonului.';
  // One row per phone model; a model with several variants opens to show them all.
  const groups = new Map();
  for (const it of list) {
    const k = it.b + '|' + it.group.key;
    if (!groups.has(k)) groups.set(k, { label: it.group.label, order: modelOrder(it), items: [] });
    groups.get(k).items.push(it);
  }
  // models in a fixed order (newest iPhone first, the rest by name); variants inside stay cheapest first
  const shown = [...groups.values()]
    .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || collator.compare(a.label, b.label))
    .slice(0, 150);
  const openAll = shown.length === 1;
  $('list').innerHTML = shown
    .map((g) => {
      const one = g.items.length === 1;
      const sub = one ? g.items[0].q : `${g.items.length} variante`;
      return `<li class="svc-group"><details${openAll ? ' open' : ''}>
  <summary><span class="svc-group-name"><b>${esc(g.label)}</b><span class="svc-group-n${
    one && g.items[0].q !== 'Compatibil' ? ' is-orig' : ''
  }">${esc(sub)}</span></span>
  <span class="svc-group-from">${one ? '<small>preț</small>' : '<small>de la</small>'}<strong>${money(g.items[0].p)}</strong></span>
  <svg class="svc-group-arrow" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>
  <ol class="svc-list svc-sub">${g.items.map((it) => itemHtml(it)).join('')}</ol>
</details></li>`;
    })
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
  for (const it of items) it.group = modelOf(it.b, it.n, it.model);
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
  const r = await request(API + '?action=service-costs', {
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
    .catch((err) => {
      // the dashboard password was changed: forget the old one, like Vânzări and Taxe do
      if (/Parolă/i.test(err.message)) {
        localStorage.removeItem(KEY);
        sessionStorage.removeItem(KEY);
      }
    });
}
