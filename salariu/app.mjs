// Public salary page: pay grows with every sale. Data: magnet-sales-api ?action=salary
// (daily totals per store for the current month; no receipts or products).
const API = "https://magnet-sales-api.igdigori.workers.dev/?action=salary";
const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lei = (v) => Math.round(Number(v) || 0).toLocaleString("ro-MD") + " L";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (new URLSearchParams(location.search).has("embed")) document.documentElement.classList.add("embed");
const state = { data: null, person: localStorage.getItem("salary-person") || "", scrolled: false, selected: null, shown: new Map(), lastLevel: new Map(), error: "" };

async function load() {
  try {
    const res = await fetch(API, { cache: "no-store", headers: { Accept: "application/json" } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Nu s-au putut încărca datele.");
    state.data = data; state.error = "";
  } catch (err) { state.error = err.message; }
  render();
}

function levelOf(net, levels) { let l = 0; levels.forEach((v, i) => { if (net >= v) l = i + 1; }); return l; }
const dayLabel = (iso, opts) => new Intl.DateTimeFormat("ro-MD", { timeZone: "UTC", ...opts }).format(new Date(iso + "T12:00:00Z"));

const shortStore = (s) => s.replace(/^MAGNET\s*/i, "M");
function people() {
  const d = state.data, staff = d.staff || {};
  return Object.entries(staff).filter(([c]) => !(d.roles || {})[c]).filter(([c]) => (d.schedule || []).some((e) => e.code === c));
}
function renderTabs() {
  const list = state.data ? people() : [];
  $("#store-tabs").style.gridTemplateColumns = `repeat(${Math.max(1, list.length)},1fr)`;
  $("#store-tabs").innerHTML = list.map(([c, name]) => `<button type="button" data-person="${esc(c)}" aria-pressed="${c === state.person}">${esc(name)}</button>`).join("");
}

// Pay for one shift: fixed + % of that store's day sales + bonus per level.
function shiftPay(d, store, date, code) {
  const st0 = d.stores.find((x) => x.store === store); if (!st0) return null;
  const st = { ...st0, percent: d.percents?.[code] ?? st0.percent };
  const row = st.days.find((x) => x.date === date) || { net: 0, worked: false };
  const lvl = levelOf(row.net, d.levels), B = d.levelBonus ?? 25;
  return { st, net: row.net, worked: row.worked, lvl, fixed: st.daily, share: row.net * st.percent / 100, bonus: lvl * B, pay: row.worked ? st.daily + row.net * st.percent / 100 + lvl * B : 0 };
}

function render() {
  const view = $("#view");
  if (!state.data) { renderTabs(); if (state.error) view.innerHTML = `<section class="card"><h2>Momentan nu se pot afișa datele</h2><p class="muted">${esc(state.error)}</p></section>`; return; }
  const d = state.data, list = people();
  if (!list.some(([c]) => c === state.person)) state.person = list[0]?.[0] || "";
  renderTabs();
  if (!state.person) { view.innerHTML = `<section class="card"><h2>Graficul lunii nu e încă publicat</h2></section>`; return; }
  const name = d.staff[state.person], levels = d.levels, top = levels[levels.length - 1], B = d.levelBonus ?? 25;
  const mine = (d.schedule || []).filter((e) => e.code === state.person);
  const shifts = mine.map((e) => ({ ...e, past: e.date <= d.today, ...(e.date <= d.today ? shiftPay(d, e.store, e.date, e.code) : {}) }));
  const done = shifts.filter((x) => x.past), future = shifts.filter((x) => !x.past);
  const total = done.reduce((s, x) => s + (x.pay || 0), 0);
  const sum = (k) => done.reduce((s, x) => s + (x.worked ? x[k] : 0), 0);
  const monthName = dayLabel(d.today, { month: "long" });
  const todayShift = shifts.find((x) => x.date === d.today);
  const nextShift = future[0];

  let todayHtml;
  if (todayShift) {
    const t = todayShift, lvl = t.lvl, next = levels[lvl], pctBar = Math.min(100, t.net / top * 100);
    const prev = state.lastLevel.get(state.person); if (prev != null && lvl > prev) celebrate(); state.lastLevel.set(state.person, lvl);
    todayHtml = `<section class="card today-card">
    <div class="row-head"><h2>Azi · ${esc(t.store)}</h2><span class="muted">${t.worked ? "tura e deschisă" : "tura nu e deschisă încă"}</span></div>
    <div class="today-net"><span data-count="today-${esc(state.person)}" data-value="${t.net}">${lei(t.net)}</span><small>vânzări</small></div>
    <div class="levels"><div class="track"><i class="fill" style="--w:${pctBar.toFixed(2)}%"></i>
      ${levels.map((v, i) => `<span class="mark${t.net >= v ? " hit" : ""}" style="left:${(v / top * 100).toFixed(2)}%"><em>${i + 1}</em></span>`).join("")}</div>
      <div class="ticks">${levels.map((v) => `<span style="left:${(v / top * 100).toFixed(2)}%">${(v / 1000).toLocaleString("ro-MD")}k</span>`).join("")}</div></div>
    <p class="level-line">${lvl ? `🏆 <b>Nivel ${lvl}</b> · bonus <b class="gold">+${lei(lvl * B)}</b>` : "Primul nivel: " + lei(levels[0])}${next ? ` · mai ai <b>${lei(next - t.net)}</b> până la ${lei(next)} (+${B} L)` : " · nivel maxim! 🔥"}</p>
    <div class="earn">Azi câștigi <b class="gold">${lei(t.pay)}</b>${t.worked ? ` <span class="muted">(${lei(t.fixed)} + ${t.st.percent}% din vânzări${lvl ? " + bonus " + lei(t.bonus) : ""})</span>` : ""}</div>
  </section>`;
  } else {
    todayHtml = `<section class="card today-card"><div class="row-head"><h2>Azi ești liberă 🌿</h2></div><p class="muted">${nextShift ? `Următoarea tură: <b>${esc(dayLabel(nextShift.date, { weekday: "long", day: "numeric", month: "long" }))}</b> la ${esc(nextShift.store)}.` : "Nu mai ai ture luna aceasta."}</p></section>`;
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
    : !sx.past ? `<b>${esc(sl)}</b> · tură planificată la ${esc(sx.store)}`
    : sx.worked ? `<b>${esc(sl)}</b> · ${esc(sx.store)} · vânzări ${lei(sx.net)} · câștig <b class="gold">${lei(sx.pay)}</b>${sx.lvl ? ` (bonus ${lei(sx.bonus)})` : ""}` : `<b>${esc(sl)}</b> · ${esc(sx.store)} · fără vânzări`;

  // team schedule (whole month)
  const stores = [...new Set((d.schedule || []).map((e) => e.store))].sort();
  const sched = new Map((d.schedule || []).map((e) => [e.date + "|" + e.store, e.code]));
  const dates = Array.from({ length: daysIn }, (_, i) => `${d.month}-${String(i + 1).padStart(2, "0")}`);
  const team = `<div class="team-scroll"><table class="team"><thead><tr><th></th>${dates.map((x) => `<th class="${x === d.today ? "t" : ""}">${Number(x.slice(8))}<br><small>${esc(dayLabel(x, { weekday: "narrow" }))}</small></th>`).join("")}</tr></thead><tbody>${stores.map((st) => `<tr><th>${esc(shortStore(st))}</th>${dates.map((x) => { const c = sched.get(x + "|" + st) || ""; return `<td class="c-${c === "X" ? "x" : c === state.person ? "me" : c ? "o" : "n"}${x === d.today ? " t" : ""}">${c === "X" ? "–" : esc(c)}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="muted legend">${Object.entries({ ...d.staff, ...(d.roles || {}) }).map(([c, n]) => `<b>${esc(c)}</b> ${esc(n)}`).join(" · ")} · – închis</p>`;

  view.innerHTML = `
  <section class="card hero">
    <span class="kicker">Salariul de ${esc(monthName)} · ${esc(name)}</span>
    <div class="big"><span data-count="salary-${esc(state.person)}" data-value="${total}">${lei(total)}</span></div>
    <div class="parts">
      <span><b>${done.filter((x) => x.worked).length}</b> ture × fix = <b>${lei(sum("fixed"))}</b></span>
      <span>${d.percents?.[state.person] ?? ""}% din vânzări = <b>${lei(sum("share"))}</b></span>
      <span>🏆 bonus niveluri = <b class="gold">${lei(sum("bonus"))}</b></span>
    </div>
    <p class="muted plan-line">${future.length ? `Mai ai <b>${future.length}</b> ${future.length === 1 ? "tură" : "ture"} în ${esc(monthName)} — fiecare aduce minim ${[...new Set(future.map((x) => lei((d.stores.find((s) => s.store === x.store) || {}).daily)))].join(" / ")} + procent + bonus.` : "Toate turele lunii sunt încheiate."}</p>
  </section>
  ${todayHtml}
  <section class="card">
    <div class="row-head"><h2>Turele mele · ${esc(monthName)}</h2><span class="muted">${shifts.length} ture</span></div>
    <div class="cal-head">${["L", "M", "M", "J", "V", "S", "D"].map((x) => `<span>${x}</span>`).join("")}</div>
    <div class="cal">${cells}</div>
    <p class="sel-line">${selHtml}</p>
  </section>
  <section class="card"><div class="row-head"><h2>Graficul echipei</h2></div>${team}</section>
  <p class="foot muted">Se actualizează singur la fiecare minut. Câștigul unei ture = fix (MAGNET 1: 150 L, MAGNET 2: 200 L) + ${d.percents?.[state.person] ?? ""}% din vânzările magazinului în ziua respectivă + ${B} L pentru fiecare nivel atins.</p>`;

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
  const tab = e.target.closest("[data-person]");
  if (tab) { state.person = tab.dataset.person; localStorage.setItem("salary-person", state.person); state.selected = null; render(); return; }
  const day = e.target.closest("[data-day]");
  if (day && !day.disabled) { state.selected = state.selected === day.dataset.day ? null : day.dataset.day; render(); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });

load();
setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
