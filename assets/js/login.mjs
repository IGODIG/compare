// The two login screens of the team pages, written once:
//   pinLogin()      — consultants: 4-digit PIN (Salariu, Reparații, Raport Z)
//   passwordLogin() — administrator: dashboard password (Plan, Vânzări, Taxe, Raport Z)
// Styles: assets/css/pin.css (.pin-card) and assets/css/login.css (.mg-login).
import { esc } from './common.mjs?v=e5d43688a7';
import { setupPinInput } from './pin-input.mjs?v=f681a0020c';

let uid = 0;

// Renders the PIN card into `target` and calls onComplete(pin, remember) as soon as 4 digits are typed.
// Returns { setError(message), reset() } so a page can show "PIN greșit" without re-rendering.
export function pinLogin(
  target,
  {
    kicker = '',
    title = 'Introdu PIN-ul tău',
    note = 'PIN din 4 cifre. Intri imediat ce l-ai scris.',
    error = '',
    remember = 'Ține-mă minte pe acest telefon',
    focus = true,
    onComplete,
  }
) {
  const id = 'pl' + ++uid;
  target.innerHTML = `<section class="pin-card login-card">
    ${kicker ? `<span class="kicker">${esc(kicker)}</span>` : ''}
    <h2>${esc(title)}</h2>
    <p class="muted">${esc(note)}</p>
    <form id="${id}-form" class="pin-form" autocomplete="off" novalidate>
      <label class="pin-box${error ? ' shake' : ''}" for="${id}-pin">
        <input id="${id}-pin" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" aria-label="PIN din 4 cifre" required>
        <span class="pin-cells" id="${id}-cells" aria-hidden="true"></span>
        <button type="button" class="pin-eye" id="${id}-eye" aria-label="Arată PIN-ul">👁</button>
      </label>
      <label class="remember"><input type="checkbox" id="${id}-remember" checked> ${esc(remember)}</label>
      <button type="submit">Intră</button>
      <p class="pin-error" role="alert">${esc(error)}</p>
    </form>
  </section>`;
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
      target.querySelector('.pin-error').textContent = message;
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
    title,
    kicker = 'MAGNET · ' + title,
    what = '',
    chips = [],
    button = 'Intră',
    error = '',
    logo = '../assets/magnet-logo.jpg',
    onSubmit,
  }
) {
  target.innerHTML = `<section class="mg-login"><div class="mg-login-head"><img src="${esc(logo)}" alt="" width="48" height="48"><div><span class="mg-login-kicker">${esc(kicker)}</span><h1>${esc(title)}</h1></div></div>
  ${what ? `<p class="mg-login-what">${esc(what)}</p>` : ''}
  ${chips.length ? `<ul class="mg-login-chips">${chips.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
  <form autocomplete="on"><input type="password" name="password" placeholder="Parola dashboard-ului" aria-label="Parola dashboard-ului" autocomplete="current-password" required>
  <label class="mg-login-remember"><input type="checkbox" checked> Ține-mă minte pe acest dispozitiv</label>
  <button type="submit">${esc(button)}</button><p class="mg-login-error" role="alert">${esc(error)}</p></form></section>`;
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
