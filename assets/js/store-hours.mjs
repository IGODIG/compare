import { esc } from './common.mjs?v=2cdce1e771';
// Store opening hours cards (MAGNET 1 / MAGNET 2): open now, today's hours, timeline, week.
// Used by salariu/ and reparatii/. `d` is the public ?action=salary response (today, schedule, nextSchedule).
export const dayLabel = (iso, opts) =>
  new Intl.DateTimeFormat('ro-MD', { timeZone: 'UTC', ...opts }).format(new Date(iso + 'T12:00:00Z'));
// MAGNET 2: 10-19 every open day. MAGNET 1: Tue-Fri 9-17; Sat, Sun, Mon 9-15.
export function shiftHours(store, date) {
  const dow = new Date(date + 'T12:00:00Z').getUTCDay();
  if (store === 'MAGNET 2') return [10, 19];
  if (store === 'MAGNET 1') return dow >= 2 && dow <= 5 ? [9, 17] : [9, 15];
  return null;
}
export const hhmm = (h) => String(h).padStart(2, '0') + ':00';
export function storeHours(d) {
  const nowD = new Date(),
    parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: 'Europe/Chisinau',
      })
        .formatToParts(nowD)
        .map((p) => [p.type, p.value])
    );
  const nowH = Number(parts.hour) + Number(parts.minute) / 60,
    today = d.today;
  const T0 = 8,
    T1 = 20,
    pos = (h) => Math.max(0, Math.min(100, ((h - T0) / (T1 - T0)) * 100));
  const dur = (h) => {
    const m = Math.round(h * 60);
    return (m >= 60 ? Math.floor(m / 60) + 'h ' : '') + (m % 60) + 'm';
  };
  const all = [...(d.schedule || []), ...(d.nextSchedule || [])];
  const closedOn = (st, date) => all.some((e) => e.date === date && e.store === st && e.code === 'X');
  const addD = (iso, n) => {
    const x = new Date(iso + 'T12:00:00Z');
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const monday = addD(today, -((new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7));
  const store = (st, label, rows) => {
    const h = shiftHours(st, today),
      closedToday = closedOn(st, today);
    const open = !closedToday && h && nowH >= h[0] && nowH < h[1];
    let next = null;
    for (let k = 1; k <= 14 && !next; k++) {
      const dt = addD(today, k);
      if (!closedOn(st, dt)) next = dt;
    }
    const state = closedToday
      ? `<em class="st off">închis azi</em>`
      : open
        ? `<em class="st on"><b></b>deschis acum</em>`
        : `<em class="st off">${h && nowH < h[0] ? 'se deschide la ' + hhmm(h[0]) : 'închis acum'}</em>`;
    const hint = closedToday
      ? `Următoarea zi: <b>${esc(dayLabel(next, { weekday: 'long', day: 'numeric' }))}</b>, ${(() => {
          const n = shiftHours(st, next);
          return hhmm(n[0]) + '–' + hhmm(n[1]);
        })()}`
      : open
        ? `Se închide în <b>${dur(h[1] - nowH)}</b>`
        : h && nowH < h[0]
          ? `Se deschide în <b>${dur(h[0] - nowH)}</b>`
          : `Mâine ${(() => {
              const n = shiftHours(st, addD(today, 1));
              return closedOn(st, addD(today, 1)) ? 'închis' : hhmm(n[0]) + '–' + hhmm(n[1]);
            })()}`;
    const bar = `<div class="tl"><div class="tl-track">${h ? `<i class="tl-open${closedToday ? ' off' : ''}" style="left:${pos(h[0])}%;width:${pos(h[1]) - pos(h[0])}%"></i>` : ''}${nowH >= T0 && nowH <= T1 ? `<span class="tl-now" style="left:${pos(nowH)}%"></span>` : ''}</div>
      <div class="tl-ticks">${[8, 10, 12, 14, 16, 18, 20].map((t) => `<span style="left:${pos(t)}%">${t}</span>`).join('')}</div></div>`;
    const week = Array.from({ length: 7 }, (_, k) => {
      const dt = addD(monday, k),
        hh = shiftHours(st, dt),
        off = closedOn(st, dt);
      return `<span class="wd${dt === today ? ' now' : ''}${off ? ' off' : ''}${dt < today ? ' past' : ''}" style="--k:${k}"><small>${esc(dayLabel(dt, { weekday: 'narrow' }))}</small>${off ? '–' : hh[0] + '–' + hh[1]}</span>`;
    }).join('');
    return `<div class="hours-card${open ? ' is-open' : ''}"><div class="hc-top"><strong><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/></svg>${esc(label)}</strong>${state}</div>
      <div class="hc-today">${closedToday ? 'azi <b>închis</b>' : h ? `azi <b>${hhmm(h[0])}–${hhmm(h[1])}</b>` : ''}<span class="hc-hint">${hint}</span></div>
      ${bar}
      <div class="week">${week}</div></div>`;
  };
  return `<div class="hours-grid">${store('MAGNET 1', 'MAGNET 1', [
    ['Ma–V', '09–17'],
    ['S–L', '09–15'],
  ])}${store('MAGNET 2', 'MAGNET 2', [['Zilnic', '10–19']])}</div>`;
}
