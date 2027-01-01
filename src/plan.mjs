// Plan (?plan=1): today's sales and the month's goal per store, for the administrator.
// app.js loads this only when Plan opens, so visitors of the public catalogue never download it.
import { passwordLogin } from '../assets/js/login.mjs?v=63be4ec859';
import { API as HOME_API, esc, notify, request, showError, teamUser } from '../assets/js/common.mjs?v=63def4e7cb';

// The styles come with the module; app.js waits for them before drawing, so nothing shows unstyled.
export const styles = new Promise((resolve) => {
  if (document.querySelector('link[data-plan]')) return resolve();
  const link = Object.assign(document.createElement('link'), {
    rel: 'stylesheet',
    href: new URL('../assets/css/plan.css?v=2e4345921c', import.meta.url).href,
  });
  link.dataset.plan = '';
  link.onload = link.onerror = () => resolve();
  document.head.append(link);
});

export function install({ main, currentSection }) {
  const HOME_KEY = 'magnet-dashboard-key';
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
        .filter((x) => x.f > 0);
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
  // Plan has the same header and plain look as the other modules (team-views.css, .home-main).
  document
    .querySelector('header.hero')
    ?.insertAdjacentHTML(
      'afterend',
      '<header class="team-top" id="plan-top"><div class="team-top-row"><a class="team-back" href="./echipa/" aria-label="Înapoi la Control"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></a><a class="team-brand" href="./?plan=1"><img src="./assets/magnet-logo.jpg" alt="" width="34" height="34"><span>Plan</span></a></div></header>'
    );
  function homePin(error = '') {
    homeStop();
    teamUser();
    main.className = 'home-main';
    passwordLogin(main, {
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
        else showError(main, e.message, () => homeLoad(key));
      }
    } finally {
      homeLoading = false;
    }
  }
  function homeRender() {
    teamUser('Administrator', exitHome, 'Vânzările de azi și planul lunii.');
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
  function exitHome() {
    homeClearKey();
    homeData = null;
    homeStop();
    homePin();
  }
  return {
    homeRender,
    homeClick,
    homeStop,
    homeLoad,
    homeKey,
    hasHomeData: () => Boolean(homeData),
  };
}
