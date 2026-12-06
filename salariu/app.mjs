// Public salary page: pay grows with every sale. Data: magnet-sales-api ?action=salary
// (daily totals per store for the current month; no receipts or products).
const API = "https://magnet-sales-api.igdigori.workers.dev/?action=salary";
const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lei = (v) => Math.round(Number(v) || 0).toLocaleString("ro-MD") + " L";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (new URLSearchParams(location.search).has("embed")) document.documentElement.classList.add("embed");
const state = { data: null, store: localStorage.getItem("salary-store") || "", selected: null, shown: new Map(), lastLevel: new Map(), error: "" };

async function load() {
  try {
    const res = await fetch(API, { cache: "no-store", headers: { Accept: "application/json" } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Nu s-au putut încărca datele.");
    state.data = data; state.error = "";
    if (!state.data.stores.some((s) => s.store === state.store)) state.store = state.data.stores[0]?.store || "";
  } catch (err) { state.error = err.message; }
  render();
}

function levelOf(net, levels) { let l = 0; levels.forEach((v, i) => { if (net >= v) l = i + 1; }); return l; }
const dayLabel = (iso, opts) => new Intl.DateTimeFormat("ro-MD", { timeZone: "UTC", ...opts }).format(new Date(iso + "T12:00:00Z"));

function renderTabs() {
  const stores = state.data?.stores || [];
  $("#store-tabs").innerHTML = stores.map((s) => `<button type="button" data-store="${esc(s.store)}" aria-pressed="${s.store === state.store}">${esc(s.store)}</button>`).join("");
}

function render() {
  renderTabs();
  const view = $("#view");
  if (!state.data) { view.innerHTML = state.error ? `<section class="card"><h2>Momentan nu se pot afișa datele</h2><p class="muted">${esc(state.error)}</p></section>` : view.innerHTML; return; }
  const d = state.data, s = d.stores.find((x) => x.store === state.store);
  if (!s) return;
  const levels = d.levels, top = levels[levels.length - 1], B = d.levelBonus ?? 25;
  const bonusOf = (net) => levelOf(net, levels) * B;
  const todayRow = s.days.find((x) => x.date === d.today) || { date: d.today, net: 0, worked: false };
  const todayEarn = todayRow.worked ? s.daily + todayRow.net * s.percent / 100 + bonusOf(todayRow.net) : 0;
  const lvl = levelOf(todayRow.net, levels), next = levels[lvl];
  const pctBar = Math.min(100, todayRow.net / top * 100);
  const fixed = s.daysWorked * s.daily, share = s.monthNet * s.percent / 100, bonus = s.bonus ?? s.days.reduce((a, x) => a + (x.worked ? bonusOf(x.net) : 0), 0);
  const monthName = dayLabel(d.today, { month: "long" });

  // celebrate a new level reached while the page is open
  const prevLvl = state.lastLevel.get(s.store);
  if (prevLvl != null && lvl > prevLvl) celebrate();
  state.lastLevel.set(s.store, lvl);

  // calendar
  const first = new Date(d.month + "-01T12:00:00Z"), daysIn = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7;
  const byDate = new Map(s.days.map((x) => [x.date, x]));
  let cells = "";
  for (let i = 0; i < offset; i++) cells += `<span class="cal-empty"></span>`;
  for (let n = 1; n <= daysIn; n++) {
    const iso = `${d.month}-${String(n).padStart(2, "0")}`, row = byDate.get(iso), future = iso > d.today;
    const l = row?.worked ? levelOf(row.net, levels) : -1;
    cells += `<button type="button" class="cal-day ${future ? "future" : row?.worked ? "worked l" + l : "off"}${iso === d.today ? " today" : ""}${state.selected === iso ? " sel" : ""}" data-day="${iso}" ${future ? "disabled" : ""}><b>${n}</b>${row?.worked && l > 0 ? `<i>${"★".repeat(l)}</i>` : ""}</button>`;
  }
  const sel = state.selected && byDate.get(state.selected);
  const selHtml = state.selected ? (sel?.worked
    ? `<b>${esc(dayLabel(state.selected, { weekday: "long", day: "numeric", month: "long" }))}</b> · vânzări ${lei(sel.net)} · câștig <b class="gold">${lei(s.daily + sel.net * s.percent / 100 + bonusOf(sel.net))}</b>${levelOf(sel.net, levels) ? ` · nivel ${lei(levels[levelOf(sel.net, levels) - 1])}` : ""}`
    : `<b>${esc(dayLabel(state.selected, { weekday: "long", day: "numeric", month: "long" }))}</b> · zi fără tură`) : "Atinge o zi ca să vezi cât ai câștigat.";
  const counts = levels.map((v) => s.days.filter((x) => x.worked && x.net >= v).length);

  $("#view").innerHTML = `
  <section class="card hero">
    <span class="kicker">Salariul de ${esc(monthName)} · ${esc(s.store)}</span>
    <div class="big"><span data-count="salary-${esc(s.store)}" data-value="${s.salary}">${lei(s.salary)}</span></div>
    <div class="parts">
      <span><b>${s.daysWorked}</b> ${s.daysWorked === 1 ? "zi" : "zile"} × ${lei(s.daily)} = <b>${lei(fixed)}</b></span>
      <span><b>${s.percent}%</b> din ${lei(s.monthNet)} = <b>${lei(share)}</b></span>
      <span>🏆 bonus niveluri = <b class="gold">${lei(bonus)}</b> <small class="muted">(${B} L / nivel / zi)</small></span>
    </div>
  </section>

  <section class="card today-card">
    <div class="row-head"><h2>Azi</h2><span class="muted">${todayRow.worked ? "tura e deschisă" : "tura nu e deschisă încă"}</span></div>
    <div class="today-net"><span data-count="today-${esc(s.store)}" data-value="${todayRow.net}">${lei(todayRow.net)}</span><small>vânzări</small></div>
    <div class="levels">
      <div class="track"><i class="fill" style="--w:${pctBar.toFixed(2)}%"></i>
        ${levels.map((v, i) => `<span class="mark${todayRow.net >= v ? " hit" : ""}" style="left:${(v / top * 100).toFixed(2)}%"><em>${i + 1}</em></span>`).join("")}
      </div>
      <div class="ticks">${levels.map((v) => `<span style="left:${(v / top * 100).toFixed(2)}%">${(v / 1000).toLocaleString("ro-MD")}k</span>`).join("")}</div>
    </div>
    <p class="level-line">${lvl ? `🏆 <b>Nivel ${lvl}</b> atins · bonus <b class="gold">+${lei(lvl * B)}</b>` : "Primul nivel: " + lei(levels[0])}${next ? ` · mai ai <b>${lei(next - todayRow.net)}</b> până la ${lei(next)} (+${B} L)` : " · nivel maxim! 🔥"}</p>
    <div class="earn">Azi câștigi <b class="gold">${lei(todayEarn)}</b>${todayRow.worked ? ` <span class="muted">(${lei(s.daily)} + ${s.percent}% din vânzări${lvl ? " + bonus " + lei(lvl * B) : ""})</span>` : ""}</div>
  </section>

  <section class="card">
    <div class="row-head"><h2>Luna ${esc(monthName)}</h2><span class="muted">★ = nivel atins</span></div>
    <div class="cal-head">${["L", "M", "M", "J", "V", "S", "D"].map((x) => `<span>${x}</span>`).join("")}</div>
    <div class="cal">${cells}</div>
    <p class="sel-line">${selHtml}</p>
    <div class="level-stats">${levels.map((v, i) => `<span class="ls l${i + 1}"><b>${counts[i]}</b> ${counts[i] === 1 ? "zi" : "zile"} peste ${lei(v)}</span>`).join("")}</div>
  </section>
  <p class="foot muted">Se actualizează singur la fiecare minut. Salariul = zile lucrate × ${lei(s.daily)} + ${s.percent}% din vânzările lunii + ${B} L pentru fiecare nivel atins într-o zi.</p>`;

  $("#updated").textContent = d.updatedAt ? "Actualizat " + new Date(d.updatedAt.replace(" ", "T") + "Z").toLocaleTimeString("ro-MD", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Chisinau" }) : "";
  animate();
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
  const tab = e.target.closest("[data-store]");
  if (tab) { state.store = tab.dataset.store; localStorage.setItem("salary-store", state.store); state.selected = null; render(); return; }
  const day = e.target.closest("[data-day]");
  if (day && !day.disabled) { state.selected = state.selected === day.dataset.day ? null : day.dataset.day; render(); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });

load();
setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
