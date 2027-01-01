// Vânzări: the state of the page and the helpers used by all tabs.
import { addDays, apiRequest } from '../assets/js/common.mjs?v=2cdce1e771';
import { createEstimator, createRecentEstimator, combineEstimators } from './estimates.mjs?v=50139174a2';

export const HISTORY_START = '2024-01-01';

export const BASELINE_WEEKS = 4;

const KEY_STORAGE = 'magnet-dashboard-key';

// A tab asks for a redraw through this; app.mjs puts the real function here.
export const page = { render() {} };

export const state = {
  tab: 'today',
  store: 'all',
  live: null, // { transactions, fetchedAt }
  baseline: null, // D1 transactions for the comparison window and month to date
  daily: null, // D1 daily totals per store since HISTORY_START (for estimates)
  goals: null,
  seenReceipts: new Set(),
  freshReceipts: new Set(),
  loading: false,
  drawn: false,
  chart: null,
  chartSize: null,
  openReceipt: null,
  error: '',
  timer: null,
  ticker: null,
  pay: { month: null, store: null, data: null, loading: false, error: '' },
};

export const $ = (sel) => document.querySelector(sel);

export const lei = (v, digits = 0) =>
  Number(v || 0).toLocaleString('ro-MD', { maximumFractionDigits: digits, minimumFractionDigits: digits }) + ' lei';

export const num = (v) => Number(v || 0).toLocaleString('ro-MD', { maximumFractionDigits: 1 });

export const pct = (v) =>
  v == null || !Number.isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(0) + '%';

export function chisinauNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Chisinau',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}` };
}

export function weekday(iso) {
  return new Date(iso + 'T12:00:00Z').getUTCDay();
}

export function minutes(time) {
  const [h, m] = String(time || '0:0')
    .split(':')
    .map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function longDate(iso) {
  return new Intl.DateTimeFormat('ro-MD', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(iso + 'T12:00:00Z')
  );
}

export function weekdayPlural(iso) {
  return ['duminici', 'zile de luni', 'zile de marți', 'zile de miercuri', 'zile de joi', 'zile de vineri', 'sâmbete'][
    weekday(iso)
  ];
}

export const shortDate = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4);

export const monthName = (iso, fmt = 'long') =>
  new Intl.DateTimeFormat('ro-MD', { month: fmt, timeZone: 'UTC' }).format(new Date(iso.slice(0, 7) + '-15T12:00:00Z'));

export function getKey() {
  return localStorage.getItem(KEY_STORAGE) || sessionStorage.getItem(KEY_STORAGE) || '';
}

export function setKey(key, remember) {
  sessionStorage.setItem(KEY_STORAGE, key);
  if (remember) localStorage.setItem(KEY_STORAGE, key);
  else localStorage.removeItem(KEY_STORAGE);
}

export function clearKey() {
  sessionStorage.removeItem(KEY_STORAGE);
  localStorage.removeItem(KEY_STORAGE);
}

export async function api(params, key = getKey()) {
  try {
    return await apiRequest(params, { key });
  } catch (e) {
    if (!e.status) throw e;
    const err = new Error(
      e.data?.error || (e.status === 401 ? 'Parolă incorectă.' : 'Eroare la încărcarea datelor (' + e.status + ').')
    );
    err.auth = e.status === 401;
    throw err;
  }
}

export const receiptKey = (t) => t.date + '|' + t.receipt + '|' + t.time + '|' + t.store;

export function storeMatch(t) {
  return state.store === 'all' || t.store === state.store;
}

export function aggregate(rows) {
  const receipts = new Set(),
    out = { net: 0, gross: 0, returns: 0, items: 0, receipts: 0 };
  for (const t of rows) {
    const value = Math.abs(Number(t.price) || 0);
    if (t.type === 'return') {
      out.returns += value;
      out.net -= value;
    } else {
      out.gross += value;
      out.net += value;
      if (!/card de reducere|^nr (orange|moldcell|unite)/i.test(String(t.product || '').trim()))
        out.items += Math.abs(Number(t.quantity) || 0);
      receipts.add(receiptKey(t));
    }
  }
  out.receipts = receipts.size;
  out.avg = out.receipts ? out.gross / out.receipts : 0;
  return out;
}

// Goals: per store as "<period>@<store>" (month-specific, else the store's
// default). The total is the sum of the stores; without store goals, the
// shop-wide goal is used.
export function storeGoal(ym, store) {
  const g = state.goals || {};
  return g[ym + '@' + store] ?? g['default@' + store] ?? 0;
}

function goalStores() {
  return [
    ...new Set(
      Object.keys(state.goals || {})
        .filter((k) => k.includes('@'))
        .map((k) => k.split('@')[1])
    ),
  ];
}

export function goalFor(ym, store = 'all') {
  if (!state.goals) return 0;
  if (store !== 'all') return storeGoal(ym, store);
  const stores = goalStores();
  if (stores.length) return stores.reduce((s, st) => s + storeGoal(ym, st), 0);
  return state.goals[ym] ?? state.goals.default ?? 0;
}

export function knownStores() {
  const names = new Set(goalStores());
  for (const r of state.daily || []) if (r.store && r.store !== '—') names.add(r.store);
  for (const t of state.live?.transactions || []) if (t.store && t.store !== '—') names.add(t.store);
  return [...names].sort((a, b) => a.localeCompare(b, 'ro'));
}

export function monthNetByStore(ym, today) {
  const by = new Map();
  for (const r of state.daily || [])
    if (r.date.startsWith(ym) && r.date < today) by.set(r.store, (by.get(r.store) || 0) + Number(r.net || 0));
  for (const t of state.live?.transactions || [])
    by.set(t.store, (by.get(t.store) || 0) + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0));
  return by;
}

// Estimates are built per store and added up, so a store opened this year
// (no past-year history) does not inflate the pace of the others.
function netByDateFor(store, today) {
  const rows = state.daily.filter((r) => store === 'all' || r.store === store);
  const byDate = new Map();
  for (const r of rows) byDate.set(r.date, (byDate.get(r.date) || 0) + Number(r.net || 0));
  const first = rows.reduce((m, r) => (r.date < m ? r.date : m), today);
  for (let d = first; d < today; d = addDays(d, 1)) if (!byDate.has(d)) byDate.set(d, 0); // no sales = real zero
  return { byDate, first };
}

export function storeEstimator(store, today, todayNet) {
  const { byDate, first } = netByDateFor(store, today);
  // Past-year comparison needs the same 8 weeks one year ago.
  const hasHistory = first <= addDays(today, -364 - 56);
  return {
    store,
    kind: hasHistory ? 'history' : 'recent',
    first,
    est: hasHistory ? createEstimator(byDate, today, todayNet) : createRecentEstimator(byDate, today, todayNet),
  };
}

export function estimatorFor(today, todayNet) {
  if (!state.daily || !state.daily.length) return null;
  const liveByStore = new Map();
  for (const t of state.live?.transactions || [])
    liveByStore.set(
      t.store,
      (liveByStore.get(t.store) || 0) + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0)
    );
  const stores =
    state.store !== 'all' ? [state.store] : [...new Set(state.daily.map((r) => r.store))].filter((s) => s && s !== '—');
  const parts = stores.map((st) => storeEstimator(st, today, liveByStore.get(st) || 0));
  const combined = combineEstimators(parts);
  // Past-year references (same date, same week, same month) come from the shop total.
  const total = createEstimator(netByDateFor(state.store, today).byDate, today, todayNet);
  return {
    ...combined,
    trend: total.trend,
    dayBasis: total.dayBasis,
    pastWeeks: total.pastWeeks,
    pastMonths: total.pastMonths,
  };
}
