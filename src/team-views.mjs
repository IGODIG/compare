// Plan (?plan=1) and the sales dashboard (?dashboard, shown inside Vânzări).
import { passwordLogin } from '../assets/js/login.mjs?v=5573031c3e';
import { notify, request, showError, teamUser } from '../assets/js/common.mjs?v=6e6dd73951';
// app.js loads this only when one of the two opens, so visitors of the public catalogue never download it.
// Its styles come with it; app.js waits for them before drawing, so nothing shows unstyled.
export const styles = new Promise((resolve) => {
  if (document.querySelector('link[data-team-views]')) return resolve();
  const link = Object.assign(document.createElement('link'), {
    rel: 'stylesheet',
    href: new URL('../assets/css/team-views.css?v=8eac5c89d8', import.meta.url).href,
  });
  link.dataset.teamViews = '';
  link.onload = link.onerror = () => resolve();
  document.head.append(link);
});
export function install({ main, esc, currentSection, dashboardRestoreScroll }) {
  let dashboardSelectedDay = '';
  // ---------- HOME MAGNET: PIN-protected sales overview ----------
  const HOME_API = 'https://magnet-sales-api.igdigori.workers.dev/',
    HOME_KEY = 'magnet-dashboard-key';
  let homeData = null,
    homeLoading = false,
    homeTimer = null;
  const homeMoney = (v) =>
    new Intl.NumberFormat('ro-MD', { maximumFractionDigits: 0 }).format(Math.round(Number(v) || 0)) + ' lei';
  const homeNow = () => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Chisinau',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
        .formatToParts(new Date())
        .map((x) => [x.type, x.value])
    );
    return { date: p.year + '-' + p.month + '-' + p.day, time: (p.hour === '24' ? '00' : p.hour) + ':' + p.minute };
  };
  const homeAdd = (d, n) => {
    const x = new Date(d + 'T12:00:00Z');
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const homeWd = (d) => new Date(d + 'T12:00:00Z').getUTCDay(),
    homeMin = (t) => {
      const p = String(t || '0:0')
        .split(':')
        .map(Number);
      return (p[0] || 0) * 60 + (p[1] || 0);
    };
  const homeKey = () => localStorage.getItem(HOME_KEY) || sessionStorage.getItem(HOME_KEY) || '';
  const homeSaveKey = (k, remember) => {
    sessionStorage.setItem(HOME_KEY, k);
    if (remember) localStorage.setItem(HOME_KEY, k);
    else localStorage.removeItem(HOME_KEY);
  };
  const homeClearKey = () => {
    sessionStorage.removeItem(HOME_KEY);
    localStorage.removeItem(HOME_KEY);
  };
  async function homeApi(params, key) {
    const u = new URL(HOME_API);
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
    const r = await request(u, { headers: { Accept: 'application/json', 'X-Dashboard-Key': key }, cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      const e = new Error(j.error || 'Parolă incorectă.');
      e.auth = true;
      throw e;
    }
    if (!r.ok) throw new Error(j.error || 'Eroare ' + r.status);
    return j;
  }
  function homeHours(store, d) {
    const w = homeWd(d);
    if (store === 'MAGNET 1') return w >= 2 && w <= 5 ? [9, 17] : [9, 15];
    if (store === 'MAGNET 2') return w === 1 ? null : [10, 19];
    return null;
  }
  function homeIsOpen(schedule, store, d) {
    if (store === 'MAGNET 2' && homeWd(d) === 1) return false;
    const row = (schedule || []).find((x) => x.date === d && x.store === store);
    const code = String(row?.code ?? '').trim();
    return !!code && !['X', '-', '–', '—'].includes(code);
  }
  function homeStats(store, data, now) {
    const ym = now.date.slice(0, 7),
      goal = Number(data.goals[ym + '@' + store] ?? data.goals['default@' + store] ?? 0),
      daily = data.daily.filter((x) => x.store === store && x.date < now.date),
      today = (data.live.transactions || []).filter((x) => x.store === store),
      todaySales = today.reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0),
      monthActual = daily.filter((x) => x.date.startsWith(ym)).reduce((s, x) => s + Number(x.net || 0), 0) + todaySales,
      remaining = Math.max(0, goal - monthActual),
      dates = [];
    for (let d = now.date; d.startsWith(ym); d = homeAdd(d, 1)) if (homeIsOpen(data.schedule, store, d)) dates.push(d);
    const weights = dates.map((d) => {
        const h = homeHours(store, d);
        return h ? Math.max(0, h[1] - h[0]) : 0;
      }),
      sum = weights.reduce((s, v) => s + v, 0),
      idx = dates.indexOf(now.date),
      target = idx >= 0 && goal && sum ? ((remaining + todaySales) * weights[idx]) / sum : 0,
      dayLeft = Math.max(0, target - todaySales),
      hours = homeHours(store, now.date),
      scheduled = homeIsOpen(data.schedule, store, now.date);
    let pace = null,
      hoursLeft = 0,
      expected = 0;
    if (hours && scheduled) {
      const hs = Array.from({ length: hours[1] - hours[0] }, (_, i) => hours[0] + i),
        tx = data.hourly.filter((x) => x.store === store && x.date < now.date && homeWd(x.date) === homeWd(now.date)),
        hw = new Map(hs.map((h) => [h, 0]));
      tx.forEach((t) => {
        const h = Math.floor(homeMin(t.time) / 60);
        if (hw.has(h) && t.type !== 'return') hw.set(h, hw.get(h) + Math.abs(Number(t.price) || 0));
      });
      if ([...hw.values()].every((v) => !v)) hs.forEach((h) => hw.set(h, 1));
      const total = hs.reduce((s, h) => s + hw.get(h), 0) || 1,
        mins = homeMin(now.time),
        elapsed = hs.reduce((s, h) => s + hw.get(h) * Math.max(0, Math.min(1, (mins - h * 60) / 60)), 0);
      expected = (target * elapsed) / total;
      const slots = hs
          .map((h) => ({ h, f: Math.max(0, Math.min(1, ((h + 1) * 60 - Math.max(mins, h * 60)) / 60)), w: hw.get(h) }))
          .filter((x) => x.f > 0),
        left = slots.reduce((s, x) => s + x.f * x.w, 0);
      hoursLeft = slots.reduce((s, x) => s + x.f, 0);
      if (hoursLeft > 0) pace = dayLeft / hoursLeft;
    }
    return {
      store,
      goal,
      monthActual,
      remaining,
      todaySales,
      target,
      dayLeft,
      scheduled,
      pace,
      hoursLeft,
      openDays: dates.length,
      progress: goal ? Math.min(100, (monthActual / goal) * 100) : 0,
      dayProgress: target ? Math.min(100, (todaySales / target) * 100) : 0,
      onTrack: todaySales >= expected || dayLeft <= 0,
    };
  }
  function homeStop() {
    if (currentSection() !== 'home') teamUser();
    if (homeTimer) {
      clearInterval(homeTimer);
      homeTimer = null;
    }
  }
  function homePin(error = '') {
    homeStop();
    teamUser();
    main.className = 'home-main';
    // The access page looks like in the other modules (team-views.css, .home-access).
    main.innerHTML =
      '<div class="home-access"><header class="team-top"><div class="team-top-row"><a class="team-back" href="./echipa/" aria-label="Înapoi la Control"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></a><a class="team-brand" href="./?plan=1"><img src="./assets/magnet-logo.jpg" alt="" width="34" height="34"><span>Plan</span></a></div></header><div></div></div>';
    passwordLogin(main.querySelector('.home-access > div'), {
      page: 'Plan',
      back: './echipa/',
      what: 'Vânzările de azi și planul lunii.',
      error,
      logo: './assets/magnet-logo.jpg',
      onSubmit: (pin, remember) => homeEnter(pin, remember),
    });
  }
  function homeStoreCard(m) {
    const status = !m.goal
        ? 'Fără obiectiv'
        : !m.scheduled
          ? 'Fără tură'
          : m.dayLeft <= 0
            ? 'Atins'
            : m.onTrack
              ? 'În grafic'
              : 'Sub ritm',
      cls = !m.goal || !m.scheduled ? 'muted' : m.dayLeft <= 0 || m.onTrack ? 'up' : 'down',
      pace =
        m.pace !== null && m.hoursLeft > 0
          ? homeMoney(m.pace)
          : m.scheduled && m.dayLeft > 0
            ? 'Program încheiat'
            : '—',
      dayPct = Math.min(100, Math.max(0, m.dayProgress)),
      monthPct = Math.min(100, Math.max(0, m.progress));
    return (
      '<section class="home-store"><header><h2>' +
      m.store +
      '</h2><span class="home-status ' +
      cls +
      '">' +
      status +
      '</span></header><strong class="home-sales">' +
      homeMoney(m.todaySales) +
      '</strong><div class="home-visual-row"><div class="home-ring" style="--value:' +
      dayPct +
      '%"><div><b>' +
      dayPct.toFixed(0) +
      '%</b><small>ZI</small></div></div><div class="home-visual-stats"><div><small>PLAN</small><b>' +
      homeMoney(m.target) +
      '</b></div><div><small>RĂMAS</small><b>' +
      homeMoney(m.dayLeft) +
      '</b></div></div></div><div class="home-pace-visual ' +
      (m.pace !== null && m.hoursLeft > 0 ? 'active' : 'ended') +
      '"><span>ϟ</span><b>' +
      pace +
      '</b>' +
      (m.pace !== null && m.hoursLeft > 0 ? '<small>/ ORĂ</small>' : '') +
      '</div><div class="home-month-visual"><div class="home-month-head"><span>LUNAR</span><b>' +
      homeMoney(m.monthActual) +
      ' <i>/ ' +
      homeMoney(m.goal) +
      '</i></b></div><div class="home-track"><i style="--progress:' +
      monthPct.toFixed(1) +
      '%;display:block;height:100%;width:' +
      monthPct.toFixed(1) +
      '%;background:linear-gradient(90deg,#ffd400 0%,#caff43 100%);border-radius:99px"></i></div><div class="home-month-foot"><span>' +
      monthPct.toFixed(0) +
      '%</span><b>' +
      homeMoney(m.remaining) +
      ' rămași</b></div></div></section>'
    );
  }
  async function homeLoad(key) {
    if (homeLoading) return;
    homeLoading = true;
    if (!homeData) {
      main.className = 'home-main';
      main.innerHTML =
        '<section class="home-login home-loading"><span class="home-kicker">MAGNET · PLAN</span><h1>Se încarcă planul…</h1><div class="home-loading-track"><i></i></div><p>Preluăm vânzările și programul magazinelor.</p></section>';
    }
    try {
      const now = homeNow(),
        from = homeAdd(now.date, -56),
        to = homeAdd(now.date, -1),
        month = now.date.slice(0, 7);
      const goals = await homeApi({ action: 'goals' }, key); // alone and first, for the same reason
      const a = await Promise.all([
        homeApi({ from: now.date, to: now.date }, key),
        goals,
        homeApi({ action: 'daily', from, to }, key),
        homeApi({ action: 'schedule', month }, key),
        homeApi({ action: 'database', from, to }, key),
      ]);
      homeData = {
        live: a[0],
        goals: Object.fromEntries((a[1].goals || []).map((x) => [x.period, Number(x.amount)])),
        daily: a[2].days || [],
        schedule: a[3].schedule || [],
        hourly: a[4].transactions || [],
        updated: new Date(),
      };
      homeRender();
      homeStop();
      homeTimer = setInterval(() => {
        if (currentSection() === 'home' && !document.hidden) homeLoad(homeKey());
      }, 60000);
    } catch (e) {
      if (e.auth) {
        homeClearKey();
        homeData = null;
        homePin('Parolă incorectă sau sesiune expirată. Încearcă din nou.');
      } else {
        // The saved password is kept: with data on the screen it stays there, otherwise the page offers to try again.
        if (homeData) notify(e.message, { error: true });
        else {
          showError(main, e.message, () => homeLoad(key));
          homeBack();
        }
      }
    } finally {
      homeLoading = false;
    }
  }
  const homeBack = () =>
    main.insertAdjacentHTML(
      'afterbegin',
      '<a class="home-back" href="./echipa/"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>Înapoi la Control</a>'
    );
  function homeRender() {
    teamUser('Administrator', () => api.exitHome(), 'Vânzările de azi și planul lunii.');
    main.className = 'home-main';
    if (!homeData) {
      homePin();
      return;
    }
    const now = homeNow(),
      cards = ['MAGNET 1', 'MAGNET 2'].map((s) => homeStats(s, homeData, now)),
      today = cards.reduce((s, m) => s + m.todaySales, 0),
      goal = cards.reduce((s, m) => s + m.goal, 0),
      month = cards.reduce((s, m) => s + m.monthActual, 0),
      left = Math.max(0, goal - month),
      pct = goal ? Math.min(100, (month / goal) * 100) : 0,
      monthName = new Intl.DateTimeFormat('ro-MD', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(now.date.slice(0, 7) + '-15T12:00:00Z')
      ),
      updated = new Intl.DateTimeFormat('ro-MD', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Chisinau',
      }).format(homeData.updated);
    main.innerHTML =
      '<div class="home-dashboard"><div class="home-heading"><div><span class="home-kicker">' +
      esc(
        new Intl.DateTimeFormat('ro-MD', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
          new Date(now.date + 'T12:00:00Z')
        )
      ) +
      '</span><h1>Plan</h1></div><div class="home-head-actions"><span>Actualizat ' +
      updated +
      '</span><button type="button" id="home-refresh">↻</button></div></div><div class="home-stores">' +
      cards.map(homeStoreCard).join('') +
      '</div><section class="home-total"><header><h2>TOTAL MAGNET</h2><span>' +
      esc(monthName) +
      '</span></header><strong>' +
      homeMoney(today) +
      '</strong><div class="home-total-month"><div><span>PROGRES LUNAR</span><b>' +
      homeMoney(month) +
      ' <i>/ ' +
      (goal ? homeMoney(goal) : '—') +
      '</i></b></div><div class="home-track"><i style="--progress:' +
      pct.toFixed(1) +
      '%;display:block;height:100%;width:' +
      pct.toFixed(1) +
      '%;background:linear-gradient(90deg,#ffd400 0%,#caff43 100%);border-radius:99px"></i></div><div class="home-month-foot"><span>' +
      pct.toFixed(0) +
      '%</span><b>' +
      homeMoney(left) +
      ' rămași</b></div></div></section></div>';
    homeBack();
  }
  async function homeEnter(pin, remember) {
    // One request checks the password: the page's five parallel ones would count as five wrong tries and lock the login.
    await homeApi({ action: 'control' }, pin);
    homeSaveKey(pin, remember);
    homeData = null;
    await homeLoad(pin);
  }
  function homeClick() {
    const k = homeKey();
    if (k) homeLoad(k);
    else homePin();
  }

  const dashboardISO = (d) => {
    const x = new Date(d);
    return (
      x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0')
    );
  };
  const dashboardDate = (s) =>
    new Intl.DateTimeFormat('ro-MD', { day: '2-digit', month: 'short', year: 'numeric' }).format(
      new Date(s + 'T12:00:00')
    );
  let dashboardRequest = 0,
    dashboardRaw = { transactions: [] },
    dashboardView = 'overview';
  const dashboardMoney = (n) =>
    new Intl.NumberFormat('ro-MD', { style: 'currency', currency: 'MDL', maximumFractionDigits: 0 }).format(
      Number(n) || 0
    );
  const dashboardToday = () => dashboardISO(new Date());
  function dashboardFiltered() {
    const from = document.querySelector('#sales-from')?.value || '',
      to = document.querySelector('#sales-to')?.value || '',
      store = document.querySelector('#dash-store')?.value || 'all',
      employee = document.querySelector('#dash-employee')?.value || 'all',
      q = (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro');
    return (dashboardRaw.transactions || []).filter(
      (t) =>
        (!from || t.date >= from) &&
        (!to || t.date <= to) &&
        (store === 'all' || t.store === store) &&
        (employee === 'all' || t.employee === employee) &&
        (!q || (t.product || '').toLocaleLowerCase('ro').includes(q))
    );
  }
  function dashboardOptions(id, values, label) {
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
  let dashboardChartMode = 'day';
  // Same date range (and same store/employee/product filters) in past years, under the chart title.
  async function dashboardRangePastYears() {
    const el = document.querySelector('#range-past');
    if (!el) return;
    const from = document.querySelector('#sales-from')?.value,
      to = document.querySelector('#sales-to')?.value;
    if (!from || !to) return;
    const cur = dashboardFiltered().filter((t) => t.date >= from && t.date <= to),
      net = (list) => list.reduce((a, t) => a + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0),
      now = net(cur);
    el.innerHTML = '<span class="muted">Se compară cu anii trecuți…</span>';
    const store = document.querySelector('#dash-store')?.value || 'all',
      employee = document.querySelector('#dash-employee')?.value || 'all',
      q = (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro');
    let hist;
    try {
      hist = await dashboardLoadHistory();
    } catch (_) {
      if (document.querySelector('#sales-from')?.value === from && document.querySelector('#sales-to')?.value === to)
        el.textContent = '';
      return;
    }
    // Ignore stale async results when the user changes a filter while history is loading.
    if (
      document.querySelector('#sales-from')?.value !== from ||
      document.querySelector('#sales-to')?.value !== to ||
      (document.querySelector('#dash-store')?.value || 'all') !== store ||
      (document.querySelector('#dash-employee')?.value || 'all') !== employee ||
      (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro') !== q
    )
      return;
    const rows = (Array.isArray(hist) ? hist : hist.transactions || []).filter(
      (t) =>
        (store === 'all' || t.store === store) &&
        (employee === 'all' || t.employee === employee) &&
        (!q || (t.product || '').toLocaleLowerCase('ro').includes(q))
    );
    const shift = (d, k) => Number(d.slice(0, 4)) - k + d.slice(4),
      parts = [];
    for (const k of [1, 2]) {
      const f = shift(from, k),
        tt = shift(to, k);
      if (f < '2024-01-01') continue;
      const v = net(rows.filter((t) => t.date >= f && t.date <= tt));
      if (!v) continue;
      const d = ((now - v) / v) * 100;
      parts.push(
        '<span class="rp"><b>' +
          f.slice(0, 4) +
          ':</b> ' +
          dashboardMoney(v) +
          ' <em class="' +
          (d >= 0 ? 'up' : 'down') +
          '">' +
          (d >= 0 ? '▲' : '▼') +
          ' ' +
          Math.abs(d).toFixed(0) +
          '%</em></span>'
      );
    }
    const lbl = (d) =>
      Number(d.slice(8, 10)) +
      ' ' +
      ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'][Number(d.slice(5, 7)) - 1];
    el.innerHTML = parts.length
      ? '<span class="rp-label">Aceeași perioadă (' +
        lbl(from) +
        (from !== to ? ' – ' + lbl(to) : '') +
        '):</span> ' +
        parts.join('')
      : '<span class="muted">Fără date pentru aceeași perioadă în anii trecuți.</span>';
  }
  function dashboardChartMarkup(rows) {
    const modes = {
      day: 'Pe zile',
      week: 'Pe săptămâni',
      weekday: 'Zilele săptămânii',
      month: 'Pe luni',
      period: 'Perioadele lunii',
      hour: 'Pe ore',
    };
    const sums = new Map(),
      weekdays = ['Dum', 'Lun', 'Mar', 'Mie', 'Joi', 'Vin', 'Sâm'];
    for (const t of rows) {
      if (!t.date) continue;
      const d = new Date(t.date + 'T12:00:00');
      let key, label, tick;
      if (dashboardChartMode === 'weekday') {
        key = String(d.getDay());
        label = weekdays[d.getDay()];
      } else if (dashboardChartMode === 'month') {
        key = t.date.slice(0, 7);
        label = new Intl.DateTimeFormat('ro-MD', { month: 'short', year: '2-digit' }).format(d);
      } else if (dashboardChartMode === 'period') {
        const day = d.getDate(),
          bucket = Math.floor((day - 1) / 5);
        key = t.date.slice(0, 7) + '-' + bucket;
        const from = bucket * 5 + 1,
          to = Math.min(bucket * 5 + 5, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate());
        label = String(from).padStart(2, '0') + '–' + String(to).padStart(2, '0');
      } else if (dashboardChartMode === 'hour') {
        const hour = Number((t.time || '').slice(0, 2));
        if (!Number.isInteger(hour) || hour < 9 || hour > 19) continue;
        key = String(hour);
        label = String(hour).padStart(2, '0') + ':00';
      } else if (dashboardChartMode === 'week') {
        const monday = new Date(d);
        monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
        key = dashboardISO(monday);
        const sunday = new Date(monday);
        sunday.setDate(monday.getDate() + 6);
        label = dashboardISO(monday).slice(5) + ' – ' + dashboardISO(sunday).slice(5);
        tick = dashboardISO(monday).slice(8) + '.' + dashboardISO(monday).slice(5, 7);
      } else {
        key = t.date;
        label =
          d.getDate() +
          ' ' +
          ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'][d.getMonth()];
      }
      if (!sums.has(key)) sums.set(key, { label, tick: tick || label, value: 0 });
      sums.get(key).value += (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0);
    }
    let data = [...sums.entries()].map(([key, v]) => ({ key, ...v }));
    if (dashboardChartMode === 'weekday') data.sort((x, y) => Number(x.key) - Number(y.key));
    else if (dashboardChartMode === 'hour')
      data = Array.from({ length: 11 }, (_, i) => {
        const h = i + 9;
        return { key: String(h), label: String(h).padStart(2, '0') + ':00', value: sums.get(String(h))?.value || 0 };
      });
    else data.sort((x, y) => x.key.localeCompare(y.key));
    if (dashboardChartMode === 'day') data = data.slice(-31);
    if (dashboardChartMode === 'week') data = data.slice(-26);
    if (dashboardChartMode === 'month') data = data.slice(-24);
    // Phones get a narrower drawing so text stays readable without sideways scrolling.
    // Wide screens: drawn at its real size, as tall as the free space, so the whole tab fits on one screen.
    const narrow = window.innerWidth < 640,
      wide = window.innerWidth >= 1200,
      max = Math.max(1, ...data.map((x) => Math.max(0, x.value))),
      W = narrow
        ? 400
        : wide
          ? Math.max(900, document.querySelector('#dash-view-content')?.clientWidth - 34 || 0)
          : 900,
      H = narrow ? 250 : wide ? Math.min(560, Math.max(220, window.innerHeight - 622)) : 270,
      L = narrow ? 6 : 42,
      R = narrow ? 6 : 18,
      T = narrow ? 30 : 30,
      B = narrow ? 40 : 48,
      plotW = W - L - R,
      plotH = H - T - B,
      step = plotW / Math.max(1, data.length),
      bw = Math.min(narrow ? 64 : 80, step * 0.62),
      showValues = data.length <= (narrow ? 8 : 16),
      short = (v) =>
        Math.abs(v) >= 1000
          ? (Math.round(v / 100) / 10).toLocaleString('ro-MD') + 'k'
          : Math.round(v).toLocaleString('ro-MD'),
      every = Math.max(1, Math.ceil((Math.max(...data.map((x) => String(x.tick || x.label).length), 1) * 7.5) / step));
    const bestIdx = data.reduce((b, d, i) => (d.value > (data[b]?.value ?? -Infinity) ? i : b), 0),
      todayKey = dashboardToday();
    const bars = data
      .map((d, i) => {
        const h = Math.max(2, (Math.max(0, d.value) / max) * plotH),
          x = L + i * step + (step - bw) / 2,
          y = T + plotH - h;
        return (
          '<g class="analytics-bar' +
          (i === bestIdx && data.length > 1 ? ' is-best' : '') +
          (dashboardChartMode === 'day' && d.key === todayKey ? ' is-today' : '') +
          '"' +
          (dashboardChartMode === 'day' ? ' data-dashboard-day="' + d.key + '"' : '') +
          '><title>' +
          esc(d.label) +
          ': ' +
          dashboardMoney(d.value) +
          '</title><rect x="' +
          x.toFixed(1) +
          '" y="' +
          y.toFixed(1) +
          '" width="' +
          bw.toFixed(1) +
          '" height="' +
          h.toFixed(1) +
          '" rx="5" fill="url(#' +
          (i === bestIdx && data.length > 1 ? 'magnetChartBest' : 'magnetChartGradient') +
          ')"><animate attributeName="height" from="0" to="' +
          h.toFixed(1) +
          '" dur=".65s" fill="freeze"/><animate attributeName="y" from="' +
          (T + plotH).toFixed(1) +
          '" to="' +
          y.toFixed(1) +
          '" dur=".65s" fill="freeze"/></rect>' +
          (showValues
            ? '<text class="bar-value" x="' +
              (L + i * step + step / 2).toFixed(1) +
              '" y="' +
              (y - 7).toFixed(1) +
              '" text-anchor="middle">' +
              short(d.value) +
              '</text>'
            : '') +
          '<text x="' +
          (L + i * step + step / 2).toFixed(1) +
          '" y="' +
          (H - 14) +
          '" text-anchor="' +
          (step < 50 && i === data.length - 1 ? 'end' : step < 50 && i === 0 ? 'start' : 'middle') +
          '">' +
          ((data.length - 1 - i) % every === 0 ? esc(d.tick || d.label) : '') +
          '</text></g>'
        );
      })
      .join('');
    const note =
      dashboardChartMode === 'hour'
        ? 'Program de analiză: 09:00–19:00. Tranzacțiile în afara acestui interval nu intră în grafic.'
        : dashboardChartMode === 'period'
          ? 'Comparație între intervale de câte 5 zile din fiecare lună.'
          : 'Alege perioada de analiză folosind filtrele „De la” și „Până la”.';
    const unit = {
      day: 'pe zi',
      week: 'pe săptămână',
      weekday: 'pe zi a săptămânii',
      month: 'pe lună',
      period: 'pe interval',
      hour: 'pe oră',
    }[dashboardChartMode];
    const total = data.reduce((a, d) => a + d.value, 0),
      avg = data.length ? total / data.length : 0,
      best = data[bestIdx];
    const from = document.querySelector('#sales-from')?.value || '',
      to = document.querySelector('#sales-to')?.value || '',
      fmtRange = (d) =>
        Number(d.slice(8, 10)) +
        ' ' +
        ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'][Number(d.slice(5, 7)) - 1];
    const range =
      from && to ? esc(fmtRange(from) + (from !== to ? ' – ' + fmtRange(to) : '')) : modes[dashboardChartMode];
    return (
      '<section class="dashboard-panel analytics-panel"><header><div><span class="category-kicker">ANALIZĂ VÂNZĂRI</span><h2>' +
      range +
      '</h2><p class="trend-summary">' +
      (data.length
        ? 'Total <b>' +
          dashboardMoney(total) +
          '</b> · media ' +
          unit +
          ' <b>' +
          dashboardMoney(avg) +
          '</b>' +
          (data.length > 1 ? ' · cea mai bună: <b>' + esc(best.label) + '</b>, ' + dashboardMoney(best.value) : '')
        : '') +
      '</p><p class="range-past" id="range-past"></p><p class="analytics-note' +
      (dashboardChartMode === 'hour' || dashboardChartMode === 'period' ? '' : ' basic') +
      '">' +
      note +
      (dashboardChartMode === 'day' ? ' Atinge o bară ca să vezi ziua.' : '') +
      '</p></div><div class="analytics-switch">' +
      Object.entries(modes)
        .map(
          ([k, v]) =>
            '<button type="button" data-chart-mode="' +
            k +
            '" aria-pressed="' +
            (dashboardChartMode === k) +
            '">' +
            v +
            '</button>'
        )
        .join('') +
      '</div></header><div class="analytics-chart-wrap">' +
      (data.length
        ? '<svg class="analytics-chart overview-chart" viewBox="0 0 ' +
          W +
          ' ' +
          H +
          '" role="img" aria-label="Grafic vânzări ' +
          modes[dashboardChartMode] +
          '"><defs><linearGradient id="magnetChartGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22e6df"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient><linearGradient id="magnetChartBest" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe66b"/><stop offset="1" stop-color="#ffb800"/></linearGradient></defs>' +
          [0, 1, 2, 3]
            .map(
              (i) =>
                '<line x1="' +
                L +
                '" x2="' +
                (W - R) +
                '" y1="' +
                (T + (i * plotH) / 3) +
                '" y2="' +
                (T + (i * plotH) / 3) +
                '" stroke="#39445a" stroke-width="1"/>'
            )
            .join('') +
          bars +
          '</svg>'
        : '<p class="dashboard-empty">Nu există tranzacții pentru intervalul selectat.</p>') +
      '</div></section>'
    );
  }
  let dashboardGoals = null,
    dashboardGoalsError = '';
  async function dashboardGoalsRequest(body) {
    const key = homeKey() || '';
    const res = await request('https://magnet-sales-api.igdigori.workers.dev/?action=goals', {
      method: body ? 'POST' : 'GET',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Dashboard-Key': key },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Obiectivul nu a putut fi accesat în baza MAGNET.');
    dashboardGoals = Object.fromEntries((data.goals || []).map((g) => [g.period, Number(g.amount)]));
    dashboardGoalsError = '';
    return dashboardGoals;
  }
  async function dashboardLoadGoals() {
    try {
      await dashboardGoalsRequest();
    } catch (err) {
      dashboardGoalsError = err.message;
    }
    dashboardRenderPanels();
  }
  // Per-store goals ("<period>@<store>") add up to the total; the store filter picks one store.
  function dashboardGoalFor(ym) {
    if (!dashboardGoals) return Number(localStorage.getItem('magnet-monthly-goal') || 0);
    const g = dashboardGoals,
      one = (st) => g[ym + '@' + st] ?? g['default@' + st] ?? 0,
      stores = [
        ...new Set(
          Object.keys(g)
            .filter((k) => k.includes('@'))
            .map((k) => k.split('@')[1])
        ),
      ],
      sel = document.querySelector('#dash-store')?.value || 'all';
    if (sel !== 'all' && stores.length) return one(sel);
    if (stores.length) return stores.reduce((s, st) => s + one(st), 0);
    return g[ym] ?? g.default ?? 0;
  }
  let dashboardHistory = null,
    dashboardHistoryLoading = null;
  async function dashboardLoadHistory() {
    if (dashboardHistory) return dashboardHistory;
    if (dashboardHistoryLoading) return dashboardHistoryLoading;
    const key = homeKey() || '',
      to = dashboardToday();
    dashboardHistoryLoading = (async () => {
      const all = [];
      let cursor = '2024-01-01';
      while (cursor <= to) {
        const dt = new Date(cursor + 'T12:00:00');
        dt.setDate(dt.getDate() + 119);
        const end = [dashboardISO(dt), to].sort()[0];
        const res = await request(
          'https://magnet-sales-api.igdigori.workers.dev/?from=' + cursor + '&to=' + end + '&action=database',
          { headers: { Accept: 'application/json', 'X-Dashboard-Key': key } }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Eroare la citirea istoricului');
        all.push(...(data.transactions || []));
        const nx = new Date(end + 'T12:00:00');
        nx.setDate(nx.getDate() + 1);
        cursor = dashboardISO(nx);
      }
      dashboardHistory = all;
      return all;
    })();
    try {
      return await dashboardHistoryLoading;
    } finally {
      dashboardHistoryLoading = null;
    }
  }
  function dashboardForecastModel(rows) {
    const today = dashboardToday(),
      Y = Number(today.slice(0, 4)),
      curM = Number(today.slice(5, 7)),
      dayOfMonth = Number(today.slice(8, 10));
    const byYM = new Map();
    for (const t of rows) {
      if (!t.date) continue;
      const k = t.date.slice(0, 7);
      byYM.set(k, (byYM.get(k) || 0) + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0));
    }
    const pastYears = [...new Set([...byYM.keys()].map((k) => Number(k.slice(0, 4))))].filter((y) => y < Y).sort();
    const months = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1,
        mm = String(m).padStart(2, '0'),
        past = pastYears.filter((y) => byYM.has(y + '-' + mm)).map((y) => byYM.get(y + '-' + mm));
      return {
        m,
        label: new Intl.DateTimeFormat('ro-MD', { month: 'short' }).format(new Date(Y, i, 15)).replace('.', ''),
        avg: past.length ? past.reduce((s, v) => s + v, 0) / past.length : null,
        years: past.length,
        actual: byYM.get(Y + '-' + mm) ?? null,
      };
    });
    // Trend: how this year's closed months compare with the same months in past years.
    const closed = months.filter((x) => x.m < curM && x.avg && x.actual != null),
      sumA = closed.reduce((s, x) => s + x.actual, 0),
      sumAvg = closed.reduce((s, x) => s + x.avg, 0);
    const growth = sumAvg > 0 ? sumA / sumAvg : 1;
    const daysInMonth = new Date(Y, curM, 0).getDate();
    for (const x of months) {
      if (x.m < curM) {
        x.kind = 'real';
        x.value = x.actual || 0;
      } else if (x.m === curM) {
        const seasonal = x.avg ? x.avg * growth : null,
          pace = ((x.actual || 0) / Math.max(1, dayOfMonth - 1 || 1)) * daysInMonth;
        x.kind = 'current';
        x.value = Math.max(x.actual || 0, seasonal ?? pace);
        x.pace = pace;
      } else {
        x.kind = 'forecast';
        x.value = x.avg ? x.avg * growth : 0;
      }
      x.diff = x.avg ? ((x.value - x.avg) / x.avg) * 100 : null;
    }
    const pastTotals = pastYears.map((y) => ({
      y,
      total: months.reduce((s, x) => s + (byYM.get(y + '-' + String(x.m).padStart(2, '0')) || 0), 0),
      full: Array.from({ length: 12 }, (_, i) => byYM.has(y + '-' + String(i + 1).padStart(2, '0'))).every(Boolean),
    }));
    const avgYear = months.reduce((s, x) => s + (x.avg || 0), 0),
      total = months.reduce((s, x) => s + x.value, 0),
      ytd = months.filter((x) => x.m <= curM).reduce((s, x) => s + (x.actual || 0), 0);
    return { Y, curM, dayOfMonth, months, growth, pastYears, pastTotals, avgYear, total, ytd };
  }
  function dashboardForecastMarkup(f) {
    const pct = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(0) + '%');
    const yearsLabel = f.pastYears.length ? f.pastYears.join('–') : '—';
    if (!f.pastYears.length)
      return '<div class="dashboard-empty">Pentru prognoză e nevoie de cel puțin un an anterior în baza de date.</div>';
    const W = 900,
      H = 300,
      L = 56,
      R = 12,
      T = 16,
      B = 40,
      plotW = W - L - R,
      plotH = H - T - B,
      step = plotW / 12,
      bw = Math.min(26, step * 0.34);
    const max = Math.max(1, ...f.months.flatMap((x) => [x.avg || 0, x.value || 0])) * 1.08;
    const y = (v) => T + plotH - (Math.max(0, v) / max) * plotH;
    const grid = [0, 0.25, 0.5, 0.75, 1]
      .map((p) => {
        const v = max * p,
          yy = y(v);
        return (
          '<line x1="' +
          L +
          '" x2="' +
          (W - R) +
          '" y1="' +
          yy.toFixed(1) +
          '" y2="' +
          yy.toFixed(1) +
          '" stroke="#39445a" stroke-width="1"/><text x="' +
          (L - 8) +
          '" y="' +
          (yy + 4).toFixed(1) +
          '" text-anchor="end">' +
          (v >= 1000 ? Math.round(v / 1000) + 'k' : Math.round(v)) +
          '</text>'
        );
      })
      .join('');
    const bars = f.months
      .map((x, i) => {
        const cx = L + i * step + step / 2,
          ax = cx - bw - 2,
          bx = cx + 2,
          col = x.kind === 'real' ? 'url(#fcReal)' : x.kind === 'current' ? 'url(#fcCurrent)' : 'url(#fcForecast)';
        const avgBar = x.avg
          ? '<rect x="' +
            ax.toFixed(1) +
            '" y="' +
            y(x.avg).toFixed(1) +
            '" width="' +
            bw.toFixed(1) +
            '" height="' +
            (T + plotH - y(x.avg)).toFixed(1) +
            '" rx="4" fill="#4b5568"><title>Media ' +
            yearsLabel +
            ': ' +
            dashboardMoney(x.avg) +
            '</title></rect>'
          : '';
        const curActual =
          x.kind === 'current' && x.actual
            ? '<rect x="' +
              bx.toFixed(1) +
              '" y="' +
              y(x.actual).toFixed(1) +
              '" width="' +
              bw.toFixed(1) +
              '" height="' +
              (T + plotH - y(x.actual)).toFixed(1) +
              '" rx="4" fill="#22e6df"><title>Realizat până azi: ' +
              dashboardMoney(x.actual) +
              '</title></rect>'
            : '';
        const main =
          '<rect x="' +
          bx.toFixed(1) +
          '" y="' +
          y(x.value).toFixed(1) +
          '" width="' +
          bw.toFixed(1) +
          '" height="' +
          (T + plotH - y(x.value)).toFixed(1) +
          '" rx="4" fill="' +
          col +
          '"' +
          (x.kind !== 'real' ? ' stroke="#ffd60a" stroke-width="1.2" stroke-dasharray="4 3"' : '') +
          '><title>' +
          (x.kind === 'real' ? 'Realizat' : x.kind === 'current' ? 'Prognoză luna curentă' : 'Prognoză') +
          ': ' +
          dashboardMoney(x.value) +
          '</title></rect>';
        return (
          '<g>' +
          avgBar +
          main +
          curActual +
          '<text x="' +
          cx.toFixed(1) +
          '" y="' +
          (H - 14) +
          '" text-anchor="middle">' +
          esc(x.label) +
          '</text></g>'
        );
      })
      .join('');
    const svg =
      '<svg class="analytics-chart" viewBox="0 0 ' +
      W +
      ' ' +
      H +
      '" role="img" aria-label="Prognoză ' +
      f.Y +
      ' pe luni față de media anilor ' +
      yearsLabel +
      '"><defs><linearGradient id="fcReal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22e6df"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient><linearGradient id="fcForecast" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd60a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd60a" stop-opacity=".12"/></linearGradient><linearGradient id="fcCurrent" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd60a" stop-opacity=".35"/><stop offset="1" stop-color="#ffd60a" stop-opacity=".08"/></linearGradient></defs>' +
      grid +
      bars +
      '</svg>';
    const legend =
      '<div class="forecast-legend"><span><i style="background:#4b5568"></i>Media ' +
      yearsLabel +
      '</span><span><i style="background:linear-gradient(#22e6df,#8b5cf6)"></i>' +
      f.Y +
      ' realizat</span><span><i class="dashed"></i>' +
      f.Y +
      ' prognoză</span></div>';
    const growthPct = (f.growth - 1) * 100;
    const cards = [
      [
        'Total ' + f.Y + ' estimat',
        dashboardMoney(f.total),
        'realizat ' + dashboardMoney(f.ytd) + ' + prognoză pentru restul anului',
      ],
      ['Media unui an (' + yearsLabel + ')', dashboardMoney(f.avgYear), 'suma mediilor lunare din anii trecuți'],
      [
        f.Y + ' față de medie',
        pct(f.avgYear ? ((f.total - f.avgYear) / f.avgYear) * 100 : null),
        'diferența estimată pe tot anul',
      ],
      ['Ritm ' + f.Y, pct(growthPct), 'lunile încheiate din ' + f.Y + ' față de aceleași luni din anii trecuți'],
    ]
      .map(
        (c) =>
          '<article class="dashboard-kpi"><small>' +
          c[0] +
          '</small><strong>' +
          c[1] +
          '</strong><span>' +
          c[2] +
          '</span></article>'
      )
      .join('');
    const rowsHtml = f.months
      .map(
        (x) =>
          '<tr' +
          (x.kind === 'current' ? ' class="forecast-current"' : '') +
          '><td>' +
          esc(x.label) +
          '</td><td>' +
          (x.avg ? dashboardMoney(x.avg) : '—') +
          '</td><td>' +
          (x.kind === 'real'
            ? dashboardMoney(x.value)
            : x.kind === 'current'
              ? dashboardMoney(x.actual || 0) + ' <small>până azi</small>'
              : '—') +
          '</td><td>' +
          (x.kind === 'real' ? '—' : dashboardMoney(x.value)) +
          '</td><td class="' +
          (x.diff == null ? '' : x.diff >= 0 ? 'forecast-up' : 'forecast-down') +
          '">' +
          pct(x.diff) +
          '</td></tr>'
      )
      .join('');
    const years = f.pastTotals
      .map(
        (t) =>
          '<span>' +
          t.y +
          ': <b>' +
          dashboardMoney(t.total) +
          '</b>' +
          (t.full ? '' : ' <small>(an incomplet)</small>') +
          '</span>'
      )
      .join('');
    return (
      '<section class="dashboard-panel analytics-panel"><header><div><span class="category-kicker">PROGNOZĂ ' +
      f.Y +
      '</span><h2>Pe luni, față de media anilor trecuți</h2><p>Gri: media aceleiași luni din ' +
      yearsLabel +
      '. Lunile viitoare = media lunii × ritmul de anul acesta (' +
      pct(growthPct) +
      ').</p></div></header>' +
      legend +
      '<div class="analytics-chart-wrap">' +
      svg +
      '</div><div class="forecast-years">' +
      years +
      '</div></section><div class="dashboard-summary forecast-kpis">' +
      cards +
      '</div><section class="dashboard-panel"><div class="dashboard-table-wrap"><table class="dashboard-table"><thead><tr><th>Luna</th><th>Media ' +
      yearsLabel +
      '</th><th>Realizat ' +
      f.Y +
      '</th><th>Prognoză ' +
      f.Y +
      '</th><th>Față de medie</th></tr></thead><tbody>' +
      rowsHtml +
      '</tbody></table></div><p class="dashboard-footnote">Prognoza este o estimare statistică, nu vânzări realizate. Filtrele Magazin, Angajat și Produs se aplică; intervalul „De la / Până la” nu, pentru că prognoza folosește tot istoricul.</p></section>'
    );
  }
  let dashboardTopType = 'month',
    dashboardTopOffset = 0;
  function dashboardTopRange(type, offset, today) {
    if (type === 'day') {
      const x = new Date(today + 'T12:00:00');
      x.setDate(x.getDate() + offset);
      const d = dashboardISO(x);
      return {
        from: d,
        to: d,
        label:
          offset === 0
            ? 'Azi'
            : offset === -1
              ? 'Ieri'
              : new Intl.DateTimeFormat('ro-MD', { weekday: 'long', day: 'numeric', month: 'long' }).format(x),
      };
    }
    const d = new Date(today + 'T12:00:00'),
      iso = (x) => dashboardISO(x);
    if (type === 'week') {
      const mon = new Date(d);
      mon.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
      const sun = new Date(mon);
      sun.setDate(mon.getDate() + 6);
      return {
        from: iso(mon),
        to: iso(sun),
        label:
          'Săptămâna ' +
          (() => {
            const t = new Date(Date.UTC(mon.getFullYear(), mon.getMonth(), mon.getDate() + 3));
            const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
            return 1 + Math.round(((t - y0) / 864e5 - 3 + ((y0.getUTCDay() + 6) % 7)) / 7);
          })(),
      };
    }
    let y = d.getFullYear(),
      m = d.getMonth(),
      len = 1,
      name;
    if (type === 'season') {
      len = 3;
      const sm = m === 11 ? 11 : m < 2 ? -1 : m - ((m - 2) % 3);
      m = sm;
    }
    if (type === 'year') {
      len = 12;
      m = 0;
    }
    const start = new Date(y, m + offset * len, 1, 12),
      end = new Date(start.getFullYear(), start.getMonth() + len, 0, 12);
    if (type === 'month') name = new Intl.DateTimeFormat('ro-MD', { month: 'long', year: 'numeric' }).format(start);
    else if (type === 'season') {
      const sIdx = Math.floor(((start.getMonth() + 1) % 12) / 3);
      name =
        ['Iarna', 'Primăvara', 'Vara', 'Toamna'][sIdx] +
        ' ' +
        (sIdx === 0 ? start.getFullYear() + '–' + (start.getFullYear() + 1) : start.getFullYear());
    } else name = 'Anul ' + start.getFullYear();
    return { from: iso(start), to: iso(end), label: name.charAt(0).toUpperCase() + name.slice(1) };
  }
  // Discount cards and prepaid SIM numbers are not goods: keep them out of product counts and rankings.
  const dashboardIsNonProduct = (name) =>
    /card de reducere|^nr (orange|moldcell|unite)/i.test(String(name || '').trim());
  function dashboardTopList(rows, from, to) {
    const map = new Map();
    for (const t of rows) {
      if (!t.date || t.date < from || t.date > to || dashboardIsNonProduct(t.product)) continue;
      const n = t.product || 'Necunoscut',
        v = map.get(n) || { name: n, qty: 0, net: 0 };
      const sign = t.type === 'return' ? -1 : 1;
      v.qty += sign * Math.abs(Number(t.quantity) || 0);
      v.net += sign * Math.abs(Number(t.price) || 0);
      map.set(n, v);
    }
    return [...map.values()]
      .filter((v) => v.qty > 0)
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ro'));
  }
  const DASH_CATEGORIES = [
    ['Pelicule', /pelicul|hidrogel|folie/i],
    ['Sticle de protecție', /sticl/i],
    ['Huse', /\bhus|carcas/i],
    ['Cabluri', /cablu|cable/i],
    ['Încărcătoare', /înc[ăa]rc|incarc|adaptor|charger/i],
    ['Suporturi auto', /suport|holder/i],
    ['Căști', /c[ăa][șs]ti|airpods|headset/i],
    ['AUX', /\baux\b/i],
  ];
  function dashboardCategoryOf(name) {
    return (DASH_CATEGORIES.find(([, re]) => re.test(name)) || ['Altele'])[0];
  }
  function dashboardByCategory(list) {
    const m = new Map();
    for (const v of list) {
      const c = dashboardCategoryOf(v.name),
        o = m.get(c) || { name: c, qty: 0, net: 0 };
      o.qty += v.qty;
      o.net += v.net;
      m.set(c, o);
    }
    return m;
  }
  function dashboardTopMarkup(rows) {
    const today = dashboardToday(),
      r = dashboardTopRange(dashboardTopType, dashboardTopOffset, today);
    // A running period is compared with the same days last year, not with the whole period.
    const curTo = r.to > today ? today : r.to,
      prevYear = {
        from: Number(r.from.slice(0, 4)) - 1 + r.from.slice(4),
        to: Number(curTo.slice(0, 4)) - 1 + curTo.slice(4),
      };
    const list = dashboardTopList(rows, r.from, r.to),
      top = list.slice(0, 5),
      lastList = dashboardTopList(rows, prevYear.from, prevYear.to);
    const totalQty = list.reduce((s, v) => s + v.qty, 0),
      totalNet = list.reduce((s, v) => s + v.net, 0),
      maxQty = Math.max(1, ...top.map((v) => v.qty));
    const types = [
      ['day', 'Zi'],
      ['week', 'Săptămână'],
      ['month', 'Lună'],
      ['season', 'Sezon'],
      ['year', 'An'],
    ];
    const share = (v) => (totalQty ? (v.qty / totalQty) * 100 : 0),
      fmtShare = (p) => p.toLocaleString('ro-MD', { maximumFractionDigits: p < 10 ? 1 : 0 }) + '%';
    const rowsHtml = top.length
      ? top
          .map((v, i) => {
            const li = lastList.findIndex((x) => x.name === v.name),
              pos = 1 + list.filter((x) => x.qty > v.qty).length;
            return (
              '<li class="t5-row"><span class="t5-rank r' +
              pos +
              '">' +
              pos +
              '</span><div class="t5-body"><div class="t5-line"><span class="t5-name" title="' +
              esc(v.name) +
              '">' +
              esc(v.name) +
              '</span><b>' +
              v.qty.toLocaleString('ro-MD') +
              ' buc</b></div><div class="t5-bar"><i style="width:' +
              ((v.qty / maxQty) * 100).toFixed(1) +
              '%"></i></div><div class="t5-meta">' +
              dashboardMoney(v.net) +
              ' · ' +
              fmtShare(share(v)) +
              ' din bucăți' +
              (li >= 0 ? ' · anul trecut locul ' + (li + 1) : '') +
              '</div></div></li>'
            );
          })
          .join('')
      : '<div class="dashboard-empty">Nu există vânzări în această perioadă.</div>';
    const cats = [...dashboardByCategory(list).values()].sort((a, b) => b.net - a.net),
      prevCats = dashboardByCategory(lastList),
      catMax = Math.max(1, ...cats.map((c) => c.net));
    const catHtml = cats.length
      ? cats
          .map((c) => {
            const p = prevCats.get(c.name),
              d = p && p.net > 0 ? ((c.net - p.net) / p.net) * 100 : null;
            return (
              '<li class="t5-cat"><div class="t5-line"><span class="t5-name">' +
              esc(c.name) +
              '</span><b>' +
              dashboardMoney(c.net) +
              '</b></div><div class="t5-bar"><i style="width:' +
              ((Math.max(0, c.net) / catMax) * 100).toFixed(1) +
              '%"></i></div><div class="t5-meta">' +
              c.qty.toLocaleString('ro-MD') +
              ' buc' +
              (d == null
                ? ' · fără date anul trecut'
                : ' · <b class="' +
                  (d >= 0 ? 'forecast-up' : 'forecast-down') +
                  '">' +
                  (d >= 0 ? '+' : '') +
                  d.toFixed(0) +
                  '%</b> față de anul trecut (' +
                  dashboardMoney(p.net) +
                  ')') +
              '</div></li>'
            );
          })
          .join('')
      : '';
    return (
      '<section class="dashboard-panel top5-panel"><header class="t5-head"><div><span class="category-kicker">TOP 5 PRODUSE</span><p><b class="t5-dates">' +
      esc(r.label) +
      ' · ' +
      (r.from === curTo
        ? r.from.split('-').reverse().join('.')
        : r.from.split('-').reverse().join('.').slice(0, 5) + ' – ' + curTo.split('-').reverse().join('.')) +
      (curTo < r.to ? ' (până azi)' : '') +
      '</b><br>' +
      totalQty.toLocaleString('ro-MD') +
      ' buc vândute · ' +
      dashboardMoney(totalNet) +
      ' · ' +
      list.length +
      ' produse diferite</p></div><div class="t5-controls"><div class="analytics-switch">' +
      types
        .map(
          ([k, l]) =>
            '<button type="button" data-top-type="' +
            k +
            '" aria-pressed="' +
            (dashboardTopType === k) +
            '">' +
            l +
            '</button>'
        )
        .join('') +
      '</div><div class="t5-nav"><button type="button" data-top-step="-1" aria-label="Perioada anterioară">‹ Înapoi</button><button type="button" data-top-step="0"' +
      (dashboardTopOffset === 0 ? ' disabled' : '') +
      '>Acum</button><button type="button" data-top-step="1" aria-label="Perioada următoare"' +
      (dashboardTopOffset >= 0 ? ' disabled' : '') +
      '>Înainte ›</button></div></div></header><ol class="t5-list">' +
      rowsHtml +
      '</ol>' +
      (catHtml
        ? '<h3 class="t5-sub">Pe categorii <span>față de ' +
          (curTo < r.to
            ? 'aceleași zile (' +
              prevYear.from.slice(8, 10) +
              '.' +
              prevYear.from.slice(5, 7) +
              '–' +
              prevYear.to.slice(8, 10) +
              '.' +
              prevYear.to.slice(5, 7) +
              '.' +
              prevYear.to.slice(0, 4) +
              ')'
            : 'aceeași perioadă de anul trecut') +
          '</span></h3><ol class="t5-list">' +
          catHtml +
          '</ol>'
        : '') +
      '</section>'
    );
  }
  async function dashboardRenderTop(slot) {
    slot.innerHTML = '<div class="dashboard-empty">Se încarcă istoricul pentru top produse…</div>';
    try {
      const all = await dashboardLoadHistory();
      if (!slot.isConnected) return;
      const store = document.querySelector('#dash-store')?.value || 'all',
        employee = document.querySelector('#dash-employee')?.value || 'all';
      slot.innerHTML = dashboardTopMarkup(
        all.filter((t) => (store === 'all' || t.store === store) && (employee === 'all' || t.employee === employee))
      );
    } catch (err) {
      slot.innerHTML = '<div class="dashboard-empty">' + esc(err.message) + '</div>';
    }
  }
  let dashboardCompareMonth = null;
  function dashboardTodayInPastYears(rows, stats, m) {
    const today = dashboardToday(),
      Y = Number(today.slice(0, 4)),
      day = Number(today.slice(8, 10));
    if (Number(today.slice(5, 7)) !== m || !stats.length) return '';
    const net = (d) =>
      rows
        .filter((t) => t.date === d)
        .reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0);
    const iso = (d) => {
      const x = new Date(d + 'T12:00:00Z'),
        wd = x.getUTCDay() || 7;
      x.setUTCDate(x.getUTCDate() + 4 - wd);
      const y = x.getUTCFullYear();
      return { y, w: Math.ceil(((x - Date.UTC(y, 0, 1, 12)) / 864e5 + 1) / 7), wd };
    };
    const fromIso = (y, w, wd) => {
      const j = new Date(Date.UTC(y, 0, 4, 12));
      j.setUTCDate(j.getUTCDate() - ((j.getUTCDay() || 7) - 1) + (w - 1) * 7 + wd - 1);
      const r = j.toISOString().slice(0, 10);
      return iso(r).w === w ? r : null;
    };
    const t = iso(today),
      dn = (d) =>
        new Intl.DateTimeFormat('ro-MD', { weekday: 'short', timeZone: 'UTC' })
          .format(new Date(d + 'T12:00:00Z'))
          .replace('.', '');
    const mm = String(m).padStart(2, '0'),
      dd = String(day).padStart(2, '0');
    const label = new Intl.DateTimeFormat('ro-MD', { day: 'numeric', month: 'long' }).format(
        new Date(today + 'T12:00:00')
      ),
      rangeLabel =
        '1–' +
        day +
        ' ' +
        new Intl.DateTimeFormat('ro-MD', { month: 'short' }).format(new Date(today + 'T12:00:00')).replace('.', '');
    const body = stats
      .map((s) => {
        const sameDate = s.y + '-' + mm + '-' + dd;
        const wdDate = s.y === Y ? today : fromIso(s.y, t.w, t.wd),
          cur = s.y === Y;
        const toDay = s.cum[Math.min(day, s.cum.length) - 1] || 0;
        return (
          '<tr' +
          (cur ? ' class="forecast-current"' : '') +
          '><td data-label="An"><b>' +
          s.y +
          '</b></td><td data-label="' +
          label +
          '">' +
          dashboardMoney(net(sameDate)) +
          ' <small>' +
          dn(sameDate) +
          (cur ? ' · până acum' : '') +
          '</small></td><td data-label="Aceeași zi din săpt. ' +
          t.w +
          '">' +
          (wdDate
            ? dashboardMoney(net(wdDate)) +
              ' <small>' +
              dn(wdDate) +
              ' ' +
              wdDate.slice(8, 10) +
              '.' +
              wdDate.slice(5, 7) +
              '</small>'
            : '—') +
          '</td><td data-label="' +
          rangeLabel +
          '">' +
          dashboardMoney(toDay) +
          '</td><td data-label="Toată luna">' +
          (cur ? '<small>în curs</small>' : dashboardMoney(s.net)) +
          '</td></tr>'
        );
      })
      .join('');
    return (
      '<div class="dashboard-table-wrap today-past"><table class="dashboard-table"><thead><tr><th>An</th><th>' +
      label +
      '</th><th>Aceeași zi din săpt. ' +
      t.w +
      '</th><th>' +
      rangeLabel +
      '</th><th>Toată luna</th></tr></thead><tbody>' +
      body +
      '</tbody></table></div>'
    );
  }
  function dashboardMonthCompareMarkup(rows, f) {
    const m = dashboardCompareMonth || f.curM,
      mm = String(m).padStart(2, '0'),
      today = dashboardToday();
    const years = [...new Set(rows.map((t) => Number((t.date || '').slice(0, 4))).filter(Boolean))].sort();
    const stats = years
      .map((y) => {
        const r = rows.filter((t) => (t.date || '').startsWith(y + '-' + mm)),
          sales = r.filter((t) => t.type !== 'return');
        const net = r.reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0),
          receipts = new Set(sales.map((t) => t.receipt)).size,
          items = sales.reduce((s, t) => s + Number(t.quantity || 0), 0);
        const days = new Date(y, m, 0).getDate(),
          partial = today.startsWith(y + '-' + mm);
        const daily = Array.from({ length: days }, (_, i) =>
          r
            .filter((t) => Number(t.date.slice(8, 10)) === i + 1)
            .reduce((s, t) => s + (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0), 0)
        );
        let c = 0;
        const cum = daily.map((v) => (c += v));
        return {
          y,
          net,
          receipts,
          items,
          avg: receipts ? sales.reduce((s, t) => s + Math.abs(Number(t.price) || 0), 0) / receipts : 0,
          partial,
          cum,
          days,
          has: r.length > 0,
        };
      })
      .filter((x) => x.has);
    const colors = ['#64748b', '#8b5cf6', '#22e6df', '#ffd60a'];
    const opts = Array.from(
      { length: 12 },
      (_, i) =>
        '<option value="' +
        (i + 1) +
        '"' +
        (i + 1 === m ? ' selected' : '') +
        '>' +
        new Intl.DateTimeFormat('ro-MD', { month: 'long' }).format(new Date(2024, i, 15)) +
        '</option>'
    ).join('');
    if (!stats.length)
      return (
        '<section class="dashboard-panel"><header><div><span class="category-kicker">COMPARĂ O LUNĂ</span><h2>Aceeași lună în fiecare an</h2></div><label class="forecast-month">Luna<select id="dash-compare-month">' +
        opts +
        '</select></label></header><div class="dashboard-empty">Nu există vânzări pentru luna aleasă.</div></section>'
      );
    const W = 900,
      H = 250,
      L = 56,
      R = 12,
      T = 14,
      B = 30,
      plotW = W - L - R,
      plotH = H - T - B,
      max = Math.max(1, ...stats.flatMap((s) => s.cum)) * 1.06,
      x = (d) => L + ((d - 1) / 30) * plotW,
      y = (v) => T + plotH - (Math.max(0, v) / max) * plotH;
    const grid =
      [0, 0.5, 1]
        .map(
          (p) =>
            '<line x1="' +
            L +
            '" x2="' +
            (W - R) +
            '" y1="' +
            y(max * p).toFixed(1) +
            '" y2="' +
            y(max * p).toFixed(1) +
            '" stroke="#39445a"/><text x="' +
            (L - 8) +
            '" y="' +
            (y(max * p) + 4).toFixed(1) +
            '" text-anchor="end">' +
            Math.round((max * p) / 1000) +
            'k</text>'
        )
        .join('') +
      [1, 5, 10, 15, 20, 25, 31]
        .map((d) => '<text x="' + x(d).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + d + '</text>')
        .join('');
    const lines = stats
      .map((s, i) => {
        const upto = s.partial ? Number(today.slice(8, 10)) : s.days,
          pts = s.cum
            .slice(0, upto)
            .map((v, d) => x(d + 1).toFixed(1) + ',' + y(v).toFixed(1))
            .join(' ');
        return (
          '<polyline points="' +
          pts +
          '" fill="none" stroke="' +
          colors[(colors.length - stats.length + i) % colors.length] +
          '" stroke-width="' +
          (i === stats.length - 1 ? 3 : 2) +
          '" stroke-linejoin="round"><title>' +
          s.y +
          ': ' +
          dashboardMoney(s.net) +
          '</title></polyline>'
        );
      })
      .join('');
    const base = stats.length > 1 ? stats[stats.length - 2] : null;
    const cards = stats
      .map((s, i) => {
        const prev = stats[i - 1],
          upto = s.partial ? Number(today.slice(8, 10)) : null,
          prevNet = prev ? (upto ? prev.cum[Math.min(upto, prev.cum.length) - 1] || 0 : prev.net) : 0,
          d = prev && prevNet ? ((s.net - prevNet) / prevNet) * 100 : null;
        return (
          '<article class="dashboard-kpi forecast-year-card" style="--year-color:' +
          colors[(colors.length - stats.length + i) % colors.length] +
          '"><small>' +
          s.y +
          (s.partial ? ' · până azi' : '') +
          '</small><strong>' +
          dashboardMoney(s.net) +
          '</strong><span>' +
          s.receipts.toLocaleString('ro-MD') +
          ' bonuri · ' +
          s.items.toLocaleString('ro-MD') +
          ' buc · bon mediu ' +
          dashboardMoney(s.avg) +
          (d == null
            ? ''
            : ' · <b class="' +
              (d >= 0 ? 'forecast-up' : 'forecast-down') +
              '">' +
              (d >= 0 ? '+' : '') +
              d.toFixed(0) +
              '% față de ' +
              prev.y +
              (upto ? ' (aceleași ' + upto + ' zile: ' + dashboardMoney(prevNet) + ')' : '') +
              '</b>') +
          '</span></article>'
        );
      })
      .join('');
    return (
      '<section class="dashboard-panel analytics-panel"><header><div><span class="category-kicker">COMPARĂ O LUNĂ</span><h2>' +
      new Intl.DateTimeFormat('ro-MD', { month: 'long' }).format(new Date(2024, m - 1, 15)) +
      ' în fiecare an</h2><p>Vânzări nete cumulate pe zilele lunii. Linia groasă e anul cel mai recent.</p></div><label class="forecast-month">Luna<select id="dash-compare-month">' +
      opts +
      '</select></label></header><div class="forecast-legend">' +
      stats
        .map(
          (s, i) =>
            '<span><i style="background:' +
            colors[(colors.length - stats.length + i) % colors.length] +
            '"></i>' +
            s.y +
            '</span>'
        )
        .join('') +
      '</div><div class="analytics-chart-wrap"><svg class="analytics-chart" viewBox="0 0 ' +
      W +
      ' ' +
      H +
      '" role="img" aria-label="Comparație pe ani pentru luna aleasă">' +
      grid +
      lines +
      '</svg></div>' +
      dashboardTodayInPastYears(rows, stats, m) +
      '<div class="dashboard-summary forecast-kpis">' +
      cards +
      '</div></section>'
    );
  }
  // Forecast per store; the shop total is the sum. A store without past-year
  // history (opened this year) uses its own average day of the last 8 weeks.
  function dashboardStoreForecast(rows, storeName) {
    const sr = rows.filter((t) => t.store === storeName),
      model = dashboardForecastModel(sr);
    if (model.pastYears.length)
      return {
        store: storeName,
        kind: 'history',
        growth: model.growth,
        months: model.months.map((x) => x.value),
        ytd: model.ytd,
        total: model.total,
        model,
      };
    const today = dashboardToday(),
      Y = Number(today.slice(0, 4)),
      curM = Number(today.slice(5, 7)),
      dom = Number(today.slice(8, 10));
    const net = (t) => (t.type === 'return' ? -1 : 1) * Math.abs(Number(t.price) || 0),
      from = (() => {
        const d = new Date(today + 'T12:00:00');
        d.setDate(d.getDate() - 56);
        return dashboardISO(d);
      })();
    const first = sr.reduce((m, t) => (t.date < m ? t.date : m), today),
      recent = sr.filter((t) => t.date >= from && t.date < today),
      span = Math.max(1, Math.round((Date.parse(today) - Date.parse(first > from ? first : from)) / 864e5));
    const avgDay = recent.reduce((s, t) => s + net(t), 0) / span,
      byM = new Map();
    for (const t of sr)
      if (t.date.startsWith(String(Y)))
        byM.set(Number(t.date.slice(5, 7)), (byM.get(Number(t.date.slice(5, 7))) || 0) + net(t));
    const months = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1,
        dim = new Date(Y, m, 0).getDate();
      if (m < curM) return byM.get(m) || 0;
      if (m === curM) return (byM.get(m) || 0) + avgDay * (dim - dom);
      return avgDay * dim;
    });
    return {
      store: storeName,
      kind: 'recent',
      avgDay,
      first,
      months,
      ytd: [...byM.values()].reduce((a, b) => a + b, 0),
      total: months.reduce((a, b) => a + b, 0),
    };
  }
  function dashboardStoreForecastMarkup(parts, model) {
    const curM = model.curM,
      sum = (f) => parts.reduce((s, p) => s + f(p), 0),
      pct = (v) => (v >= 0 ? '+' : '') + v.toFixed(0) + '%';
    const monthName = new Intl.DateTimeFormat('ro-MD', { month: 'long' }).format(new Date(model.Y, curM - 1, 15));
    const rowsHtml = parts
      .map(
        (p) =>
          '<tr><td><b>' +
          esc(p.store) +
          '</b><br><small>' +
          (p.kind === 'history'
            ? 'ritm ' + pct((p.growth - 1) * 100) + ' față de anii trecuți'
            : 'deschis din ' +
              p.first.split('-').reverse().join('.') +
              ' · media lui pe zi ' +
              dashboardMoney(p.avgDay)) +
          '</small></td><td data-label="Estimat ' +
          esc(monthName) +
          '">' +
          dashboardMoney(p.months[curM - 1]) +
          '</td><td data-label="Realizat ' +
          model.Y +
          '">' +
          dashboardMoney(p.ytd) +
          '</td><td data-label="Estimat ' +
          model.Y +
          '"><b>' +
          dashboardMoney(p.total) +
          '</b></td></tr>'
      )
      .join('');
    return (
      '<section class="dashboard-panel"><header><div><span class="category-kicker">PROGNOZĂ PE MAGAZINE · ' +
      model.Y +
      '</span><h2>MAGNET 1 + MAGNET 2 = total</h2><p>Fiecare magazin e estimat separat; totalul de mai jos și graficul sunt suma lor.</p></div></header><div class="dashboard-table-wrap"><table class="dashboard-table store-forecast"><thead><tr><th>Magazin</th><th>Estimat ' +
      esc(monthName) +
      '</th><th>Realizat ' +
      model.Y +
      '</th><th>Estimat ' +
      model.Y +
      '</th></tr></thead><tbody>' +
      rowsHtml +
      '<tr class="forecast-current"><td><b>Total</b></td><td data-label="Estimat ' +
      esc(monthName) +
      '"><b>' +
      dashboardMoney(sum((p) => p.months[curM - 1])) +
      '</b></td><td data-label="Realizat ' +
      model.Y +
      '"><b>' +
      dashboardMoney(sum((p) => p.ytd)) +
      '</b></td><td data-label="Estimat ' +
      model.Y +
      '"><b>' +
      dashboardMoney(sum((p) => p.total)) +
      '</b></td></tr></tbody></table></div></section>'
    );
  }
  async function dashboardRenderForecast(out) {
    out.innerHTML = '<div class="dashboard-empty">Se încarcă istoricul complet din baza MAGNET…</div>';
    try {
      const all = await dashboardLoadHistory();
      if (dashboardView !== 'forecast') return;
      const store = document.querySelector('#dash-store')?.value || 'all',
        employee = document.querySelector('#dash-employee')?.value || 'all',
        q = (document.querySelector('#dash-product')?.value || '').toLocaleLowerCase('ro');
      const rows = all.filter(
        (t) =>
          (store === 'all' || t.store === store) &&
          (employee === 'all' || t.employee === employee) &&
          (!q || (t.product || '').toLocaleLowerCase('ro').includes(q))
      );
      const model = dashboardForecastModel(rows);
      let storesHtml = '';
      if (store === 'all') {
        const names = [...new Set(rows.map((t) => t.store))].filter((n) => n && n !== '—').sort();
        const parts = names.map((n) => dashboardStoreForecast(rows, n));
        if (parts.length > 1) {
          // The total is the sum of the stores, month by month.
          model.months.forEach((x, i) => {
            if (x.kind !== 'real') {
              x.value = parts.reduce((s, p) => s + p.months[i], 0);
              x.diff = x.avg ? ((x.value - x.avg) / x.avg) * 100 : null;
            }
          });
          model.total = model.months.reduce((s, x) => s + x.value, 0);
          storesHtml = dashboardStoreForecastMarkup(parts, model);
        }
      }
      out.innerHTML = storesHtml + dashboardMonthCompareMarkup(rows, model) + dashboardForecastMarkup(model);
    } catch (err) {
      if (dashboardView === 'forecast') out.innerHTML = '<div class="dashboard-empty">' + esc(err.message) + '</div>';
    }
  }
  function dashboardSetView(view) {
    dashboardView = view;
    sessionStorage.setItem('magnet-dashboard-view', view);
    document
      .querySelectorAll('[data-dash-view]')
      .forEach((b) => b.setAttribute('aria-pressed', b.dataset.dashView === view ? 'true' : 'false'));
    dashboardRenderPanels();
  }
  function dashboardRenderPanels() {
    const rows = dashboardFiltered(),
      gross = rows.filter((t) => t.type !== 'return').reduce((s, t) => s + Math.abs(Number(t.price) || 0), 0),
      returns = rows.filter((t) => t.type === 'return').reduce((s, t) => s + Math.abs(Number(t.price) || 0), 0),
      net = gross - returns,
      receipts = new Set(rows.filter((t) => t.type !== 'return').map((t) => t.receipt)).size,
      items = rows
        .filter((t) => t.type !== 'return' && !dashboardIsNonProduct(t.product))
        .reduce((s, t) => s + Number(t.quantity || 0), 0);
    const daysMap = new Map();
    for (const t of rows) {
      if (!t.date) continue;
      const d = daysMap.get(t.date) || { date: t.date, gross: 0, returns: 0, items: 0 };
      if (t.type === 'return') d.returns += Math.abs(Number(t.price) || 0);
      else {
        d.gross += Math.abs(Number(t.price) || 0);
        d.items += Number(t.quantity || 0);
      }
      daysMap.set(t.date, d);
    }
    const days = [...daysMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      today = dashboardToday(),
      goal = dashboardGoalFor(today.slice(0, 7)),
      monthStart = today.slice(0, 7) + '-01',
      monthRows = rows.filter((t) => t.date >= monthStart && t.date <= today),
      monthNet = monthRows.reduce(
        (s, t) => s + (t.type === 'return' ? -Math.abs(Number(t.price) || 0) : Math.abs(Number(t.price) || 0)),
        0
      ),
      elapsed = Math.max(1, new Date().getDate()),
      monthDays = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate(),
      forecast = (monthNet / elapsed) * monthDays;
    const k = document.querySelector('#dash-kpis');
    if (k)
      k.innerHTML = [
        ['Vânzări brute', gross],
        ['Retururi', returns],
        ['Vânzări nete', net],
        ['Bonuri', receipts],
        ['Produse vândute', items],
        ['Bon mediu', receipts ? gross / receipts : 0],
      ]
        .map(
          (v, i) =>
            '<article class="dashboard-kpi"><small>' +
            v[0] +
            '</small><strong>' +
            (i === 3
              ? Number(v[1]).toLocaleString('ro-MD')
              : i === 4
                ? Number(v[1]).toLocaleString('ro-MD', { maximumFractionDigits: 2 }) + ' buc'
                : dashboardMoney(v[1])) +
            '</strong><span>' +
            (dashboardRaw?.source === 'cloudshop' ? 'import CloudShop' : 'date din baza MAGNET') +
            '</span></article>'
        )
        .join('');
    const out = document.querySelector('#dash-view-content');
    if (!out) return;
    if (dashboardView === 'forecast') {
      dashboardRenderForecast(out);
      return;
    }
    if (dashboardView === 'overview') {
      // Daily trend: every bar fits on screen; dates read day-then-month (7 nov), one label per week.
      const trendDays = days.slice(-45),
        max = Math.max(1, ...trendDays.map((d) => d.gross - d.returns)),
        labelEvery = trendDays.length > 14 ? 7 : 1,
        dayMonth = (iso) =>
          Number(iso.slice(8, 10)) +
          ' ' +
          new Intl.DateTimeFormat('ro-MD', { month: 'short' }).format(new Date(iso + 'T12:00:00')).replace('.', ''),
        best = trendDays.reduce((b, d) => (!b || d.gross - d.returns > b.gross - b.returns ? d : b), null),
        avgDay = trendDays.length ? trendDays.reduce((s, d) => s + d.gross - d.returns, 0) / trendDays.length : 0,
        bars = trendDays.length
          ? trendDays
              .map(
                (d, i) =>
                  '<button type="button" class="dashboard-bar-item' +
                  (best && d.date === best.date ? ' is-best' : '') +
                  (d.date === dashboardToday() ? ' is-today' : '') +
                  '" data-dashboard-day="' +
                  d.date +
                  '" title="' +
                  dashboardDate(d.date) +
                  ': ' +
                  dashboardMoney(d.gross - d.returns) +
                  '"><span class="dashboard-bar" style="--bar-height:' +
                  Math.max(3, ((d.gross - d.returns) / max) * 100) +
                  '%"></span><span class="bar-label">' +
                  ((trendDays.length - 1 - i) % labelEvery === 0 ? dayMonth(d.date) : '') +
                  '</span></button>'
              )
              .join('')
          : '<p>Nu există tranzacții pentru perioada selectată.</p>';
      const pct = goal ? Math.min(100, (monthNet / goal) * 100) : 0,
        closedDays = days.filter((d) => d.date < dashboardToday()),
        alert =
          closedDays.length > 1 &&
          closedDays[closedDays.length - 1].gross - closedDays[closedDays.length - 1].returns <
            (closedDays.slice(0, -1).reduce((s, d) => s + d.gross - d.returns, 0) / (closedDays.length - 1)) * 0.7
            ? 'Ultima zi încheiată (' +
              closedDays[closedDays.length - 1].date.split('-').reverse().join('.') +
              ') este cu peste 30% sub media zilnică.'
            : 'Nu s-a detectat o scădere de peste 30% față de media perioadei. Ziua de azi nu intră în calcul până nu se încheie.';
      setTimeout(dashboardRangePastYears, 0);
      out.innerHTML =
        dashboardChartMarkup(rows) +
        '<div class="dashboard-insight-grid one"><article class="dashboard-panel alert-row"><span class="category-kicker">ALERTĂ</span><p>' +
        alert +
        '</p></article></div>';
    } else if (dashboardView === 'goals') {
      out.innerHTML =
        '<div class="dashboard-panel"><span class="category-kicker">PLANIFICARE</span><h2>Obiectivele se setează în tabul Plan</h2><p>Obiectiv pe fiecare magazin, totalul e suma lor, cu ritmul și estimarea lunii.</p><a class="dash-to-plan" href="#plan" data-tab="plan">Deschide Plan →</a></div>';
      if (false)
        out.innerHTML =
          '<div class="dashboard-panel"><span class="category-kicker">PLANIFICARE</span><h2>Obiectiv lunar în MDL</h2><label>Valoare obiectiv<input id="dash-goal-input" type="number" min="1" step="500" value="' +
          (goal || '') +
          '" placeholder="Ex. 80000"></label><label class="dash-goal-scope"><span><input type="checkbox" id="dash-goal-month-only"> Doar pentru luna aceasta (' +
          today.slice(5, 7) +
          '.' +
          today.slice(0, 4) +
          ')</span></label><button type="button" id="dash-save-goal">Salvează obiectivul</button><p>Realizat luna aceasta: ' +
          dashboardMoney(monthNet) +
          '</p><p class="dashboard-footnote" id="dash-goal-status">' +
          (dashboardGoals
            ? 'Salvat în baza MAGNET (D1) — același obiectiv pe toate dispozitivele.' +
              (dashboardGoals[today.slice(0, 7)] ? ' Luna aceasta are un obiectiv separat.' : '')
            : esc(dashboardGoalsError || 'Se citește obiectivul din baza MAGNET…')) +
          '</p></div>';
    } else if (dashboardView === 'stores' || dashboardView === 'employees' || dashboardView === 'products') {
      const key = dashboardView === 'stores' ? 'store' : dashboardView === 'employees' ? 'employee' : 'product',
        map = new Map();
      for (const t of rows) {
        const name = t[key] || 'Necunoscut',
          v = map.get(name) || { name, gross: 0, returns: 0, qty: 0, receipts: new Set() };
        if (t.type === 'return') v.returns += Math.abs(Number(t.price) || 0);
        else {
          v.gross += Math.abs(Number(t.price) || 0);
          v.qty += Number(t.quantity || 0);
          v.receipts.add(t.receipt);
        }
        map.set(name, v);
      }
      const list = [...map.values()].sort((a, b) => b.gross - b.returns - (a.gross - a.returns));
      out.innerHTML =
        (dashboardView === 'products' ? '<div id="dash-top5"></div>' : '') +
        '<div class="dashboard-panel"><h2>' +
        { stores: 'Magazine', employees: 'Angajați', products: 'Toate produsele' }[dashboardView] +
        ' <small class="dash-period-note">' +
        document.querySelector('#sales-from').value.split('-').reverse().join('.') +
        ' – ' +
        document.querySelector('#sales-to').value.split('-').reverse().join('.') +
        ' (perioada din filtrul de sus)</small>' +
        '</h2><div class="dashboard-table-wrap">' +
        (dashboardView === 'products'
          ? // Products: only name, unit price (average paid per piece) and pieces, most sold first.
            '<table class="dashboard-table product-simple"><thead><tr><th>Produs</th><th>Preț</th><th>Bucăți</th></tr></thead><tbody>' +
            list
              .filter((v) => v.qty > 0 && !dashboardIsNonProduct(v.name))
              .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ro'))
              .map(
                (v) =>
                  '<tr><td>' +
                  esc(v.name) +
                  '</td><td>' +
                  dashboardMoney(v.gross / v.qty) +
                  '</td><td>' +
                  v.qty.toLocaleString('ro-MD') +
                  '</td></tr>'
              )
              .join('') +
            '</tbody></table>'
          : '<table class="dashboard-table"><thead><tr><th>Nume</th><th>Brut</th><th>Retururi</th><th>Net</th><th>Bucăți</th><th>Bonuri</th></tr></thead><tbody>' +
            list
              .map(
                (v) =>
                  '<tr><td>' +
                  esc(v.name) +
                  '</td><td>' +
                  dashboardMoney(v.gross) +
                  '</td><td>' +
                  dashboardMoney(v.returns) +
                  '</td><td>' +
                  dashboardMoney(v.gross - v.returns) +
                  '</td><td>' +
                  v.qty +
                  '</td><td>' +
                  v.receipts.size +
                  '</td></tr>'
              )
              .join('') +
            '</tbody></table>') +
        '</div></div>';
      if (dashboardView === 'products') dashboardRenderTop(document.querySelector('#dash-top5'));
    } else {
      out.innerHTML =
        '<div class="dashboard-panel"><header><h2>Tranzacții</h2><button type="button" id="dash-export">Export CSV</button></header><div class="dashboard-table-wrap"><table class="dashboard-table"><thead><tr><th>Data</th><th>Ora</th><th>Produs</th><th>Cant.</th><th>Valoare</th><th>Angajat</th><th>Magazin</th><th>Bon</th></tr></thead><tbody>' +
        rows
          .map(
            (t) =>
              '<tr><td>' +
              esc(t.date || '—') +
              '</td><td>' +
              esc(t.time || '—') +
              '</td><td>' +
              esc(t.product || '—') +
              '</td><td>' +
              Number(t.quantity || 0) +
              '</td><td>' +
              dashboardMoney(t.type === 'return' ? -Math.abs(Number(t.price) || 0) : t.price) +
              '</td><td>' +
              esc(t.employee || '—') +
              '</td><td>' +
              esc(t.store || '—') +
              '</td><td>' +
              esc(t.receipt || '—') +
              '</td></tr>'
          )
          .join('') +
        '</tbody></table></div></div>';
    }
  }
  function renderDashboard() {
    const today = dashboardToday(),
      d = new Date(today + 'T12:00:00'),
      recent = new Date(today + 'T12:00:00');
    recent.setDate(recent.getDate() - 29);
    const start = dashboardISO(recent);
    main.className = 'dashboard-page';
    main.removeAttribute('role');
    main.removeAttribute('aria-labelledby');
    main.innerHTML =
      '<section id="dashboard-login" class="dashboard-login"><h2>Acces MAGNET</h2><p>Introdu parola pentru a deschide dashboardul.</p><form id="dashboard-login-form"><input id="dashboard-key" type="password" autocomplete="current-password" placeholder="Parola dashboard" required><button type="submit">Intră în dashboard</button></form><p id="dashboard-login-status" role="status"></p></section><section id="dashboard-private" hidden><section class="dashboard-controls"><div class="dashboard-date-presets"><button type="button" data-dash-range="today">Astăzi</button><button type="button" data-dash-range="week">7 zile</button><button type="button" data-dash-range="month">Luna aceasta</button><button type="button" data-dash-range="year">Anul acesta</button><button type="button" data-dash-range="all">Tot istoricul</button><button type="button" id="dash-import-all">Importă tot istoricul în baza de date</button></div><div class="dashboard-filter-row"><label>De la<input id="sales-from" type="date" min="2024-01-01" max="' +
      today +
      '" value="' +
      start +
      '"></label><label>Până la<input id="sales-to" type="date" max="' +
      today +
      '" value="' +
      today +
      '"></label><label>Magazin<select id="dash-store"><option value="all">Toate</option></select></label><label>Angajat<select id="dash-employee"><option value="all">Toți</option></select></label><label>Produs<input id="dash-product" type="search" placeholder="Caută produs"></label><button type="button" id="sales-refresh">Actualizează</button></div></section><section id="dash-kpis" class="dashboard-summary"></section><nav class="dashboard-tabs" aria-label="Secțiuni dashboard">' +
      [
        ['overview', 'Privire generală'],
        ['stores', 'Magazine'],
        ['products', 'Produse'],
        ['employees', 'Angajați'],
        ['forecast', 'Prognoză'],
        ['goals', 'Obiective'],
        ['transactions', 'Tranzacții & export'],
      ]
        .map(
          ([v, l]) =>
            '<button type="button" data-dash-view="' +
            v +
            '" aria-pressed="' +
            (v === 'overview') +
            '">' +
            l +
            '</button>'
        )
        .join('') +
      '</nav><section id="dash-view-content" class="dashboard-view-content"><div class="dashboard-empty">Autentifică-te pentru a încărca datele.</div></section><p class="dashboard-footnote" id="sales-status" role="status">Actualizare manuală. Nu sunt afișate valori demonstrative.</p></section>';
    dashboardRaw = { transactions: [] };
    dashboardView = 'overview';
    const savedView = sessionStorage.getItem('magnet-dashboard-view');
    if (savedView && savedView !== 'goals' && document.querySelector('[data-dash-view="' + savedView + '"]')) {
      dashboardView = savedView;
      document
        .querySelectorAll('[data-dash-view]')
        .forEach((b) => b.setAttribute('aria-pressed', b.dataset.dashView === savedView ? 'true' : 'false'));
    }
    if (homeKey()) {
      document.querySelector('#dashboard-login').hidden = true;
      document.querySelector('#dashboard-private').hidden = false;
      dashboardLoadGoals();
      loadDashboardData();
    }
  }
  async function loadDashboardData(source = 'database') {
    const from = document.querySelector('#sales-from')?.value,
      to = document.querySelector('#sales-to')?.value;
    if (!from || !to) return;
    const req = ++dashboardRequest,
      status = document.querySelector('#sales-status');
    const key = homeKey() || '';
    if (!key) {
      status.textContent = 'Autentifică-te pentru a continua.';
      return;
    }
    if (from > to || to > dashboardToday()) {
      status.textContent = 'Interval invalid.';
      return;
    }
    status.textContent =
      source === 'cloudshop'
        ? 'Se importă istoricul din CloudShop și se salvează în D1…'
        : 'Se citesc datele din baza MAGNET…';
    try {
      const all = [];
      const api = (a, b, q) =>
        request(
          'https://magnet-sales-api.igdigori.workers.dev/?from=' +
            encodeURIComponent(a) +
            '&to=' +
            encodeURIComponent(b) +
            q,
          { headers: { Accept: 'application/json', 'X-Dashboard-Key': key } }
        ).then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || 'Eroare la încărcarea datelor');
          return d;
        });
      if (source === 'cloudshop') {
        let cursorEnd = to,
          empty = 0,
          found = false;
        while (cursorEnd >= from && empty < 12) {
          const st = new Date(cursorEnd + 'T12:00:00');
          st.setDate(st.getDate() - 29);
          const start = [dashboardISO(st), from].sort().reverse()[0];
          status.textContent =
            'Import CloudShop: ' +
            start +
            ' → ' +
            cursorEnd +
            ' · ' +
            all.length.toLocaleString('ro-MD') +
            ' poziții salvate în D1';
          const data = await api(start, cursorEnd, '');
          if (req !== dashboardRequest) return;
          const rows = data.transactions || [];
          all.push(...rows);
          if (rows.length) {
            found = true;
            empty = 0;
          } else empty++;
          const nx = new Date(start + 'T12:00:00');
          nx.setDate(nx.getDate() - 1);
          cursorEnd = dashboardISO(nx);
        }
        if (!found)
          throw new Error(
            'CloudShop nu a returnat nicio vânzare în ultimele 12 luni. Verifică tokenul API și permisiunile magazinelor în CloudShop.'
          );
        all.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
      } else {
        let cursor = from;
        while (cursor <= to) {
          const dt = new Date(cursor + 'T12:00:00');
          dt.setDate(dt.getDate() + 119);
          const end = [dashboardISO(dt), to].sort()[0],
            data = await api(cursor, end, '&action=database');
          all.push(...(data.transactions || []));
          cursor = new Date(end + 'T12:00:00');
          cursor.setDate(cursor.getDate() + 1);
          cursor = dashboardISO(cursor);
          if (req !== dashboardRequest) return;
          status.textContent = 'Citire D1: ' + all.length.toLocaleString('ro-MD') + ' poziții procesate';
        }
      }
      dashboardRaw = { transactions: all, source };
      dashboardOptions(
        'dash-store',
        [...new Set(all.map((t) => t.store).filter((x) => x && x !== '—'))].sort(),
        'magazine'
      );
      dashboardOptions(
        'dash-employee',
        [...new Set(all.map((t) => t.employee).filter((x) => x && x !== '—'))].sort(),
        'angajați'
      );
      dashboardRenderPanels();
      dashboardRestoreScroll();
      if (!dashboardGoals) dashboardLoadGoals();
      status.textContent =
        (source === 'cloudshop' ? 'Import terminat și salvat în D1: ' : 'Date citite din D1: ') +
        all.length.toLocaleString('ro-MD') +
        ' poziții.';
    } catch (err) {
      if (req === dashboardRequest) status.textContent = err.message + ' Nu afișăm valori demonstrative.';
    }
  }
  function dashboardExport() {
    const rows = dashboardFiltered(),
      q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"',
      data = [
        ['Data', 'Ora', 'Tip', 'Produs', 'Cantitate', 'Valoare MDL', 'Angajat', 'Magazin', 'Bon'],
        ...rows.map((t) => [
          t.date,
          t.time,
          t.type,
          t.product,
          t.quantity,
          t.type === 'return' ? -Math.abs(Number(t.price) || 0) : t.price,
          t.employee,
          t.store,
          t.receipt,
        ]),
      ],
      csv = '\uFEFF' + data.map((r) => r.map(q).join(';')).join('\\r\\n'),
      url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
      a = document.createElement('a');
    a.href = url;
    a.download = 'MAGNET-vanzari-' + dashboardToday() + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  }
  document.addEventListener('change', (e) => {
    if (e.target.id === 'dash-compare-month') {
      dashboardCompareMonth = Number(e.target.value);
      dashboardRenderPanels();
    }
  });
  document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'dashboard-login-form') return;
    e.preventDefault();
    const key = document.querySelector('#dashboard-key').value,
      st = document.querySelector('#dashboard-login-status');
    st.textContent = 'Se verifică parola…';
    try {
      const res = await request('https://magnet-sales-api.igdigori.workers.dev/?action=diagnostics', {
        headers: { Accept: 'application/json', 'X-Dashboard-Key': key },
        signal: AbortSignal.timeout(12000),
      });
      const data = await res.json();
      if (res.status === 401) throw new Error('Parolă incorectă.');
      if (!res.ok) throw new Error(data.error || 'Nu s-a putut accesa CloudShop.');
      sessionStorage.setItem('magnet-dashboard-key', key);
      dashboardLoadGoals();
      document.querySelector('#dashboard-login').hidden = true;
      document.querySelector('#dashboard-private').hidden = false;
      st.textContent = '';
      loadDashboardData();
    } catch (err) {
      st.textContent =
        err.name === 'TimeoutError'
          ? 'Serverul MAGNET nu a răspuns în 12 secunde. Verifică Deploy în Cloudflare.'
          : err.message;
    }
  });
  setInterval(
    () => {
      const panel = document.querySelector('#dashboard-private'),
        from = document.querySelector('#sales-from')?.value,
        to = document.querySelector('#sales-to')?.value;
      if (
        panel &&
        !panel.hidden &&
        homeKey() &&
        from &&
        to &&
        (Date.parse(to + 'T00:00:00') - Date.parse(from + 'T00:00:00')) / 86400000 <= 30
      )
        loadDashboardData();
    },
    5 * 60 * 1000
  );
  document.addEventListener('click', (e) => {
    if (e.target.closest('#dash-import-all')) {
      document.querySelector('#sales-from').value = '2024-01-01';
      document.querySelector('#sales-to').value = dashboardToday();
      loadDashboardData('cloudshop');
      return;
    }
    const r = e.target.closest('[data-dash-range]');
    if (r) {
      const today = dashboardToday(),
        d = new Date(today + 'T12:00:00');
      let from = today;
      if (r.dataset.dashRange === 'week') {
        d.setDate(d.getDate() - 6);
        from = dashboardISO(d);
      }
      if (r.dataset.dashRange === 'month') from = today.slice(0, 7) + '-01';
      if (r.dataset.dashRange === 'year') from = today.slice(0, 4) + '-01-01';
      if (r.dataset.dashRange === 'all') from = '2024-01-01';
      document.querySelector('#sales-from').value = from;
      document.querySelector('#sales-to').value = today;
      loadDashboardData();
    }
    const tt = e.target.closest('[data-top-type]');
    if (tt) {
      dashboardTopType = tt.dataset.topType;
      dashboardTopOffset = 0;
      dashboardRenderTop(document.querySelector('#dash-top5'));
      return;
    }
    const ts = e.target.closest('[data-top-step]');
    if (ts) {
      const st = Number(ts.dataset.topStep);
      dashboardTopOffset = st === 0 ? 0 : Math.min(0, dashboardTopOffset + st);
      dashboardRenderTop(document.querySelector('#dash-top5'));
      return;
    }
    const chart = e.target.closest('[data-chart-mode]');
    if (chart) {
      dashboardChartMode = chart.dataset.chartMode;
      dashboardRenderPanels();
      return;
    }
    const v = e.target.closest('[data-dash-view]');
    if (v) dashboardSetView(v.dataset.dashView);
    if (e.target.closest('#sales-refresh')) loadDashboardData();
    if (e.target.closest('#dash-export')) dashboardExport();
    if (e.target.closest('#dash-save-goal')) {
      const n = Number(document.querySelector('#dash-goal-input')?.value || 0);
      if (n <= 0) {
        notify('Introdu un obiectiv mai mare decât zero.', { error: true });
        return;
      }
      const st = document.querySelector('#dash-goal-status'),
        monthOnly = document.querySelector('#dash-goal-month-only')?.checked;
      if (st) st.textContent = 'Se salvează în baza MAGNET…';
      dashboardGoalsRequest({ period: monthOnly ? dashboardToday().slice(0, 7) : 'default', amount: n })
        .then(() => {
          localStorage.removeItem('magnet-monthly-goal');
          dashboardRenderPanels();
        })
        .catch((err) => {
          if (st) st.textContent = err.message + ' Obiectivul NU a fost salvat.';
        });
    }
  });
  document.addEventListener('change', (e) => {
    if (['sales-from', 'sales-to'].includes(e.target.id)) loadDashboardData();
    if (['dash-store', 'dash-employee'].includes(e.target.id)) dashboardRenderPanels();
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'dash-product') dashboardRenderPanels();
  });
  const api = {
    homeRender,
    homeClick,
    homeStop,
    homeEnter,
    homeLoad,
    homeKey,
    homePin,
    renderDashboard,
    loadDashboardData,
    hasHomeData: () => Boolean(homeData),
    exitHome() {
      homeClearKey();
      homeData = null;
      homeStop();
      homePin();
    },
    selectDay(day) {
      dashboardSelectedDay = day;
    },
  };
  return api;
}
