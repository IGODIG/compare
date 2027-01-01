// What all reports share: the state, the chosen filters, money and dates.
import { esc, secret } from '../../assets/js/common.mjs?v=63def4e7cb';

export const dash = {
  host: null, // the element the reports are drawn in
  request: 0, // number of the latest load: an older answer that arrives late is ignored
  raw: { transactions: [] },
  view: 'overview',
  chartMode: 'day',
  goals: null,
  goalsError: '',
  history: null,
  historyLoading: null,
  topType: 'month',
  topOffset: 0,
  compareMonth: null,
};
export const adminKey = () => secret.read('magnet-dashboard-key') || '';

export const dashboardISO = (d) => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};

export const dashboardMoney = (n) =>
  new Intl.NumberFormat('ro-MD', { style: 'currency', currency: 'MDL', maximumFractionDigits: 0 }).format(
    Number(n) || 0
  );

export const dashboardToday = () => dashboardISO(new Date());

export function dashboardFiltered() {
  const from = document.querySelector('#sales-from')?.value || '',
    to = document.querySelector('#sales-to')?.value || '',
    store = document.querySelector('#dash-store')?.value || 'all',
    employee = document.querySelector('#dash-employee')?.value || 'all',
    q = (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro');
  return (dash.raw.transactions || []).filter(
    (t) =>
      (!from || t.date >= from) &&
      (!to || t.date <= to) &&
      (store === 'all' || t.store === store) &&
      (employee === 'all' || t.employee === employee) &&
      (!q || (t.product || '').toLocaleLowerCase('ro').includes(q))
  );
}

export function dashboardOptions(id, values, label) {
  const el = document.querySelector('#' + id);
  if (!el) return;
  const old = el.value;
  el.innerHTML =
    '<option value="all">' +
    (label === 'angajați' ? 'Toți' : 'Toate') +
    '</option>' +
    values.map((v) => '<option value="' + esc(v) + '">' + esc(v) + '</option>').join('');
  if (values.includes(old)) el.value = old;
}
