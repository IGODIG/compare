// The two login screens of the team pages, written once:
//   pinLogin()      — consultants: 4-digit PIN (Salariu, Reparații, Raport Z)
//   passwordLogin() — administrator: dashboard password (Plan, Vânzări, Stocuri, Taxe, Raport Z)
// Every module shows the same page: header, card, "Intră", "Înapoi la Control".
// roles: { now: 'consultant' | 'admin', onChange(role) } adds the Consultant / Administrator switch.
// back: the address of Control; '' when the card is already inside Control.
// Styles: assets/css/login.css (.mg-login, the card) and assets/css/pin.css (the 4 PIN boxes).
import { esc } from './common.mjs?v=63def4e7cb';
import { setupPinInput } from './pin-input.mjs?v=f681a0020c';

let uid = 0;

// Both cards share one look (.mg-login in assets/css/login.css): logo, "MAGNET · <page>", title, text.
const head = (logo, kicker, title) =>
  `<div class="mg-login-head"><img src="${esc(logo)}" alt="" width="48" height="48"><div><span class="mg-login-kicker">${esc(kicker)}</span><h1>${esc(title)}</h1></div></div>`;

const BACK_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
const backLink = (back) =>
  back ? `<a class="mg-login-back" href="${esc(back)}" target="_top">${BACK_ICON}Înapoi la Control</a>` : '';
const roleSwitch = (roles) =>
  roles
    ? `<div class="mg-login-roles" role="group" aria-label="Cum intri">${[
        ['consultant', 'Consultant'],
        ['admin', 'Administrator'],
      ]
        .map(([k, name]) => `<button type="button" data-role="${k}" aria-pressed="${k === roles.now}">${name}</button>`)
        .join('')}</div>`
    : '';
const listenRoles = (target, roles) =>
  target.querySelectorAll('.mg-login-roles [aria-pressed=false]').forEach((b) => {
    b.addEventListener('click', () => roles.onChange(b.dataset.role));
  });
const cardClass = (back, more = '') => `mg-login${more}${back ? ' mg-login-page' : ''}`;

// Renders the PIN card into `target` and calls onComplete(pin, remember) as soon as 4 digits are typed.
// Returns { setError(message), reset() } so a page can show "PIN greșit" without re-rendering.
export function pinLogin(
  target,
  {
    page,
    title = 'Introdu PIN-ul tău',
    note = 'PIN-ul tău din 4 cifre, același pe toate paginile.',
    error = '',
    logo = '../assets/magnet-logo.jpg',
    focus = true,
    roles = null,
    back = '../echipa/',
    onComplete,
  }
) {
  const id = 'pl' + ++uid;
  target.innerHTML = `<section class="${cardClass(back, ' pin-login')}">${head(logo, 'MAGNET · ' + page, title)}
    ${roleSwitch(roles)}
    <p class="mg-login-what">${esc(note)}</p>
    <form id="${id}-form" class="pin-form" autocomplete="off" novalidate>
      <label class="pin-box${error ? ' shake' : ''}" for="${id}-pin">
        <input id="${id}-pin" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" aria-label="PIN din 4 cifre" required>
        <span class="pin-cells" id="${id}-cells" aria-hidden="true"></span>
        <button type="button" class="pin-eye" id="${id}-eye" aria-label="Arată PIN-ul">👁</button>
      </label>
      <label class="mg-login-remember"><input type="checkbox" id="${id}-remember" checked> Ține-mă minte pe acest dispozitiv</label>
      <button type="submit">Intră</button>
      <p class="mg-login-error" role="alert">${esc(error)}</p>
      ${backLink(back)}
    </form>
  </section>`;
  listenRoles(target, roles);
  setupPinInput({
    inputId: id + '-pin',
    cellsId: id + '-cells',
    eyeId: id + '-eye',
    formId: id + '-form',
    rememberId: id + '-remember',
    onComplete,
  });
  const input = target.querySelector('input[inputmode]');
  if (focus) setTimeout(() => input?.focus(), error ? 450 : 200);
  return {
    setError(message = '') {
      target.querySelector('.mg-login-error').textContent = message;
      const box = target.querySelector('.pin-box');
      box.classList.remove('shake');
      if (message) requestAnimationFrame(() => box.classList.add('shake'));
    },
    reset() {
      if (!input) return;
      input.value = '';
      input.dispatchEvent(new Event('input'));
      input.focus();
    },
  };
}

// Renders the administrator card into `target`. onSubmit(password, remember) may throw: the message
// is shown under the button. Returns { setError(message) }.
export function passwordLogin(
  target,
  {
    page,
    title = 'Parola de administrator',
    what = '',
    error = '',
    logo = '../assets/magnet-logo.jpg',
    roles = null,
    back = '../echipa/',
    onSubmit,
  }
) {
  target.innerHTML = `<section class="${cardClass(back)}">${head(logo, 'MAGNET · ' + page, title)}
  ${roleSwitch(roles)}
  ${what ? `<p class="mg-login-what">${esc(what)}</p>` : ''}
  <form autocomplete="on"><input type="password" name="password" placeholder="Parola" aria-label="Parola de administrator" autocomplete="current-password" required>
  <label class="mg-login-remember"><input type="checkbox" checked> Ține-mă minte pe acest dispozitiv</label>
  <button type="submit">Intră</button><p class="mg-login-error" role="alert">${esc(error)}</p>${backLink(back)}</form></section>`;
  listenRoles(target, roles);
  const form = target.querySelector('form'),
    pass = form.querySelector('input[type=password]'),
    keep = form.querySelector('input[type=checkbox]'),
    btn = form.querySelector('button'),
    err = form.querySelector('.mg-login-error');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = pass.value.trim();
    if (!value) return;
    err.textContent = '';
    btn.disabled = true;
    try {
      await onSubmit?.(value, keep.checked);
      pass.value = '';
    } catch (ex) {
      err.textContent = ex?.message || 'Parolă incorectă.';
      pass.select();
    } finally {
      btn.disabled = false;
    }
  });
  return {
    setError(message = '') {
      err.textContent = message;
    },
  };
}
