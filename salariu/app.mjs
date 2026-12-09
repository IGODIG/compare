// Public salary page: pay grows with every sale. Data: magnet-sales-api ?action=salary
// (daily totals per store for the current month; no receipts or products).
const API = "https://magnet-sales-api.igdigori.workers.dev/?action=salary";
const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lei = (v) => Math.round(Number(v) || 0).toLocaleString("ro-MD") + " L";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (new URLSearchParams(location.search).has("embed")) document.documentElement.classList.add("embed");
const state = { pin: localStorage.getItem("salary-pin") || sessionStorage.getItem("salary-pin") || "", data: null, person: "", scrolled: false, selected: null, shown: new Map(), lastLevel: new Map(), error: "" };

async function load() {
  try {
    const pin = state.pin || "";
    const res = await fetch(API, { cache: "no-store", headers: pin ? { Accept: "application/json", "X-Staff-Pin": pin } : { Accept: "application/json" } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Nu s-au putut încărca datele.");
    state.data = data; state.error = "";
    if (pin && data.locked) { state.pin = ""; localStorage.removeItem("salary-pin"); sessionStorage.removeItem("salary-pin"); }
  } catch (err) { state.error = err.message; }
  render();
}

function levelOf(net, levels) { let l = 0; levels.forEach((v, i) => { if (net >= v) l = i + 1; }); return l; }
const dayLabel = (iso, opts) => new Intl.DateTimeFormat("ro-MD", { timeZone: "UTC", ...opts }).format(new Date(iso + "T12:00:00Z"));

// Working hours per store (Chisinau time). MAGNET 2: 10-19 every open day.
// MAGNET 1: Tue-Fri 9-17; Sat, Sun, Mon 9-15.
function shiftHours(store, date) {
  const dow = new Date(date + "T12:00:00Z").getUTCDay();
  if (store === "MAGNET 2") return [10, 19];
  if (store === "MAGNET 1") return dow >= 2 && dow <= 5 ? [9, 17] : [9, 15];
  return null;
}
const hhmm = (h) => String(h).padStart(2, "0") + ":00";
const chisinauHour = () => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Chisinau" }).format(new Date()));
const shortStore = (s) => s.replace(/^MAGNET\s*/i, "M");
function people() {
  const d = state.data, staff = d.staff || {};
  return Object.entries(staff).filter(([c]) => !(d.roles || {})[c]).filter(([c]) => (d.schedule || []).some((e) => e.code === c));
}
function renderTabs() {
  const d = state.data, me = d?.me;
  $("#store-tabs").style.gridTemplateColumns = me ? "1fr auto" : "1fr";
  $("#store-tabs").innerHTML = me ? `<button type="button" aria-pressed="true">${esc(d.staff[me] || me)}</button><button type="button" class="logout" data-logout>Ieși</button>` : "";
}

// Pay for one shift comes ready from the Worker.
function shiftPay(d, store, date) {
  const st = d.stores.find((x) => x.store === store); if (!st) return null;
  const row = st.days.find((x) => x.date === date) || { net: 0, worked: false };
  const p = d.pay?.[date + "|" + store] || { bonus: 0, pay: 0 };
  return { st, net: row.net, worked: row.worked, lvl: d.bonusEnabled === false ? 0 : levelOf(row.net, d.levels), ...p };
}

function teamTable(d, month, schedule, person) {
  const nDays = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const stores = [...new Set(schedule.map((e) => e.store))].sort();
  const sched = new Map(schedule.map((e) => [e.date + "|" + e.store, e.code]));
  const dates = Array.from({ length: nDays }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  const dow = (x) => new Date(x + "T12:00:00Z").getUTCDay();
  const dcls = (x) => [dow(x) === 0 || dow(x) === 6 ? "we" : "", x === d.today ? "t" : ""].filter(Boolean).join(" ");
  const gap = (x, tag) => (dow(x) === 1 && x.slice(8) !== "01" ? `<${tag} class="gap"></${tag}>` : "");
  return `<div class="team-scroll"><table class="team"><thead><tr><th></th>${dates.map((x) => gap(x, "th") + `<th class="${dcls(x)}">${Number(x.slice(8))}<br><small>${esc(dayLabel(x, { weekday: "narrow" }))}</small></th>`).join("")}</tr></thead><tbody>${stores.map((st) => `<tr><th>${esc(shortStore(st))}</th>${dates.map((x) => { const c = sched.get(x + "|" + st) || ""; return gap(x, "td") + `<td class="c-${c === "X" ? "x" : c === person ? "me" : (d.roles || {})[c] ? "adm" : c ? "o" : "n"} ${dcls(x)}">${c === "X" ? "–" : esc(c)}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function teamLegend(d, person) {
  const who = Object.entries({ ...d.staff, ...(d.roles || {}) });
  const chip = (c, n, i) => `<span class="lg-chip" style="--i:${i}"><i class="sw c-${c === person ? "me" : (d.roles || {})[c] ? "adm" : "o"}">${esc(c)}</i>${esc(n)}</span>`;
  const nowD = new Date(), parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Chisinau" }).formatToParts(nowD).map((p) => [p.type, p.value]));
  const nowH = Number(parts.hour) + Number(parts.minute) / 60, today = d.today;
  const T0 = 8, T1 = 20, pos = (h) => Math.max(0, Math.min(100, (h - T0) / (T1 - T0) * 100));
  const dur = (h) => { const m = Math.round(h * 60); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  const all = [...(d.schedule || []), ...(d.nextSchedule || [])];
  const closedOn = (st, date) => all.some((e) => e.date === date && e.store === st && e.code === "X");
  const addD = (iso, n) => { const x = new Date(iso + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const monday = addD(today, -((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7));
  const store = (st, label, rows) => {
    const h = shiftHours(st, today), closedToday = closedOn(st, today);
    const open = !closedToday && h && nowH >= h[0] && nowH < h[1];
    let next = null; for (let k = 1; k <= 14 && !next; k++) { const dt = addD(today, k); if (!closedOn(st, dt)) next = dt; }
    const state = closedToday ? `<em class="st off">închis azi</em>` : open ? `<em class="st on"><b></b>deschis acum</em>` : `<em class="st off">${h && nowH < h[0] ? "se deschide la " + hhmm(h[0]) : "închis acum"}</em>`;
    const hint = closedToday ? `Următoarea zi: <b>${esc(dayLabel(next, { weekday: "long", day: "numeric" }))}</b>, ${(() => { const n = shiftHours(st, next); return hhmm(n[0]) + "–" + hhmm(n[1]); })()}`
      : open ? `Se închide în <b>${dur(h[1] - nowH)}</b>` : h && nowH < h[0] ? `Se deschide în <b>${dur(h[0] - nowH)}</b>` : `Mâine ${(() => { const n = shiftHours(st, addD(today, 1)); return closedOn(st, addD(today, 1)) ? "închis" : hhmm(n[0]) + "–" + hhmm(n[1]); })()}`;
    const bar = `<div class="tl"><div class="tl-track">${h ? `<i class="tl-open${closedToday ? " off" : ""}" style="left:${pos(h[0])}%;width:${pos(h[1]) - pos(h[0])}%"></i>` : ""}${nowH >= T0 && nowH <= T1 ? `<span class="tl-now" style="left:${pos(nowH)}%"></span>` : ""}</div>
      <div class="tl-ticks">${[8, 10, 12, 14, 16, 18, 20].map((t) => `<span style="left:${pos(t)}%">${t}</span>`).join("")}</div></div>`;
    const week = Array.from({ length: 7 }, (_, k) => {
      const dt = addD(monday, k), hh = shiftHours(st, dt), off = closedOn(st, dt);
      return `<span class="wd${dt === today ? " now" : ""}${off ? " off" : ""}${dt < today ? " past" : ""}" style="--k:${k}"><small>${esc(dayLabel(dt, { weekday: "narrow" }))}</small>${off ? "–" : hh[0] + "–" + hh[1]}</span>`;
    }).join("");
    return `<div class="hours-card${open ? " is-open" : ""}"><div class="hc-top"><strong><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/></svg>${esc(label)}</strong>${state}</div>
      <div class="hc-today">${closedToday ? "azi <b>închis</b>" : h ? `azi <b>${hhmm(h[0])}–${hhmm(h[1])}</b>` : ""}<span class="hc-hint">${hint}</span></div>
      ${bar}
      <div class="week">${week}</div></div>`;
  };
  return `<div class="legend-chips">${who.map(([c, n], i) => chip(c, n, i)).join("")}<span class="lg-chip" style="--i:${who.length}"><i class="sw c-x">–</i>închis</span></div>
    <div class="hours-grid">${store("MAGNET 1", "MAGNET 1", [["Ma–V", "09–17"], ["S–L", "09–15"]])}${store("MAGNET 2", "MAGNET 2", [["Zilnic", "10–19"]])}</div>`;
}
function nextMonthCard(d, person) {
  if (!d.nextSchedule?.length) return "";
  const n = person ? d.nextSchedule.filter((e) => e.code === person).length : null;
  return `<section class="card"><div class="row-head"><h2>Graficul pentru ${esc(dayLabel(d.nextMonth + "-15", { month: "long" }))}</h2>${n != null ? `<span class="muted">${n} ${n === 1 ? "tură" : "ture"} ale tale</span>` : ""}</div>${teamTable(d, d.nextMonth, d.nextSchedule, person)}</section>`;
}
function renderLogin(d) {
  $("#store-tabs").innerHTML = ""; $("#updated").textContent = "";
  $("#view").innerHTML = `
  <section class="card login-card">
    <span class="kicker">Salariul tău</span>
    <h2>Introdu PIN-ul tău</h2>
    <p class="muted">PIN din 4 cifre. Intri imediat ce l-ai scris.</p>
    <form id="pin-form" class="pin-form" autocomplete="off">
      <label class="pin-box${d.pinError ? " shake" : ""}" for="pin">
        <input id="pin" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" aria-label="PIN din 4 cifre" required>
        <span class="pin-cells" id="pin-cells" aria-hidden="true"></span>
        <button type="button" class="pin-eye" id="pin-eye" aria-label="Arată PIN-ul">👁</button>
      </label>
      <label class="remember"><input type="checkbox" id="pin-remember" checked> Ține-mă minte pe acest telefon</label>
      <button type="submit">Intră</button>
      <p class="pin-error">${d.pinError ? "PIN greșit. Încearcă din nou." : ""}</p>
    </form>
  </section>
  <section class="card"><div class="row-head"><h2>Graficul echipei · ${esc(dayLabel(d.month + "-15", { month: "long" }))}</h2></div>${teamTable(d, d.month, d.schedule || [], "")}${teamLegend(d, "")}</section>
  ${nextMonthCard(d, "")}`;
  drawPin();
  if (d.pinError) setTimeout(() => document.getElementById("pin")?.focus(), 450);
}

// Hours worked = the store's program for each worked shift; today only up to now.
function workedHours(shifts, today) {
  const p = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Chisinau" }).formatToParts(new Date());
  const now = Number(p.find((x) => x.type === "hour").value) + Number(p.find((x) => x.type === "minute").value) / 60;
  return shifts.reduce((sum, x) => {
    const h = shiftHours(x.store, x.date); if (!h) return sum;
    return sum + (x.date === today ? Math.max(0, Math.min(now, h[1]) - h[0]) : h[1] - h[0]);
  }, 0);
}
const fmtHours = (h) => { const n = Math.floor(h + 1e-6); return n + (n === 1 ? " oră" : n % 100 >= 20 || n === 0 ? " de ore" : " ore"); };
// Ring that fills as the shift time passes (Chisinau time).
function shiftRing(hrs, isToday, closed) {
  if (!hrs) return "";
  const p = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Chisinau" }).formatToParts(new Date());
  const now = Number(p.find((x) => x.type === "hour").value) + Number(p.find((x) => x.type === "minute").value) / 60;
  const frac = !isToday || closed ? 1 : Math.max(0, Math.min(1, (now - hrs[0]) / (hrs[1] - hrs[0])));
  const left = Math.max(0, hrs[1] - now), r = 42, c = 2 * Math.PI * r;
  const h = Math.floor(left), m = Math.round((left - h) * 60);
  const label = frac >= 1 ? "✓" : frac <= 0 ? hhmm(hrs[0]) : (h ? `${h}<i>h</i> ` : "") + `${m}<i>m</i>`;
  return `<div class="ring${frac >= 1 ? " done" : ""}" title="${Math.round(frac * 100)}% din tură"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${r}" class="rb"/><circle cx="50" cy="50" r="${r}" class="rf" style="--c:${c.toFixed(1)};--o:${(c * (1 - frac)).toFixed(1)}"/></svg><span><b>${label}</b><small>${frac >= 1 ? "tură gata" : frac <= 0 ? "începe" : "până la final"}</small></span></div>`;
}
// "DUMITRITA" → "Dumitrita" for the greeting (the tabs keep the CloudShop name).
const niceName = (n) => String(n || "").toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
// Two motivating words, chosen by how the day is going (same words all day otherwise).
// Big face in the salary card, happier as the day goes well.
function mood(t, levels) {
  if (!t) return "😎";
  const lvl = t.lvl || 0;
  if (lvl >= levels.length) return "🤩";
  if (lvl >= 2) return "😄";
  if (lvl >= 1) return "😁";
  if (t.worked) return "😊";
  return "🙂";
}
function motto(d, t, levels) {
  if (!t) return "Odihnă plăcută! 🌿";
  const lvl = t.lvl || 0, next = levels[lvl];
  if (t.worked && lvl >= levels.length) return "Ești legendară! 🏆";
  if (t.worked && next && next - t.net <= 400) return "Încă puțin! 🎯";
  if (t.worked && lvl > 0) return "Ești de foc! 🔥";
  const list = ["Spor azi! 💪", "Hai, campioană! ⭐", "Țintește sus! 🚀", "Vinde frumos! ✨", "Zi reușită! ☀️", "Mergi înainte! ⚡", "Tu poți! 💛"];
  return list[Number(d.today.slice(8, 10)) % list.length];
}

// Day plan next to the face: the store's sales plan for today (from the month
// goal, computed by the Worker), and how much the store has already sold.
function dayPlanChip(d, t) {
  if (!t) return "";
  const plan = d.dayPlan?.[t.store];
  if (plan == null) return "";
  const head = `<small>🎯 Plan vânzări</small><small class="dp-store">${esc(t.store)} · azi</small>`;
  if (plan <= 0) return `<div class="day-plan hit">${head}<b>atins ✓</b><em>planul lunii e făcut</em></div>`;
  const pct = Math.min(100, (t.net || 0) / plan * 100), hit = (t.net || 0) >= plan;
  return `<div class="day-plan${hit ? " hit" : ""}" title="Magazinul a vândut azi ${lei(t.net)} din planul de ${lei(plan)}">
    ${head}<b>${lei(plan)}</b>
    <span class="dp-bar"><i style="width:${pct.toFixed(1)}%"></i></span>
    <em>${hit ? "plan făcut! 🎉" : "vândut " + lei(t.net)}</em></div>`;
}

function render() {
  const view = $("#view");
  if (!state.data) { renderTabs(); if (state.error) view.innerHTML = `<section class="card"><h2>Momentan nu se pot afișa datele</h2><p class="muted">${esc(state.error)}</p></section>`; return; }
  const d = state.data;
  if (d.locked || !d.me) { renderLogin(d); return; }
  state.person = d.me;
  renderTabs();
  if (!state.person) { view.innerHTML = `<section class="card"><h2>Graficul lunii nu e încă publicat</h2></section>`; return; }
  const name = d.staff[state.person], levels = d.levels, top = levels[levels.length - 1], B = d.levelBonus ?? 25, bonusOn = d.bonusEnabled !== false;
  // Her days: the days she actually sold in CloudShop, plus her planned shifts (today and later).
  const workedKeys = new Set(d.worked || Object.keys(d.pay || {}));
  const mine = [...[...workedKeys].map((k) => ({ date: k.slice(0, 10), store: k.slice(11), code: state.person })),
    ...(d.schedule || []).filter((e) => e.code === state.person && e.date >= d.today && !workedKeys.has(e.date + "|" + e.store))]
    .sort((a, b) => a.date.localeCompare(b.date));
  const shifts = mine.map((e) => ({ ...e, past: e.date <= d.today, ...(e.date <= d.today ? shiftPay(d, e.store, e.date) : {}) }));
  const done = shifts.filter((x) => x.past), future = shifts.filter((x) => !x.past);
  const total = done.reduce((s, x) => s + (x.pay || 0), 0);
  const sum = (k) => done.reduce((s, x) => s + (x.worked ? x[k] : 0), 0);
  const monthName = dayLabel(d.today, { month: "long" });
  const todayShift = shifts.find((x) => x.date === d.today);
  const nextShift = future[0];

  // The day card follows the tapped shift; otherwise it shows today.
  const picked = state.selected && state.selected !== d.today ? shifts.find((x) => x.date === state.selected && x.past) : null;
  const focus = picked || todayShift;
  let todayHtml;
  if (focus) {
    const t = focus, isToday = t.date === d.today;
    const hrs = shiftHours(t.store, t.date), closed = !isToday || (hrs && chisinauHour() >= hrs[1]), lvl = t.lvl, next = levels[lvl], pctBar = Math.min(100, t.net / top * 100);
    if (isToday) { const prev = state.lastLevel.get(state.person); if (prev != null && lvl > prev) celebrate(); state.lastLevel.set(state.person, lvl); }
    const title = isToday ? "Azi" : dayLabel(t.date, { weekday: "long", day: "numeric", month: "long" });
    todayHtml = `<section class="card today-card">
    <div class="shift-head"><div><h2>${esc(title)} · ${esc(t.store)}</h2><span class="muted">${hrs ? hhmm(hrs[0]) + "–" + hhmm(hrs[1]) + " · " : ""}${!isToday ? (t.worked ? "tură încheiată" : "fără vânzări") : closed ? "tura s-a închis" : t.worked ? "tura e deschisă" : "tura nu e deschisă încă"}</span></div></div>
    <div class="today-row"><div class="today-net"><span data-count="day-${esc(state.person)}-${t.date}" data-value="${t.net}">${lei(t.net)}</span><small>vânzări</small></div>${shiftRing(hrs, isToday, closed)}</div>
    ${bonusOn ? `<div class="levels"><div class="track"><i class="fill" style="--w:${pctBar.toFixed(2)}%"></i>
      ${levels.map((v, i) => `<span class="mark${t.net >= v ? " hit" : ""}" style="left:${(v / top * 100).toFixed(2)}%"><em>${i + 1}</em></span>`).join("")}</div>
      <div class="ticks">${levels.map((v) => `<span style="left:${(v / top * 100).toFixed(2)}%">${(v / 1000).toLocaleString("ro-MD")}k</span>`).join("")}</div></div>
    <p class="level-line">${lvl ? `🏆 <b>Nivel ${lvl}</b> · bonus <b class="gold">+${lei(lvl * B)}</b>` : "Primul nivel: " + lei(levels[0])}${closed ? (lvl ? " · felicitări! 🎉" : "") : next ? ` · mai ai <b>${lei(next - t.net)}</b> până la ${lei(next)} (+${B} L)` : " · nivel maxim! 🔥"}</p>` : ""}
    ${picked ? `<button type="button" class="back-today" data-day="${esc(t.date)}">${todayShift ? "← Înapoi la azi" : "Închide"}</button>` : ""}<div class="earn"><span class="earn-ico">${closed || !isToday ? "🎉" : "💸"}</span>${!isToday ? "În ziua asta ai câștigat" : closed ? "Azi ai câștigat" : "Azi câștigi"} <b class="gold">${lei(t.pay)}</b>${t.worked && lvl ? ` <span class="muted">(inclusiv bonus ${lei(t.bonus)})</span>` : ""}</div>
  </section>`;
  } else {
    todayHtml = `<section class="card today-card"><div class="row-head"><h2>Azi ești liberă 🌿</h2></div><p class="muted">${nextShift ? `Următoarea tură: <b>${esc(dayLabel(nextShift.date, { weekday: "long", day: "numeric", month: "long" }))}</b> la ${esc(nextShift.store)}, ${(() => { const h = shiftHours(nextShift.store, nextShift.date); return h ? hhmm(h[0]) + "–" + hhmm(h[1]) : ""; })()}.` : "Nu mai ai ture luna aceasta."}</p></section>`;
  }

  // calendar of my shifts
  const first = new Date(d.month + "-01T12:00:00Z"), daysIn = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7, byDate = new Map(shifts.map((x) => [x.date, x]));
  let cells = ""; for (let i = 0; i < offset; i++) cells += `<span class="cal-empty"></span>`;
  for (let n = 1; n <= daysIn; n++) {
    const iso = `${d.month}-${String(n).padStart(2, "0")}`, x = byDate.get(iso);
    const cls = !x ? "off" : !x.past ? "plan" : x.worked ? "worked l" + x.lvl : "missed";
    cells += `<button type="button" class="cal-day ${cls}${iso === d.today ? " today" : ""}${state.selected === iso ? " sel" : ""}" data-day="${iso}"><b>${n}</b>${x ? `<i>${x.past && x.worked && x.lvl ? "★".repeat(x.lvl) : shortStore(x.store)}</i>` : ""}</button>`;
  }
  const sx = state.selected && byDate.get(state.selected), sl = state.selected && dayLabel(state.selected, { weekday: "long", day: "numeric", month: "long" });
  const selHtml = !state.selected ? "Atinge o zi ca să vezi cât ai câștigat." : !sx ? `<b>${esc(sl)}</b> · zi liberă`
    : !sx.past ? `<b>${esc(sl)}</b> · tură planificată la ${esc(sx.store)}${(() => { const h = shiftHours(sx.store, sx.date); return h ? ", " + hhmm(h[0]) + "–" + hhmm(h[1]) : ""; })()}`
    : sx.worked ? `<b>${esc(sl)}</b> · ${esc(sx.store)} · vânzări ${lei(sx.net)} · câștig <b class="gold">${lei(sx.pay)}</b>${sx.lvl ? ` (bonus ${lei(sx.bonus)})` : ""}` : `<b>${esc(sl)}</b> · ${esc(sx.store)} · fără vânzări`;

  // team schedule (whole month); the same table renders next month read-only
  const nextHtml = nextMonthCard(d, state.person);
  const team = teamTable(d, d.month, d.schedule || [], state.person) + teamLegend(d, state.person);

  view.innerHTML = `
  <section class="greet"><span class="wave">👋</span><div><b>Salut, ${esc(niceName(name))}!</b><span>${esc(motto(d, todayShift, levels))}</span></div></section>
  <section class="card hero">
    <div class="mood-box"><span class="mood" aria-hidden="true">${mood(todayShift, levels)}</span>${dayPlanChip(d, todayShift)}</div>
    <span class="kicker">💰 Salariul de ${esc(monthName)}</span>
    <div class="big"><span data-count="salary-${esc(state.person)}" data-value="${total}">${lei(total)}</span></div>
    <p class="incl">${todayShift && todayShift.worked ? `📍 până azi, <b>inclusiv tura de azi</b> (${lei(todayShift.pay)} până acum, crește cu fiecare vânzare)` : `📍 până azi, ${esc(dayLabel(d.today, { day: "numeric", month: "long" }))}`}</p>
    <div class="parts">
      <span>✅ <b>${done.filter((x) => x.worked).length}</b> ${done.filter((x) => x.worked).length === 1 ? "tură lucrată" : "ture lucrate"}</span>
      <span>⏱️ <b>${fmtHours(workedHours(done.filter((x) => x.worked), d.today))}</b> lucrate</span>
      ${bonusOn ? `<span>🏆 din care bonus niveluri: <b class="gold">${lei(sum("bonus"))}</b></span>` : ""}
    </div>
    ${(() => {
      const paid = done.filter((x) => x.worked);
      if (!paid.length) return "";
      const max = Math.max(...paid.map((x) => x.pay || 0), 1);
      return `<details class="how" open><summary>Cum s-a adunat suma</summary>
        <ul class="how-list">${paid.slice().reverse().map((x, i) => `<li style="--i:${i}"><span class="hd">${esc(dayLabel(x.date, { weekday: "short", day: "numeric", month: "short" }).replace(/\./g, ""))}<small>${esc(shortStore(x.store))}</small></span><span class="hb"><i style="--w:${((x.pay || 0) / max * 100).toFixed(1)}%"></i></span><b>${lei(x.pay)}</b>${x.bonus ? `<em>+${lei(x.bonus)} 🏆</em>` : ""}</li>`).join("")}</ul>
        <div class="how-total"><span>${paid.length} ${paid.length === 1 ? "tură" : "ture"}</span><b>= ${lei(total)}</b></div>
      </details>`;
    })()}
    <p class="muted plan-line">${future.length ? `Mai ai <b>${future.length}</b> ${future.length === 1 ? "tură" : "ture"} în ${esc(monthName)}. Cu cât vinzi mai mult, cu atât câștigi mai mult.` : "Toate turele lunii sunt încheiate."}</p>
  </section>
  ${todayHtml}
  <section class="card">
    <div class="row-head"><h2>📅 Turele mele · ${esc(monthName)}</h2><span class="muted">${shifts.length} ture</span></div>
    <div class="cal-head">${["L", "M", "M", "J", "V", "S", "D"].map((x) => `<span>${x}</span>`).join("")}</div>
    <div class="cal">${cells}</div>
    <p class="sel-line">${selHtml}</p>
  </section>
  <section class="card"><div class="row-head"><h2>👯 Graficul echipei</h2></div>${team}</section>
  ${nextHtml}
  <p class="foot muted">Se actualizează singur la fiecare minut. Câștigul crește cu fiecare vânzare din tura ta${bonusOn ? `, plus ${B} L bonus pentru fiecare nivel atins` : ""}.</p>`;

  $("#updated").textContent = d.updatedAt ? "Actualizat " + new Date(d.updatedAt.replace(" ", "T") + "Z").toLocaleTimeString("ro-MD", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Chisinau" }) : "";
  animate();
  const tt = document.querySelector(".team th.t"); if (tt && !state.scrolled) { state.scrolled = true; tt.closest(".team-scroll").scrollLeft = tt.offsetLeft - 60; }
}

function animate() {
  document.querySelectorAll("[data-count]").forEach((el) => {
    const key = el.dataset.count, to = Number(el.dataset.value) || 0, from = state.shown.has(key) ? state.shown.get(key) : 0;
    state.shown.set(key, to);
    if (reduceMotion || from === to) { el.textContent = lei(to); return; }
    const t0 = performance.now(), dur = 1100;
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = lei(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  requestAnimationFrame(() => document.querySelectorAll(".fill").forEach((f) => f.classList.add("go")));
}

function celebrate() {
  if (reduceMotion) return;
  const box = $("#confetti");
  box.innerHTML = Array.from({ length: 60 }, (_, i) => `<i style="--x:${Math.random() * 100}vw;--d:${(Math.random() * 1.2 + 1.4).toFixed(2)}s;--r:${Math.round(Math.random() * 720)}deg;--c:${["#ffd400", "#22e6df", "#8b5cf6", "#34d399"][i % 4]}"></i>`).join("");
  setTimeout(() => { box.innerHTML = ""; }, 3200);
}

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-logout]")) { state.pin = ""; localStorage.removeItem("salary-pin"); sessionStorage.removeItem("salary-pin"); state.data = null; state.shown.clear(); state.lastLevel.clear(); load(); return; }
  const day = e.target.closest("[data-day]");
  if (day && !day.disabled) {
    state.selected = state.selected === day.dataset.day ? null : day.dataset.day; render();
    document.querySelector(".today-card")?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }
});
// PIN cells: each digit shows for a moment, then turns into a dot (like a phone).
let pinReveal = -1, pinTimer = null, pinShow = false;
function drawPin() {
  const el = document.getElementById("pin"), box = document.getElementById("pin-cells"); if (!el || !box) return;
  const v = el.value, n = 4;
  box.innerHTML = Array.from({ length: n }, (_, i) => {
    const ch = v[i];
    const cls = ch == null ? (i === v.length ? "cur" : "") : (pinShow || i === pinReveal ? "dig" : "dot");
    return `<i class="${cls}">${ch == null ? "" : pinShow || i === pinReveal ? esc(ch) : ""}</i>`;
  }).join("");
}
document.addEventListener("input", (e) => {
  if (e.target.id !== "pin") return;
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4);
  pinReveal = e.target.value.length - 1; clearTimeout(pinTimer);
  pinTimer = setTimeout(() => { pinReveal = -1; drawPin(); }, 700);
  document.querySelector(".pin-error")?.replaceChildren();
  drawPin();
  // 4 digits typed → try to enter right away.
  if (e.target.value.length === 4) { clearTimeout(pinTimer); pinReveal = -1; drawPin(); submitPin(); }
});
function submitPin() {
  const el = document.getElementById("pin"), pin = el?.value.trim();
  if (!pin || pin.length < 4 || state.checking) return;
  state.pin = pin; state.checking = true;
  (document.getElementById("pin-remember")?.checked ? localStorage : sessionStorage).setItem("salary-pin", pin);
  document.querySelector(".pin-box")?.classList.add("checking");
  load().finally(() => { state.checking = false; });
}
document.addEventListener("click", (e) => {
  if (e.target.id !== "pin-eye") return;
  e.preventDefault(); pinShow = !pinShow; e.target.classList.toggle("on", pinShow); drawPin(); document.getElementById("pin")?.focus();
});
document.addEventListener("focusin", (e) => { if (e.target.id === "pin") drawPin(); });

document.addEventListener("submit", (e) => {
  if (e.target.id !== "pin-form") return;
  e.preventDefault(); submitPin();
});

document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });

load();
setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
