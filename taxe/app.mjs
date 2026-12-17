import { API, teamUser } from '../assets/js/common.mjs?v=86c41418e6';
// ?embed (inside Vânzări): the Vânzări header is already on screen, so hide this page's own.
if (new URLSearchParams(location.search).has('embed')) document.documentElement.classList.add('embed');
const KEY = 'magnet-dashboard-key';
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
const key = () => localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || '';
async function api(params = {}, body) {
  const u = new URL(API);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, {
    method: body ? 'POST' : 'GET',
    headers: {
      Accept: 'application/json',
      'X-Dashboard-Key': key(),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(d.error || 'Eroare ' + r.status);
  return d;
}
const lei = (n) => (Number(n) || 0).toLocaleString('ro-MD', { maximumFractionDigits: 2 }) + ' MDL';
const localToday = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Chisinau', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}`;
};
let data = { obligations: [], people: [], telegram: { configured: false, chats: 0 } },
  period = 'month',
  year = Number(localToday().slice(0, 4)),
  month = Number(localToday().slice(5, 7)),
  status = 'all';
const validLocalDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
function periodRange() {
  let startMonth = 1,
    endMonth = 12;
  if (period === 'month') startMonth = endMonth = month;
  else if (period === 'quarter') {
    startMonth = (month - 1) * 3 + 1;
    endMonth = startMonth + 2;
  } else if (period === 'half') {
    startMonth = month === 1 ? 1 : 7;
    endMonth = startMonth + 5;
  }
  const from = new Date(Date.UTC(year, startMonth - 1, 1));
  const last = new Date(Date.UTC(year, endMonth, 0));
  return [from.toISOString().slice(0, 10), last.toISOString().slice(0, 10)];
}
function fiscalPeriodMatches(value, from, to) {
  const v = String(value || '').trim(),
    startMonth = Number(from.slice(5, 7)),
    endMonth = Number(to.slice(5, 7));
  let m = v.match(/^(\\d{4})-(\\d{2})$/);
  if (m) return Number(m[1]) === year && Number(m[2]) >= startMonth && Number(m[2]) <= endMonth;
  m = v.match(/^T([1-4])\\s+(\\d{4})$/i);
  if (m) {
    const q = Number(m[1]),
      qStart = (q - 1) * 3 + 1,
      qEnd = qStart + 2;
    return Number(m[2]) === year && qStart <= endMonth && qEnd >= startMonth;
  }
  m = v.match(/^S([1-2])\\s+(\\d{4})$/i);
  if (m) {
    const h = Number(m[1]),
      hStart = h === 1 ? 1 : 7,
      hEnd = hStart + 5;
    return Number(m[2]) === year && hStart <= endMonth && hEnd >= startMonth;
  }
  m = v.match(/^(\\d{4})$/);
  return (
    !!m &&
    Number(m[1]) === year &&
    (period === 'year' ||
      (period === 'month' && month === 12) ||
      (period === 'quarter' && month === 4) ||
      (period === 'half' && month === 2))
  );
}
function obligationInPeriod(item, from, to) {
  const dates = [item.submit_due_date, item.payment_due_date, item.due_date].filter(Boolean);
  return dates.some((d) => d >= from && d <= to) || fiscalPeriodMatches(item.fiscal_period, from, to);
}
function calc(gross) {
  gross = Math.max(0, Math.min(1000000, Number(gross) || 0));
  const cnam = gross * 0.09,
    taxable = Math.max(0, gross - cnam),
    income = taxable * 0.12,
    cnas = gross * 0.24;
  return { cnam, income, net: gross - cnam - income, cnas, cost: gross + cnas, taxable };
}
function payrollHtml() {
  const people = (data.staff || [])
    .filter((p) => p.role !== 'extra')
    .map((p) => {
      const saved = (data.people || []).find((x) => x.id === p.code);
      return { id: p.code, gross: 0, ...saved, name: p.name };
    });
  if (!people.length)
    return `<section class="section payroll-section"><summary>Salarii pe angajat</summary><div class="section-body"><p class="empty-state">Nu există angajați activi configurați în dashboard.</p><a class="action-link" href="../vanzari/#settings" target="_top">Configurează angajații</a></div></section>`;
  return `<section class="section payroll-section" open><div class="payroll-heading"><div><h2>Salarii pe angajat</h2><p class="muted">Calcul individual · modificările se salvează separat pentru fiecare persoană</p></div><span class="payroll-count">${people.length} angajați</span></div><div class="section-body"><div class="employee-grid">${people
    .map((p) => {
      const c = calc(Number(p.gross) || 0);
      return `<article class="item employee-card" data-employee-card="${esc(p.id)}"><div class="employee-head"><b>${esc(p.name)}</b><span class="employee-chip">Individual</span></div><div class="employee-fields"><div class="field"><label>Salariu brut lunar (MDL)</label><input type="number" min="0" step="100" data-gross="${esc(p.id)}" value="${Number(p.gross) || 0}"></div></div><div class="calc"><span>CNAM angajat · 9%</span><b data-calc="cnam">${lei(c.cnam)}</b><span>Bază impozabilă estimată</span><b data-calc="taxable">${lei(c.taxable)}</b><span>Impozit pe venit · 12%</span><b data-calc="income">${lei(c.income)}</b><span class="calc-emphasis">Salariu net estimat</span><b class="calc-emphasis" data-calc="net">${lei(c.net)}</b><span>CNAS angajator · 24%</span><b data-calc="cnas">${lei(c.cnas)}</b><span class="calc-emphasis">Cost total firmă</span><b class="calc-emphasis" data-calc="cost">${lei(c.cost)}</b></div><div class="employee-actions"><button class="ok" type="button" data-share-employee="${esc(p.id)}">Share ${esc(p.name)}</button></div></article>`;
    })
    .join(
      ''
    )}</div><div class="actions payroll-actions"><button class="ok" id="savePayroll" type="button">Salvează salariile</button></div><small class="muted payroll-note">Estimare fără scutiri personale: CNAM 9% din brut, impozit pe venit 12% din baza rămasă după CNAM, CNAS angajator 24%. Confirmă baza și cotele aplicabile cu contabilul înainte de achitare.</small></div></section>`;
}
function render() {
  const [from, to] = periodRange();
  let rows = data.obligations.filter((x) => obligationInPeriod(x, from, to));
  if (status !== 'all')
    rows = rows.filter((x) =>
      status === 'overdue' ? x.status !== 'paid' && x.due_date < localToday() : x.status === status
    );
  const unpaid = rows.filter((x) => x.status !== 'paid').reduce((s, x) => s + Number(x.amount || 0), 0),
    paid = rows.filter((x) => x.status === 'paid').reduce((s, x) => s + Number(x.amount || 0), 0),
    missingAmounts = rows.filter((x) => x.status !== 'paid' && Number(x.amount || 0) === 0).length;
  const storeTotals = (data.stores || []).map((name) => ({
    name,
    amount: rows.filter((x) => x.store === name).reduce((a, x) => a + Number(x.amount || 0), 0),
  }));
  const sharedTotal = rows.filter((x) => x.store === 'all').reduce((a, x) => a + Number(x.amount || 0), 0);
  const groups = [
    'Declarații fiscale',
    'Taxe locale',
    'Salubrizare',
    'Angajați',
    'Cheltuieli',
    'Furnizori',
    'Documente pentru contabil',
  ];
  const groupRows = groups
    .map((g) => {
      const items = rows.filter((x) => x.category === g);
      return `<details class="section" ${g === 'Declarații fiscale' ? 'open' : ''}><summary>${g}<small>${items.length} înregistrări</small></summary><div class="section-body">${items.length ? items.map((x) => `<article class="item"><div class="item-head"><div><b>${esc(x.title)}</b><br><small>Depunere: ${esc(x.submit_due_date || '—')} · Achitare: ${esc(x.payment_due_date || x.due_date || '—')} · Perioada: ${esc(x.fiscal_period || '—')} · ${esc(x.store === 'all' ? 'Toate magazinele' : x.store)}${x.submitted_at ? ' · Depus: ' + esc(x.submitted_at) : ''}${x.paid_at ? ' · Achitat: ' + esc(x.paid_at) : ''} · ${{ once: 'o singură dată', monthly: 'lunar', quarterly: 'trimestrial', semiannual: 'semestrial' }[x.frequency] || 'o singură dată'}</small>${x.document_ref ? `<small>Document: ${esc(x.document_ref)}</small>` : ''}</div><span class="status ${x.status !== 'paid' && x.due_date < localToday() ? 'overdue' : x.status}">${x.status === 'paid' ? 'ACHITAT' : x.status === 'submitted' ? 'DEPUS' : x.due_date < localToday() ? 'RESTANT' : 'DE FĂCUT'}</span></div><b>${lei(x.amount)}</b><div class="actions">${x.status !== 'submitted' && x.status !== 'paid' ? `<button data-status="submitted" data-id="${esc(x.id)}">Marchează depus</button>` : ''}${x.status !== 'paid' ? `<button class="ok" data-status="paid" data-id="${esc(x.id)}">Confirmă plata</button>` : ''}${x.status !== 'todo' ? `<button data-status="todo" data-id="${esc(x.id)}">Revino la de făcut</button>` : ''}<button data-edit="${esc(x.id)}">Editează</button><button data-delete="${esc(x.id)}">Șterge</button></div></article>`).join('') : '<div class="empty-state"><b>Nu există înregistrări în această secțiune.</b><span>Nu există înregistrări pentru perioada selectată. Adaugă doar când apare o obligație nouă.</span><button type="button" class="empty-add" data-add-category="${g}">+ Adaugă înregistrare</button></div>'}</div></details>`;
    })
    .join('');
  $('#app').innerHTML =
    `<h1>Taxe</h1><p class="muted">Calendarul fiscal generează automat IPC21 lunar, plățile SIMM24 trimestriale, declarația SIMM24 anuală și TL13 semestrial. Completează sumele și verifică datele oficiale când termenul cade într-o zi nelucrătoare. Salubrizarea rămâne separată și se adaugă conform deciziei locale.</p><div class="toolbar"><select id="period"><option value="month" ${period === 'month' ? 'selected' : ''}>Lună</option><option value="quarter" ${period === 'quarter' ? 'selected' : ''}>Trimestru</option><option value="half" ${period === 'half' ? 'selected' : ''}>Semestru</option><option value="year" ${period === 'year' ? 'selected' : ''}>An</option></select><select id="year">${Array.from(
      { length: 7 },
      (_, i) => new Date().getFullYear() - 2 + i
    )
      .map((y) => `<option value="${y}" ${year === y ? 'selected' : ''}>${y}</option>`)
      .join(
        ''
      )}</select><select id="month" ${period === 'year' ? 'hidden' : ''}>${Array.from({ length: period === 'quarter' ? 4 : period === 'half' ? 2 : 12 }, (_, i) => `<option value="${i + 1}" ${month === i + 1 ? 'selected' : ''}>${period === 'quarter' ? 'Trimestrul ' + (i + 1) : period === 'half' ? 'Semestrul ' + (i + 1) : new Date(2020, i, 1).toLocaleString('ro-MD', { month: 'long' })}</option>`).join('')}</select><select id="status"><option value="all" ${status === 'all' ? 'selected' : ''}>Toate</option><option value="todo" ${status === 'todo' ? 'selected' : ''}>De făcut</option><option value="submitted" ${status === 'submitted' ? 'selected' : ''}>Depuse</option><option value="paid" ${status === 'paid' ? 'selected' : ''}>Achitate</option><option value="overdue" ${status === 'overdue' ? 'selected' : ''}>Restante</option></select></div><div class="stats"><div class="stat"><small>De achitat · sume cunoscute</small><b>${lei(unpaid)}</b></div><div class="stat"><small>Achitat în perioadă</small><b>${lei(paid)}</b></div><div class="stat"><small>Telegram</small><b>${data.telegram.configured && data.telegram.chats ? 'Conectat' : 'Neverificat'}</b></div><div class="stat"><small>Sume de completat</small><b>${missingAmounts}</b></div></div><details class="section"><summary>Totaluri pe magazine <small>perioada selectată</small></summary><div class="section-body"><div class="stats">${storeTotals.map((x) => `<div class="stat"><small>${esc(x.name)}</small><b>${lei(x.amount)}</b></div>`).join('')}<div class="stat"><small>Cheltuieli comune</small><b>${lei(sharedTotal)}</b></div><div class="stat"><small>Total MAGNET</small><b>${lei(unpaid + paid)}</b></div></div></div></details>${groupRows}${payrollHtml()}<details class="section" id="add-obligation"><summary>Adaugă obligație</summary><div class="section-body"><form id="newItem" class="form-grid"><div class="field"><label>Denumire</label><input name="title" required placeholder="Ex. Chirie magazin 1"></div><div class="field"><label>Categorie</label><select name="category">${groups.map((g) => `<option>${g}</option>`).join('')}</select></div><div class="field"><label>Termen depunere (dacă se aplică)</label><input name="submit_due_date" type="date"></div><div class="field"><label>Termen achitare (dacă se aplică)</label><input name="payment_due_date" type="date"></div><div class="field"><label>Perioada fiscală</label><input name="fiscal_period" required maxlength="40" placeholder="2026-11 / T4 2026 / S2 2026"></div><div class="field"><label>Sumă MDL</label><input name="amount" type="number" min="0" step=".01" value="0"></div><div class="field"><label>Periodicitate</label><select name="frequency"><option value="once">O singură dată</option><option value="monthly">Lunar</option><option value="quarterly">Trimestrial</option><option value="semiannual">Semestrial</option></select></div><div class="field"><label>Magazin</label><select name="store"><option value="all">Toate magazinele</option>${(data.stores || []).map((s) => `<option>${esc(s)}</option>`).join('')}</select></div><div class="field"><label>Document / factură / ordin (opțional)</label><input name="document_ref" maxlength="300" placeholder="Număr document sau link"></div><div class="field"><label>Note (opțional)</label><textarea name="notes" maxlength="500" rows="2"></textarea></div><button class="primary" type="submit">Salvează obligația</button></form></div></details>`;
}
function statutoryCalendar(y) {
  const out = [],
    pad = (n) => String(n).padStart(2, '0');
  const adjust = (date) => {
    let d = new Date(date + 'T00:00:00Z');
    const fixedHoliday = (iso) => /-(01-01|01-07|01-08|03-08|05-01|05-09|08-27|08-31|12-25)$/.test(iso);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || fixedHoliday(d.toISOString().slice(0, 10)))
      d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  };
  const due = (yy, mm) => adjust(new Date(Date.UTC(yy, mm, 25)).toISOString().slice(0, 10));
  const dueISO = (date) => adjust(date);
  const note =
    'Obligație generată automat. Termenul se ajustează pentru weekend; verifică și calendarul oficial al zilelor nelucrătoare.';
  for (let m = 1; m <= 12; m++) {
    const d = due(y, m),
      p = String(y) + '-' + pad(m),
      name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('ro-MD', { month: 'long' });
    out.push({
      id: `AUTO-IPC21-${y}-${pad(m)}`,
      title: `IPC21 – ${name} ${y}`,
      category: 'Declarații fiscale',
      frequency: 'monthly',
      fiscal_period: p,
      due_date: d,
      submit_due_date: d,
      payment_due_date: d,
      amount: 0,
      store: 'all',
      status: 'todo',
      document_ref: '',
      notes: note,
    });
  }
  for (let q = 1; q <= 4; q++) {
    const m = q * 3,
      d = due(y, m),
      p = `T${q} ${y}`;
    out.push({
      id: `AUTO-SIMM24-T${q}-${y}`,
      title: `Avans impozit pe venit 4% – T${q} ${y}`,
      category: 'Declarații fiscale',
      frequency: 'quarterly',
      fiscal_period: p,
      due_date: d,
      submit_due_date: '',
      payment_due_date: d,
      amount: 0,
      store: 'all',
      status: 'todo',
      document_ref: '',
      notes:
        note +
        ' Plată trimestrială în avans. Baza impozabilă se determină conform regimului SIMM; nu presupune automat că este egală cu totalul vânzărilor POS.',
    });
  }
  const annual = due(y + 1, 2);
  out.push({
    id: `AUTO-SIMM24-DECL-${y}`,
    title: `SIMM24 – declarație anuală ${y}`,
    category: 'Declarații fiscale',
    frequency: 'once',
    fiscal_period: String(y),
    due_date: annual,
    submit_due_date: annual,
    payment_due_date: '',
    amount: 0,
    store: 'all',
    status: 'todo',
    document_ref: '',
    notes: note,
  });
  for (let s = 1; s <= 2; s++) {
    const d = dueISO(s === 1 ? `${y}-07-25` : `${y + 1}-01-25`),
      p = `S${s} ${y}`;
    for (const store of [
      { name: 'MAGNET 1', annual: 4200 },
      { name: 'MAGNET 2', annual: 6000 },
    ]) {
      out.push({
        id: `AUTO-LOCAL-${store.name.replace(/ /g, '')}-S${s}-${y}`,
        title: `Taxe locale – ${store.name} – S${s} ${y}`,
        category: 'Taxe locale',
        frequency: 'semiannual',
        fiscal_period: p,
        due_date: d,
        submit_due_date: '',
        payment_due_date: d,
        amount: store.annual / 2,
        store: store.name,
        status: 'todo',
        document_ref: '',
        notes: note + ` Valoare anuală comunicată: ${store.annual} MDL; tranșă semestrială: ${store.annual / 2} MDL.`,
      });
      const adArea = store.name === 'MAGNET 1' ? 1 : 0,
        adAmount = (adArea * 550) / 2;
      out.push({
        id: `AUTO-AD-${store.name.replace(/ /g, '')}-S${s}-${y}`,
        title: `Taxa pentru reclamă – ${store.name} – S${s} ${y}`,
        category: 'Taxe locale',
        frequency: 'semiannual',
        fiscal_period: p,
        due_date: d,
        submit_due_date: '',
        payment_due_date: d,
        amount: adAmount,
        store: store.name,
        status: 'todo',
        document_ref: '',
        notes:
          note +
          ` Suprafață reclamă: ${adArea} m². Cotă folosită în evidență: 550 MDL/m²/an; tranșă semestrială: ${adAmount} MDL.`,
      });
    }
  }
  return out;
}
async function ensureStatutoryCalendar() {
  const rows = data.obligations || [];
  const obsolete = rows.filter((x) => x.id.startsWith('AUTO-TL13-S1-') || x.id.startsWith('AUTO-TL13-S2-'));
  for (const item of obsolete) await api({ action: 'taxes' }, { action: 'delete', id: item.id });
  let changed = obsolete.length > 0;
  for (const item of statutoryCalendar(year)) {
    const old = rows.find((x) => x.id === item.id);
    if (!old) {
      await api({ action: 'taxes' }, { action: 'save', ...item });
      changed = true;
      continue;
    }
    const fixedAmount = item.id.startsWith('AUTO-LOCAL-') || item.id.startsWith('AUTO-AD-');
    const merged = {
      ...old,
      ...item,
      status: old.status || 'todo',
      submitted_at: old.submitted_at || null,
      paid_at: old.paid_at || null,
      document_ref: old.document_ref || '',
      amount: fixedAmount ? item.amount : old.amount,
      notes: item.notes,
    };
    const fields = [
      'title',
      'category',
      'frequency',
      'due_date',
      'fiscal_period',
      'submit_due_date',
      'payment_due_date',
      'store',
      'amount',
      'notes',
    ];
    if (fields.some((k) => String(old[k] ?? '') !== String(merged[k] ?? ''))) {
      await api({ action: 'taxes' }, { action: 'save', ...merged });
      changed = true;
    }
  }
  if (changed) data = await api({ action: 'taxes' });
}
async function load() {
  data = await api({ action: 'taxes' });
  await ensureStatutoryCalendar();
  $('#tg').textContent = data.telegram.configured && data.telegram.chats ? 'Telegram conectat' : 'Telegram neconfirmat';
  $('#tg').classList.toggle('ok', !!(data.telegram.configured && data.telegram.chats));
  $('#app').hidden = false;
  if (!document.documentElement.classList.contains('embed'))
    teamUser('Administrator', () => {
      localStorage.removeItem(KEY);
      sessionStorage.removeItem(KEY);
      location.reload();
    });
  render();
}
function shareTextFor(id) {
  const input = document.querySelector(`[data-gross="${CSS.escape(id)}"]`);
  if (!input) return '';
  const person = (data.staff || []).find((p) => p.code === id);
  const name = person?.name || id;
  const gross = Number(input.value) || 0;
  const c = calc(gross);
  return `MAGNET · Calcul salarial individual
Angajat: ${name}

Salariu brut: ${lei(gross)}
CNAM angajat (9%): ${lei(c.cnam)}
Bază impozabilă estimată: ${lei(c.taxable)}
Impozit pe venit (12%): ${lei(c.income)}
Salariu net estimat: ${lei(c.net)}
CNAS angajator (24%): ${lei(c.cnas)}
Cost total firmă: ${lei(c.cost)}

Calcul orientativ.`;
}
async function shareEmployee(id) {
  const text = shareTextFor(id);
  if (!text) return;
  const name = (data.staff || []).find((p) => p.code === id)?.name || 'angajat';
  if (navigator.share) {
    try {
      await navigator.share({ title: `MAGNET · Salariu ${name}`, text });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    alert('Calculul individual a fost copiat. Îl poți trimite angajatului.');
  } catch (_) {
    prompt('Copiază calculul individual:', text);
  }
}
window.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  alert('Operațiunea nu a reușit: ' + (event.reason?.message || 'eroare de rețea'));
});
document.addEventListener('input', (e) => {
  const input = e.target.closest('[data-gross]');
  if (!input) return;
  const card = input.closest('.item');
  const gross = Number(card.querySelector('[data-gross]')?.value) || 0;
  const c = calc(gross);
  for (const [key, value] of Object.entries(c)) {
    const node = card.querySelector(`[data-calc="${key}"]`);
    if (node) node.textContent = lei(value);
  }
});
document.addEventListener('click', async (e) => {
  const add = e.target.closest('[data-add-category]');
  if (add) {
    const section = $('#add-obligation');
    if (section) {
      section.open = true;
      const select = section.querySelector('[name="category"]');
      if (select) select.value = add.dataset.addCategory;
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return;
  }
  const s = e.target.closest('[data-status]');
  if (s) {
    const x = data.obligations.find((o) => o.id === s.dataset.id);
    if (x) {
      const nextStatus = s.dataset.status;
      let documentRef = x.document_ref || '';
      if (nextStatus === 'paid' || nextStatus === 'submitted') {
        const entered = prompt('Document / număr ordin / confirmare (obligatoriu)', documentRef);
        if (entered === null) return;
        documentRef = entered.trim();
        if (!documentRef) {
          alert('Adaugă referința documentului înainte de confirmare.');
          return;
        }
      }
      x.document_ref = documentRef;
      x.status = nextStatus;
      x.paid_at = x.status === 'paid' ? localToday() : null;
      x.submitted_at = x.status === 'submitted' ? localToday() : x.status === 'todo' ? null : x.submitted_at;
      await api({ action: 'taxes' }, { action: 'save', ...x });
      await load();
    }
    return;
  }
  const del = e.target.closest('[data-delete]');
  if (del) {
    const x = data.obligations.find((o) => o.id === del.dataset.delete);
    if (x && confirm('Ștergi înregistrarea „' + x.title + '”?')) {
      await api({ action: 'taxes' }, { action: 'delete', id: x.id });
      await load();
    }
    return;
  }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    const x = data.obligations.find((o) => o.id === ed.dataset.edit);
    if (x) {
      const title = prompt('Denumire', x.title);
      if (title === null) return;
      const amount = prompt('Sumă MDL', x.amount);
      if (amount === null) return;
      const submit_due_date = prompt('Termen depunere (AAAA-LL-ZZ, gol dacă nu se aplică)', x.submit_due_date || '');
      if (submit_due_date === null) return;
      const payment_due_date = prompt(
        'Termen achitare (AAAA-LL-ZZ, gol dacă nu se aplică)',
        x.payment_due_date || x.due_date || ''
      );
      if (payment_due_date === null) return;
      const due_date = payment_due_date || submit_due_date;
      if (!due_date) {
        alert('Completează cel puțin un termen.');
        return;
      }
      const fiscal_period = prompt('Perioada fiscală', x.fiscal_period || '');
      if (fiscal_period === null) return;
      const document_ref = prompt('Document / factură / ordin (opțional)', x.document_ref || '');
      if (document_ref === null) return;
      const parsedAmount = Number(amount);
      if (!title.trim()) {
        alert('Denumirea nu poate fi goală.');
        return;
      }
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
        alert('Introdu o sumă validă, egală sau mai mare decât zero.');
        return;
      }
      if (
        (submit_due_date && !validLocalDate(submit_due_date)) ||
        (payment_due_date && !validLocalDate(payment_due_date))
      ) {
        alert('Introdu termenele în format AAAA-LL-ZZ.');
        return;
      }
      if (!fiscal_period.trim()) {
        alert('Completează perioada fiscală.');
        return;
      }
      await api(
        { action: 'taxes' },
        {
          action: 'save',
          ...x,
          title: title.trim(),
          amount: parsedAmount,
          due_date,
          submit_due_date,
          payment_due_date,
          fiscal_period: fiscal_period.trim(),
          document_ref: document_ref.trim(),
        }
      );
      await load();
    }
    return;
  }
  if (e.target.id === 'savePayroll') {
    const people = [...document.querySelectorAll('[data-gross]')].map((i) => ({
      id: i.dataset.gross,
      name: (data.staff || []).find((p) => p.code === i.dataset.gross)?.name || i.dataset.gross,
      gross: Number(i.value) || 0,
    }));
    await api({ action: 'taxes' }, { action: 'payroll', people });
    await load();
    alert('Salariile au fost salvate.');
  }
  const share = e.target.closest('[data-share-employee]');
  if (share) {
    await shareEmployee(share.dataset.shareEmployee);
    return;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'period') {
    period = e.target.value;
    month = 1;
    render();
  }
  if (e.target.id === 'year') {
    year = Number(e.target.value);
    load();
  }
  if (e.target.id === 'month') {
    month = Number(e.target.value);
    render();
  }
  if (e.target.id === 'status') {
    status = e.target.value;
    render();
  }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'newItem') return;
  e.preventDefault();
  const b = Object.fromEntries(new FormData(e.target));
  if (!b.submit_due_date && !b.payment_due_date) {
    alert('Completează cel puțin un termen: depunere sau achitare.');
    return;
  }
  b.due_date = b.payment_due_date || b.submit_due_date;
  await api({ action: 'taxes' }, { action: 'save', ...b });
  await load();
});
async function boot() {
  if (!key()) {
    $('#login').hidden = false;
    return;
  }
  try {
    await load();
  } catch (e) {
    if (/Parolă/i.test(e.message)) {
      localStorage.removeItem(KEY);
      sessionStorage.removeItem(KEY);
      $('#login').hidden = false;
    } else {
      $('#app').hidden = false;
      $('#app').innerHTML = '<p class="error">' + esc(e.message) + '</p>';
    }
  }
}
$('#loginForm').addEventListener('submit', (e) => e.preventDefault());
$('#loginBtn').addEventListener('click', async () => {
  const k = $('#password').value;
  try {
    const r = await fetch(API + '?action=diagnostics', { headers: { 'X-Dashboard-Key': k } });
    if (!r.ok) throw Error('Parolă incorectă');
    if ($('#remember')?.checked !== false) {
      localStorage.setItem(KEY, k);
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(KEY, k);
      localStorage.removeItem(KEY);
    }
    $('#login').hidden = true;
    await load();
  } catch (e) {
    $('#error').textContent = e.message;
  }
});
boot();
