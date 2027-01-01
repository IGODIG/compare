// Tab "Setări": staff, bonus and PINs.
import { apiRequest, esc } from '../assets/js/common.mjs?v=63def4e7cb';
import { $, api, getKey, page, state } from './shared.mjs?v=58d6cedeb4';

export async function loadBonus() {
  // Load once per visit; an error must not trigger another load on every render.
  state.pay.bonusLoading = true;
  state.pay.bonusTried = true;
  try {
    const [b, p, st] = await Promise.all([
      api({ action: 'bonus' }),
      api({ action: 'staff-pins' }).catch(() => null),
      api({ action: 'staff' }).catch(() => null),
    ]);
    state.pay.staffCfg = Array.isArray(st?.staff) ? st : null;
    state.pay.bonus = Array.isArray(b?.levels) ? b : null;
    state.pay.pins = p?.staff ? p : null;
  } catch (err) {
    state.pay.bonusMsg = err.message;
  }
  state.pay.bonusLoading = false;
  if (state.tab === 'settings') page.render();
}

function renderPins() {
  const p = state.pay.pins;
  if (!p) return '';
  return `<section class="card"><div class="card-head"><h2 class="pay-h">PIN consultanți</h2></div>
    <p class="muted pay-note" style="margin:0 0 10px">Fiecare consultant intră pe pagina de salariu cu PIN-ul lui (4 cifre) și vede doar salariul lui. PIN-ul se salvează criptat: nu se poate citi înapoi, doar schimba.</p>
    <div class="pin-rows">${Object.entries(p.staff)
      .map(
        ([c, n]) => `<form class="pin-row" data-pin-code="${esc(c)}">
      <b>${esc(n)}</b><span class="pin-state ${p.set[c] ? 'ok' : ''}">${p.set[c] ? 'PIN setat' : 'fără PIN'}</span>
      <input name="pin" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" minlength="4" placeholder="${p.set[c] ? 'PIN nou (4 cifre)' : 'setează PIN (4 cifre)'}" title="Exact 4 cifre" required>
      <button type="submit" class="btn-primary">Salvează</button>
      ${p.set[c] ? `<button type="button" class="btn-ghost" data-pin-remove="${esc(c)}">Șterge</button>` : ''}
    </form>`
      )
      .join('')}</div>
    <p class="muted" id="pin-status">${esc(state.pay.pinMsg || '')}</p>
  </section>`;
}

async function savePin(body) {
  const j = await apiRequest({ action: 'staff-pins' }, { key: getKey(), body: body });
  state.pay.pins = j;
}

function renderStaff() {
  const c = state.pay.staffCfg;
  if (!c) return '';
  const rows = (state.pay.staffDraft ||= c.staff.map((p) => ({ ...p, aliases: (p.aliases || []).join(', ') })));
  const sellers = c.sellers || [];
  return `<section class="card"><div class="card-head"><h2 class="pay-h">Consultanți</h2></div>
    <p class="muted pay-note" style="margin:0 0 10px">Lista vine automat din CloudShop: orice cont care vinde apare aici, în pontaj și pe pagina consultanților, cu numele din CloudShop. Aici setezi doar procentul, nivelul, cine e Admin și conturile vechi (ex. CONSULTANT → ANA).</p>
    <datalist id="cs-sellers">${sellers.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>
    <form id="staff-form" class="staff-rows">
      ${rows
        .map(
          (
            p,
            i
          ) => `<div class="staff-row${p.auto ? ' auto' : ''}" data-i="${i}">${p.auto ? `<span class="auto-tag">nou din CloudShop</span>` : ''}
        <label><small>Cont CloudShop</small><input name="name" list="cs-sellers" value="${esc(p.name)}" required></label>
        <label class="s-code"><small>Literă grafic</small><input name="code" maxlength="1" value="${esc(p.code)}" required></label>
        <label class="s-role"><small>Rol</small><select name="role"><option value="consultant"${p.role !== 'admin' && p.role !== 'extra' ? ' selected' : ''}>Consultant</option><option value="admin"${p.role === 'admin' ? ' selected' : ''}>Admin · fără salariu</option><option value="extra"${p.role === 'extra' ? ' selected' : ''}>Opțional · fără salariu</option></select></label>
        <label class="s-pct"><small>% din vânzări</small><input name="percent" type="number" min="0" max="50" step="0.5" value="${esc(p.percent ?? '')}" placeholder="% magazin"></label>
        <label class="s-lvl"><small>Nivel</small><input name="level" value="${esc(p.level || '')}" placeholder="junior / middle"></label>
        <label class="s-stores"><small>Raport Z pentru</small><select name="stores">${[
          ['', 'Ambele magazine'],
          ['M1', 'MAGNET 1'],
          ['M2', 'MAGNET 2'],
        ]
          .map(
            ([v, l]) =>
              `<option value="${v}"${(p.stores?.length === 1 ? p.stores[0] : '') === v ? ' selected' : ''}>${l}</option>`
          )
          .join('')}</select></label>
        <label class="s-alias"><small>Și conturile (vechi)</small><input name="aliases" value="${esc(p.aliases)}" placeholder="ex. CONSULTANT"></label>
        <label class="s-shared"><input type="checkbox" name="shared"${p.shared ? ' checked' : ''}> <span>Cont comun al casei — ziua se dă după grafic</span></label>
        <button type="button" class="btn-ghost s-del" data-staff-del="${i}" aria-label="Șterge">✕</button>
      </div>`
        )
        .join('')}
      <div class="staff-actions"><button type="button" class="btn-ghost" data-staff-add>+ Adaugă persoană</button><button type="submit" class="btn-primary">Salvează consultanții</button></div>
    </form>
    <p class="muted" id="staff-status">${esc(state.pay.staffMsg || '')}</p>
  </section>`;
}

function readStaffForm() {
  return [...document.querySelectorAll('#staff-form .staff-row')].map((r) => ({
    name: r.querySelector('[name=name]').value,
    code: r.querySelector('[name=code]').value,
    role: r.querySelector('[name=role]').value,
    percent: r.querySelector('[name=percent]').value,
    level: r.querySelector('[name=level]').value,
    aliases: r.querySelector('[name=aliases]').value,
    shared: r.querySelector('[name=shared]').checked,
    stores: [r.querySelector('[name=stores]').value].filter(Boolean),
  }));
}

export function renderSettings() {
  return `${renderStaff()}
  ${renderBonusSettings()}
  ${renderPins()}
  <section class="card"><div class="card-head"><h2 class="pay-h">Pagini</h2></div>
    <div class="settings-links">
      <a href="../salariu/" target="_blank" rel="noopener">Pagina consultanților ↗<small>salariu și grafic, cu PIN</small></a>
      <a href="../">Site-ul MAGNET<small>START · COMPARE · POWER · AUTO · WIRELESS</small></a>
      <button type="button" data-tab="team">Grafic și pontaj<small>în tabul Angajați</small></button>
    </div>
  </section>`;
}

function renderBonusSettings() {
  const b = state.pay.bonus;
  if (!b)
    return `<section class="card"><h2 class="pay-h">Sistem de bonus</h2><p class="muted">${state.pay.bonusLoading ? 'Se încarcă…' : 'Setările nu sunt disponibile încă — Worker-ul din Cloudflare trebuie actualizat (Deploy).' + (state.pay.bonusMsg ? ' (' + esc(state.pay.bonusMsg) + ')' : '')}</p>${state.pay.bonusLoading ? '' : `<button type="button" class="btn-ghost" data-action="retry-settings">Reîncearcă</button>`}</section>`;
  return `<section class="card bonus-card">
    <div class="card-head"><h2 class="pay-h">Sistem de bonus</h2></div>
    <form id="bonus-form" class="bonus-form">
      <label class="switch"><input type="checkbox" name="enabled" ${b.enabled ? 'checked' : ''}><i></i><span>${b.enabled ? 'Activ' : 'Dezactivat'}</span></label>
      <label><small>Praguri pe zi (L), separate prin virgulă</small><input name="levels" inputmode="numeric" value="${esc(b.levels.join(', '))}"></label>
      <label><small>Bonus pentru fiecare prag atins (L)</small><input name="amount" type="number" min="0" step="5" value="${esc(b.amount)}"></label>
      <button type="submit" class="btn-primary">Salvează bonusul</button>
      <span class="muted" id="bonus-status">${esc(state.pay.bonusMsg || '')}</span>
    </form>
    <p class="muted pay-note">Dezactivat: nu se mai adaugă bonus la salariu, iar pe pagina consultanților dispar nivelurile și bonusul. Se aplică imediat la toată luna afișată.</p>
  </section>`;
}

document.addEventListener('submit', async (e) => {
  if (e.target.matches?.('[data-pin-code]')) {
    e.preventDefault();
    const code = e.target.dataset.pinCode,
      pin = e.target.pin.value.trim();
    $('#pin-status').textContent = 'Se salvează…';
    try {
      await savePin({ code, pin });
      state.pay.pinMsg = `PIN-ul pentru ${state.pay.pins.staff[code]} a fost salvat ✓`;
    } catch (err) {
      state.pay.pinMsg = err.message;
    }
    page.render();
    return;
  }
  if (e.target.id === 'staff-form') {
    e.preventDefault();
    const list = readStaffForm().map((p) => ({
      ...p,
      aliases: p.aliases
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    }));
    $('#staff-status').textContent = 'Se salvează…';
    try {
      const j = await apiRequest({ action: 'staff' }, { key: getKey(), body: { staff: list } });
      state.pay.staffCfg = j;
      state.pay.staffDraft = null;
      state.pay.staffMsg = 'Salvat ✓ — pontajul și pagina consultanților folosesc noile date.';
      state.pay.data = null;
      [state.pay.pins] = await Promise.all([api({ action: 'staff-pins' }).catch(() => state.pay.pins)]);
    } catch (err) {
      state.pay.staffMsg = err.message;
    }
    page.render();
    return;
  }
  if (e.target.id === 'bonus-form') {
    e.preventDefault();
    const f = e.target,
      btn = f.querySelector('button');
    const body = {
      enabled: f.enabled.checked,
      levels: f.levels.value
        .split(/[,;\s]+/)
        .map(Number)
        .filter((v) => v > 0),
      amount: Number(f.amount.value),
    };
    btn.disabled = true;
    $('#bonus-status').textContent = 'Se salvează…';
    try {
      const j = await apiRequest({ action: 'bonus' }, { key: getKey(), body: body });
      state.pay.bonus = j;
      state.pay.bonusMsg = 'Salvat ✓';
      state.pay.data = null;
      page.render();
    } catch (err) {
      $('#bonus-status').textContent = err.message;
      btn.disabled = false;
    }
    return;
  }
});

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-action=retry-settings]')) {
    state.pay.bonusTried = false;
    state.pay.bonusMsg = '';
    page.render();
    return;
  }
  if (e.target.closest('[data-staff-add]')) {
    state.pay.staffDraft = [
      ...readStaffForm(),
      { name: '', code: '', role: 'consultant', percent: 5, level: '', aliases: '' },
    ];
    page.render();
    return;
  }
  const sdel = e.target.closest('[data-staff-del]');
  if (sdel) {
    const list = readStaffForm();
    list.splice(Number(sdel.dataset.staffDel), 1);
    state.pay.staffDraft = list;
    page.render();
    return;
  }
  const pinRemove = e.target.closest('[data-pin-remove]');
  if (pinRemove) {
    const code = pinRemove.dataset.pinRemove;
    savePin({ code, remove: true })
      .then(() => {
        state.pay.pinMsg = 'PIN-ul a fost șters.';
      })
      .catch((err) => {
        state.pay.pinMsg = err.message;
      })
      .finally(() => page.render());
    return;
  }
});

document.addEventListener('change', (e) => {
  if (e.target.matches?.('#bonus-form [name=enabled]'))
    e.target.closest('.switch').querySelector('span').textContent = e.target.checked ? 'Activ' : 'Dezactivat';
});
