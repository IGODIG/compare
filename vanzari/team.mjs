// Tab "Angajați": salaries, who worked and the schedule editor.
import { apiRequest, esc } from '../assets/js/common.mjs?v=2cdce1e771';
import { $, api, chisinauNow, getKey, lei, num, page, state } from './shared.mjs?v=5d88b41d7c';

// A store day is worked when it has receipts. Day pay = fixed + % of the store's
// day sales + 25 L per level; split equally if several consultants sold that day.
export async function loadPayroll() {
  const p = state.pay;
  p.month ||= chisinauNow().date.slice(0, 7);
  p.loading = true;
  p.error = '';
  try {
    [p.data, p.bonus] = await Promise.all([
      api({ action: 'payroll', month: p.month }),
      api({ action: 'bonus' }).catch(() => null),
    ]);
  } catch (err) {
    p.error = err.message;
    p.data = null;
  }
  p.loading = false;
  if (state.tab === 'team') page.render();
}

function payrollModel(data, store) {
  // Who worked = who sold in CloudShop (seller account on the receipts), mapped to
  // the staff list from Setări (name + aliases). Admins are shown, never paid.
  const rule = data.rules[store] || { daily: 0, percent: 0 },
    levels = data.levels,
    B = data.levelBonus;
  const norm = (x) =>
    String(x || '')
      .trim()
      .toUpperCase();
  const idx = new Map();
  for (const p of data.staffList || []) for (const n of [p.name, ...(p.aliases || [])]) if (n) idx.set(norm(n), p);
  const byDay = new Map();
  const codes = new Map((data.staffList || []).map((p) => [p.code, p]));
  const plan = new Map((data.schedule || []).filter((e) => e.store === store).map((e) => [e.date, e.code]));
  for (const r of data.rows.filter((r) => r.store === store)) {
    if (!byDay.has(r.date)) byDay.set(r.date, { date: r.date, net: 0, people: [] });
    const d = byDay.get(r.date);
    d.net += Number(r.net) || 0;
    if (Number(r.receipts) > 0) {
      let st = idx.get(norm(r.employee));
      // Shared till account → the person in the schedule for that day.
      if (st?.shared && codes.get(plan.get(r.date))) st = codes.get(plan.get(r.date));
      d.people.push({
        name: st?.name || r.employee || '—',
        admin: st?.role === 'admin' || st?.role === 'extra',
        pct: st?.percent ?? rule.percent,
        net: Number(r.net) || 0,
        receipts: Number(r.receipts),
        first: r.first,
        last: r.last,
      });
    }
  }
  // Pay follows who actually sold (CloudShop). The schedule is only the plan:
  // when it says someone else, the day is flagged so the schedule can be updated.
  const byCode = new Map((data.staffList || []).map((p) => [p.code, p]));
  const sched = new Map((data.schedule || []).filter((e) => e.store === store).map((e) => [e.date, e.code]));
  for (const d of byDay.values()) {
    const p = byCode.get(sched.get(d.date));
    if (!p || !d.people.length) continue;
    if (!d.people.every((q) => q.name === p.name)) d.mismatch = p.name;
    const merged = new Map();
    for (const q of d.people) {
      const m = merged.get(q.name);
      if (m) {
        m.net += q.net;
        m.receipts += q.receipts;
        m.first = [m.first, q.first].sort()[0];
        m.last = [m.last, q.last].sort()[1];
      } else merged.set(q.name, { ...q });
    }
    d.people = [...merged.values()];
  }
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).filter((d) => d.people.length);
  const emp = new Map();
  for (const d of days) {
    d.level = levels.filter((v) => d.net >= v).length;
    const paidPeople = d.people.filter((q) => !q.admin),
      n = paidPeople.length;
    d.admin = n === 0;
    d.fixed = d.share = d.bonus = d.pay = 0;
    for (const q of paidPeople) {
      const fixed = rule.daily / n,
        share = (d.net * q.pct) / 100 / n,
        bonus = (d.level * B) / n;
      d.fixed += fixed;
      d.share += share;
      d.bonus += bonus;
      d.pay += fixed + share + bonus;
      if (!emp.has(q.name))
        emp.set(q.name, { name: q.name, days: 0, shared: 0, own: 0, fixed: 0, share: 0, bonus: 0, pay: 0 });
      const e = emp.get(q.name);
      e.days += 1;
      if (n > 1) e.shared += 1;
      e.own += q.net;
      e.fixed += fixed;
      e.share += share;
      e.bonus += bonus;
      e.pay += fixed + share + bonus;
    }
  }
  const paid = days.filter((d) => !d.admin);
  const sum = (k) => paid.reduce((s, d) => s + d[k], 0);
  return {
    rule,
    B,
    days,
    paidDays: paid.length,
    employees: [...emp.values()].sort((a, b) => b.pay - a.pay),
    total: { net: sum('net'), fixed: sum('fixed'), share: sum('share'), bonus: sum('bonus'), pay: sum('pay') },
  };
}

export function renderPayroll() {
  const p = state.pay,
    d = p.data;
  const month = p.month || chisinauNow().date.slice(0, 7);
  const monthLabel = new Intl.DateTimeFormat('ro-MD', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(month + '-15T12:00:00Z')
  );
  // Schedules can be planned up to 3 months ahead.
  const maxMonth = (() => {
    const [y, m] = chisinauNow().date.slice(0, 7).split('-').map(Number);
    return new Date(Date.UTC(y, m + 2, 1)).toISOString().slice(0, 7);
  })();
  const isCurrent = month >= maxMonth;
  if (d && !d.rules[p.store]) p.store = Object.keys(d.rules)[0];
  const head = `<section class="card pay-head">
    <div class="pay-month"><button type="button" class="pay-nav" data-pay-month="-1" aria-label="Luna trecută">‹</button><b>${esc(monthLabel)}</b><button type="button" class="pay-nav" data-pay-month="1" ${isCurrent ? 'disabled' : ''} aria-label="Luna următoare">›</button></div>
    ${
      d
        ? `<div class="pay-stores">${Object.keys(d.rules)
            .map(
              (st) =>
                `<button type="button" data-pay-store="${esc(st)}" aria-pressed="${st === p.store}">${esc(st)}</button>`
            )
            .join('')}</div>`
        : ''
    }
    <a class="pay-public" href="../salariu/" target="_blank" rel="noopener">Pagina consultanților ↗</a>
  </section>`;
  if (p.loading || (!d && !p.error))
    return head + `<section class="card"><p class="muted">Se calculează pontajul…</p></section>`;
  if (p.error) return head + `<section class="card"><p>${esc(p.error)}</p></section>`;
  if (!d.rules[p.store]) p.store = Object.keys(d.rules)[0];
  if (month > chisinauNow().date.slice(0, 7))
    return (
      head +
      `<section class="card"><p class="muted" style="margin:0">Luna nu a început încă: aici faci graficul din timp. Consultanții îl văd pe pagina lor ca „luna viitoare”.</p></section>` +
      renderScheduleEditor(d)
    );
  const m = payrollModel(d, p.store),
    r = m.rule;
  const dl = (iso) =>
    new Intl.DateTimeFormat('ro-MD', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(
      new Date(iso + 'T12:00:00Z')
    );
  const hm = (t) => (t || '').slice(0, 5);
  const empRows = m.employees
    .map(
      (e) =>
        `<tr><td><b>${esc(e.name)}</b>${e.shared ? `<small>${e.shared} ${e.shared === 1 ? 'zi împărțită' : 'zile împărțite'}</small>` : ''}</td><td data-l="Zile">${e.days}</td><td data-l="Fix">${lei(e.fixed)}</td><td data-l="%">${lei(e.share)}</td><td data-l="Bonus">${lei(e.bonus)}</td><td data-l="De plată"><b class="pay-amt">${lei(e.pay)}</b></td></tr>`
    )
    .join('');
  const dayRows = m.days
    .slice()
    .reverse()
    .map(
      (x) =>
        `<tr><td><b>${esc(dl(x.date))}</b></td><td>${x.people.map((q) => `${esc(q.name)}${q.admin ? ' <em class="adm-tag">Admin</em>' : ''} <small>${hm(q.first)}–${hm(q.last)}</small>`).join('')}${x.mismatch ? `<small class="mismatch">⚠ în grafic: ${esc(x.mismatch)}</small>` : ''}</td><td class="num">${lei(x.net)}</td><td class="num">${d.bonusEnabled !== false && x.level ? '★'.repeat(x.level) : '—'}</td><td class="num">${x.admin ? '<small class="muted">Admin</small>' : `<b>${lei(x.pay)}</b>`}</td></tr>`
    )
    .join('');
  return (
    head +
    `
  <section class="card">
    <div class="pay-total"><span>Total salarii ${esc(p.store)}</span><b>${lei(m.total.pay)}</b><small>${m.paidDays} zile × ${lei(r.daily)} + % din ${lei(m.total.net)}${d.bonusEnabled === false ? '' : ' + bonus ' + lei(m.total.bonus)}</small></div>
    <div class="table-wrap"><table class="pay-table"><thead><tr><th>Consultant</th><th>Zile</th><th>Fix</th><th>%</th><th>Bonus</th><th>De plată</th></tr></thead><tbody>${empRows || `<tr><td colspan="6" class="muted">Nicio tură în luna aceasta.</td></tr>`}</tbody></table></div>
    <p class="muted pay-note">Cine a lucrat se ia din CloudShop (contul de pe bonuri); la contul comun al casei se ia din grafic. ⚠ = graficul arăta altă persoană în ziua aceea. Câștigul zilei = ${lei(r.daily)} fix magazin + procentul consultantului (${(
      d.staffList || []
    )
      .filter((q) => q.role !== 'admin' && q.role !== 'extra')
      .map((q) => esc(q.name) + ' ' + (q.percent ?? r.percent) + '%')
      .join(
        ', '
      )}) din vânzările magazinului${d.bonusEnabled === false ? '. Bonusul pe niveluri e dezactivat (Setări).' : ` + ${m.B} L / nivel (${d.levels.map((v) => v / 1000 + 'k').join(', ')}).`} Dacă în aceeași zi au vândut doi consultanți, câștigul zilei se împarte egal.</p>
  </section>
  <section class="card">
    <h2 class="pay-h">Pontaj · ${esc(p.store)}</h2>
    <div class="table-wrap"><table class="pay-days"><thead><tr><th>Zi</th><th>Consultant · tura</th><th class="num">Vânzări</th><th class="num">Nivel</th><th class="num">Câștig</th></tr></thead><tbody>${dayRows}</tbody></table></div>
  </section>
  ${renderScheduleEditor(d)}`
  );
}

const SCHED_CYCLE = (staff) => [...Object.keys(staff), 'X', ''];

function renderScheduleEditor(d) {
  const p = state.pay;
  p.edit ||= {};
  const daysIn = new Date(Date.UTC(+d.month.slice(0, 4), +d.month.slice(5, 7), 0)).getUTCDate();
  const dates = Array.from({ length: daysIn }, (_, i) => `${d.month}-${String(i + 1).padStart(2, '0')}`);
  const base = new Map((d.schedule || []).map((e) => [e.date + '|' + e.store, e.code]));
  const val = (k) => (k in p.edit ? p.edit[k] : base.get(k) || '');
  const wd = (x) =>
    new Intl.DateTimeFormat('ro-MD', { weekday: 'narrow', timeZone: 'UTC' }).format(new Date(x + 'T12:00:00Z'));
  const dirty = Object.keys(p.edit).length;
  const dow = (x) => new Date(x + 'T12:00:00Z').getUTCDay();
  const hoursFor = (store, date) => {
    const day = dow(date),
      name = String(store).toUpperCase().replace(/\s+/g, '');
    if (name.includes('MAGNET1') || name === 'M1') return day >= 2 && day <= 5 ? 8 : 6;
    if (name.includes('MAGNET2') || name === 'M2') return day === 1 ? 0 : 8;
    return 0;
  };
  const totals = new Map(Object.keys(d.staff).map((code) => [code, 0]));
  const storeTotals = new Map(Object.keys(d.rules).map((store) => [store, 0]));
  for (const store of Object.keys(d.rules))
    for (const date of dates) {
      const hours = hoursFor(store, date);
      storeTotals.set(store, (storeTotals.get(store) || 0) + hours);
      const code = val(date + '|' + store);
      if (totals.has(code)) totals.set(code, totals.get(code) + hours);
    }
  const monthLabel = new Intl.DateTimeFormat('ro-MD', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(d.month + '-15T12:00:00Z')
  );
  const titleMonth = monthLabel.charAt(0).toLocaleUpperCase('ro-MD') + monthLabel.slice(1);
  const gap = (x, tag) => (dow(x) === 1 && x.slice(8) !== '01' ? `<${tag} class="gap"></${tag}>` : '');
  const dcl = (x) =>
    [dow(x) === 0 || dow(x) === 6 ? 'we' : '', dow(x) === 1 && x.slice(8) !== '01' ? 'wk' : '']
      .filter(Boolean)
      .join(' ');
  return `<section class="card">
    <div class="card-head"><h2 class="pay-h">Program de lucru – ${esc(titleMonth)}</h2></div>
    <p class="muted pay-note" style="margin:0 0 10px">Selectează o zi din calendar pentru a atribui sau modifica un consultant.</p>
    <div class="sched-hours">
      <div class="sched-hours-title">Total ore planificate</div>
      <table class="sched-hours-table">
        <thead><tr><th>Consultant</th><th>Cod</th><th>Ore</th></tr></thead>
        <tbody>${Object.entries(d.staff)
          .map(
            ([c, n]) =>
              `<tr><td>${esc(n)}</td><td><span class="sched-code sc-${esc(c)}">${esc(c)}</span></td><td><strong>${num(totals.get(c) || 0)} h</strong></td></tr>`
          )
          .join('')}</tbody>
      </table>
      <div class="sched-hours-title" style="margin-top:14px">Ore de funcționare pe magazine</div>
      <table class="sched-hours-table store-hours-table">
        <thead><tr><th>Magazin</th><th>Cod</th><th>Ore totale</th></tr></thead>
        <tbody>${[...storeTotals]
          .map(([store, hours]) => {
            const normalized = String(store).toUpperCase().replace(/\s+/g, '');
            const code =
              normalized.includes('MAGNET1') || normalized === 'M1'
                ? 'M1'
                : normalized.includes('MAGNET2') || normalized === 'M2'
                  ? 'M2'
                  : '—';
            return `<tr><td>${esc(store)}</td><td class="store-code">${code}</td><td><strong>${num(hours)} h</strong></td></tr>`;
          })
          .join('')}</tbody>
      </table>
    </div>
    <p class="muted sched-legend"><b>–</b> zi nelucrătoare · celulă goală = consultant neatribuit.</p>
    <div class="sched-scroll"><table class="sched"><thead><tr><th></th>${dates.map((x) => gap(x, 'th') + `<th class="${dcl(x)}">${+x.slice(8)}<br><small>${esc(wd(x))}</small></th>`).join('')}</tr></thead>
    <tbody>${Object.keys(d.rules)
      .map(
        (st) =>
          `<tr><th>${esc(st.replace(/^MAGNET\s*/, 'M'))}</th>${dates
            .map((x) => {
              const k = x + '|' + st,
                c = val(k);
              return (
                gap(x, 'td') +
                `<td class="${dcl(x)}"><button type="button" data-sched="${esc(k)}" class="sc-${c === 'X' ? 'x' : c ? c : 'n'}${k in p.edit ? ' ch' : ''}">${c === 'X' ? '–' : esc(c)}</button></td>`
              );
            })
            .join('')}</tr>`
      )
      .join('')}</tbody></table></div>
    <div class="sched-actions"><button type="button" class="btn-ghost" data-sched-copy>Copiază luna precedentă</button><button type="button" class="btn-ghost" data-sched-clear>Golește</button><button type="button" class="btn-primary" data-sched-save ${dirty ? '' : 'disabled'}>Salvează graficul${dirty ? ` (${dirty})` : ''}</button><span id="sched-status" class="muted">${esc(p.schedMsg || '')}</span></div>
  </section>`;
}

document.addEventListener('click', (e) => {
  const sc = e.target.closest('[data-sched]');
  if (sc && state.pay.data) {
    const d = state.pay.data,
      k = sc.dataset.sched,
      cyc = SCHED_CYCLE(d.staff);
    const base = (d.schedule || []).find((x) => x.date + '|' + x.store === k)?.code || '';
    const cur = k in state.pay.edit ? state.pay.edit[k] : base,
      nxt = cyc[(cyc.indexOf(cur) + 1) % cyc.length];
    if (nxt === base) delete state.pay.edit[k];
    else state.pay.edit[k] = nxt;
    state.pay.schedMsg = '';
    const y = window.scrollY,
      sl = document.querySelector('.sched-scroll')?.scrollLeft;
    page.render();
    window.scrollTo({ top: y });
    const el = document.querySelector('.sched-scroll');
    if (el) el.scrollLeft = sl;
    return;
  }
  if (e.target.closest('[data-sched-copy]') && state.pay.data) {
    // Copy the previous month day by day (1→1, 2→2…); the administrator adjusts what differs, then saves.
    const d = state.pay.data,
      [y, m] = d.month.split('-').map(Number),
      prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
    const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
    state.pay.schedMsg = 'Se copiază…';
    page.render();
    api({ action: 'schedule', month: prev })
      .then((r) => {
        const src = new Map((r.schedule || []).map((x) => [x.date.slice(8) + '|' + x.store, x.code]));
        const base = new Map((d.schedule || []).map((x) => [x.date + '|' + x.store, x.code]));
        let n = 0;
        for (const st of Object.keys(d.rules))
          for (let i = 1; i <= daysIn; i++) {
            const dd = String(i).padStart(2, '0'),
              code = src.get(dd + '|' + st);
            if (code == null) continue;
            const k = `${d.month}-${dd}|${st}`;
            if ((base.get(k) || '') === code) delete state.pay.edit[k];
            else {
              state.pay.edit[k] = code;
              n++;
            }
          }
        state.pay.schedMsg = n
          ? `Copiat din ${prev}: ${n} căsuțe. Verifică și apasă „Salvează graficul”.`
          : `Luna ${prev} nu are grafic de copiat.`;
      })
      .catch((err) => {
        state.pay.schedMsg = err.message;
      })
      .finally(() => page.render());
    return;
  }
  if (e.target.closest('[data-sched-clear]') && state.pay.data) {
    const d = state.pay.data;
    for (const x of d.schedule || []) state.pay.edit[x.date + '|' + x.store] = '';
    state.pay.schedMsg = 'Graficul e gol. Apasă „Salvează graficul” ca să rămână așa.';
    page.render();
    return;
  }
  if (e.target.closest('[data-sched-save]') && state.pay.data) {
    const d = state.pay.data,
      map = new Map((d.schedule || []).map((x) => [x.date + '|' + x.store, x.code]));
    for (const [k, v] of Object.entries(state.pay.edit)) map.set(k, v);
    const entries = [...map]
      .filter(([, c]) => c)
      .map(([k, code]) => {
        const [date, store] = k.split('|');
        return { date, store, code };
      });
    const btn = e.target.closest('[data-sched-save]');
    btn.disabled = true;
    $('#sched-status').textContent = 'Se salvează…';
    apiRequest({ action: 'schedule' }, { key: getKey(), body: { month: d.month, entries } })
      .then(() => {
        d.schedule = entries;
        state.pay.edit = {};
        state.pay.schedMsg = 'Salvat ✓ — consultanții îl văd imediat.';
        page.render();
      })
      .catch((err) => {
        state.pay.schedMsg = err.message;
        page.render();
      });
    return;
  }
  const payStore = e.target.closest('[data-pay-store]');
  if (payStore) {
    state.pay.store = payStore.dataset.payStore;
    page.render();
    return;
  }
  const payMonth = e.target.closest('[data-pay-month]');
  if (payMonth && !payMonth.disabled) {
    const [y, mo] = (state.pay.month || chisinauNow().date.slice(0, 7)).split('-').map(Number),
      dt = new Date(Date.UTC(y, mo - 1 + Number(payMonth.dataset.payMonth), 1));
    state.pay.month = dt.toISOString().slice(0, 7);
    state.pay.data = null;
    state.pay.edit = {};
    state.pay.schedMsg = '';
    page.render();
    return;
  }
});
