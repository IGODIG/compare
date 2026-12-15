export function setupPinInput({ inputId, cellsId, eyeId, formId, rememberId, onComplete }) {
  const input = document.getElementById(inputId),
    box = document.getElementById(cellsId),
    eye = document.getElementById(eyeId),
    form = document.getElementById(formId);
  if (!input || !box) return () => {};
  let reveal = -1,
    timer = null,
    show = false;
  const draw = () => {
    const value = input.value;
    box.innerHTML = Array.from({ length: 4 }, (_, i) => {
      const ch = value[i];
      const cls = ch == null ? (i === value.length ? 'cur' : '') : show || i === reveal ? 'dig' : 'dot';
      return '<i class="' + cls + '">' + (ch == null ? '' : show || i === reveal ? ch : '') + '</i>';
    }).join('');
  };
  const complete = () => {
    const pin = input.value.trim();
    if (/^\d{4}$/.test(pin)) onComplete?.(pin, document.getElementById(rememberId)?.checked ?? true);
  };
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '').slice(0, 4);
    reveal = input.value.length - 1;
    clearTimeout(timer);
    timer = setTimeout(() => {
      reveal = -1;
      draw();
    }, 700);
    draw();
    if (input.value.length === 4) {
      clearTimeout(timer);
      reveal = -1;
      draw();
      complete();
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      complete();
    }
  });
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    complete();
  });
  eye?.addEventListener('click', (e) => {
    e.preventDefault();
    show = !show;
    eye.classList.toggle('on', show);
    draw();
    input.focus();
  });
  input.addEventListener('focus', draw);
  draw();
  return () => {
    clearTimeout(timer);
  };
}
