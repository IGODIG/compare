// Vânzări MAGNET — standalone sales app (tab "Azi" with live mode).
// Data comes from the magnet-sales-api Worker:
//   ?from=&to=            live from CloudShop (also saves new receipts to D1)
//   ?action=database      history from D1
//   ?action=goals         monthly goals from D1
//   ?action=diagnostics   password check

import { createEstimator, createRecentEstimator, combineEstimators, weekDates, monthDates, isoWeek } from "./estimates.mjs?v=2";

const API = "https://magnet-sales-api.igdigori.workers.dev/";
const HISTORY_START = "2024-01-01";
const KEY_STORAGE = "magnet-dashboard-key";
const LIVE_INTERVAL_MS = 60_000;
const BASELINE_WEEKS = 4;

const state = {
  tab: "home",
  store: "all",
  live: null,          // { transactions, fetchedAt }
  baseline: null,      // D1 transactions for the comparison window and month to date
  daily: null,         // D1 daily totals per store since HISTORY_START (for estimates)
  goals: null,
  schedule: null,
  scheduleError: "",
  seenReceipts: new Set(),
  freshReceipts: new Set(),
  loading: false,
  drawn: false,
  chart: null,
  openReceipt: null,
  error: "",
  timer: null,
  ticker: null,
  pay: { month: null, store: null, data: null, loading: false, error: "" },
};

const TABS = [
  ["home", "Home", '<path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9"/><path d="M9 20v-6h6v6"/>'],
  ["today", "Azi", '<path d="M3 12h4l3-8 4 16 3-8h4"/>'],
  ["sales", "Vânzări", '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>'],
  ["team", "Angajați", '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.3-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.6c2.6.2 4.3 1.9 5 5.4"/>'],
  ["plan", "Plan vânzări", '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>'],
  ["taxes", "Taxe", '<path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 6v.01M8 12v.01M8 18v.01"/>'],
  ["settings", "Setări", '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'],
];

// ---------- helpers ----------
const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lei = (v, digits = 0) => Number(v || 0).toLocaleString("ro-MD", { maximumFractionDigits: digits, minimumFractionDigits: digits }) + " L";
const num = (v) => Number(v || 0).toLocaleString("ro-MD", { maximumFractionDigits: 1 });
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(0) + "%");

function chisinauNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Chisinau", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const hour = p.hour === "24" ? "00" : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}` };
}
function addDays(iso, days) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function weekday(iso) { return new Date(iso + "T12:00:00Z").getUTCDay(); }
function minutes(time) { const [h, m] = String(time || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); }
function longDate(iso) {
  return new Intl.DateTimeFormat("ro-MD", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(iso + "T12:00:00Z"));
}
function weekdayPlural(iso) {
  return ["duminici", "zile de luni", "zile de marți", "zile de miercuri", "zile de joi", "zile de vineri", "sâmbete"][weekday(iso)];
}

function getKey() { return localStorage.getItem(KEY_STORAGE) || sessionStorage.getItem(KEY_STORAGE) || ""; }
function setKey(key, remember) {
  sessionStorage.setItem(KEY_STORAGE, key);
  if (remember) localStorage.setItem(KEY_STORAGE, key); else localStorage.removeItem(KEY_STORAGE);
}
function clearKey() { sessionStorage.removeItem(KEY_STORAGE); localStorage.removeItem(KEY_STORAGE); }

async function api(params, key = getKey()) {
  const url = new URL(API);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Accept: "application/json", "X-Dashboard-Key": key }, cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { const e = new Error(data.error || "Parolă incorectă."); e.auth = true; throw e; }
  if (!res.ok) throw new Error(data.error || "Eroare la încărcarea datelor (" + res.status + ").");
  return data;
}

// ---------- data ----------
async function loadBaseline() {
  const { date: today } = chisinauNow();
  const monthStart = today.slice(0, 8) + "01";
  const from = [addDays(today, -7 * BASELINE_WEEKS), monthStart].sort()[0];
  const to = addDays(today, -1);
  if (to < from) { state.baseline = []; return; }
  const data = await api({ from, to, action: "database" });
  state.baseline = data.transactions || [];
}
async function loadDaily() {
  const { date: today } = chisinauNow();
  const data = await api({ from: HISTORY_START, to: addDays(today, -1), action: "daily" });
  state.daily = data.days || [];
}
async function loadGoals() {
  try {
    const data = await api({ action: "goals" });
    state.goals = Object.fromEntries((data.goals || []).map((g) => [g.period, Number(g.amount)]));
  } catch (_) { state.goals = {}; }
}
async function loadSchedule(month = chisinauNow().date.slice(0, 7)) {
  const data = await api({ action: "schedule", month });
  state.schedule = { month, entries: data.schedule || [] };
  state.scheduleError = "";
}
async function loadLive() {
  const { date: today } = chisinauNow();
  const data = await api({ from: today, to: today });
  const tx = data.transactions || [];
  const keys = new Set(tx.map(receiptKey));
  state.freshReceipts = state.live ? new Set([...keys].filter((k) => !state.seenReceipts.has(k))) : new Set();
  state.seenReceipts = keys;
  state.live = { transactions: tx, fetchedAt: Date.now(), date: today };
}
const receiptKey = (t) => t.date + "|" + t.receipt + "|" + t.time + "|" + t.store;

async function refresh({ full = false } = {}) {
  if (state.loading) return;
  state.loading = true; state.error = "";
  renderLivePill();
  try {
    const jobs = [loadLive()];
    const { date: today } = chisinauNow();
    if (full || !state.baseline || (state.live && state.live.date !== today)) jobs.push(loadBaseline());
    if (full || !state.goals) jobs.push(loadGoals());
    if (full || !state.daily || (state.live && state.live.date !== today)) jobs.push(loadDaily().catch(() => { state.daily = []; }));
    const month = today.slice(0, 7);
    if (full || !state.schedule || state.schedule.month !== month) jobs.push(loadSchedule(month).catch((err) => { state.schedule = null; state.scheduleError = err.message; }));
    await Promise.all(jobs);
  } catch (err) {
    if (err.auth) { logout(err.message); return; }
    state.error = err.message;
  } finally {
    state.loading = false;
  }
  renderStoreFilter();
  render();
}

function startLive() {
  stopLive();
  state.timer = setInterval(() => { if (!document.hidden && (state.tab === "today" || state.tab === "home")) refresh(); }, LIVE_INTERVAL_MS);
  state.ticker = setInterval(renderLivePill, 5_000);
}
function stopLive() { clearInterval(state.timer); clearInterval(state.ticker); }

// ---------- filtering ----------
function storeMatch(t) { return state.store === "all" || t.store === state.store; }
function aggregate(rows) {
  const receipts = new Set(), out = { net: 0, gross: 0, returns: 0, items: 0, receipts: 0 };
  for (const t of rows) {
    const value = Math.abs(Number(t.price) || 0);
    if (t.type === "return") { out.returns += value; out.net -= value; }
    else { out.gross += value; out.net += value; if (!/card de reducere|^nr (orange|moldcell|unite)/i.test(String(t.product || "").trim())) out.items += Math.abs(Number(t.quantity) || 0); receipts.add(receiptKey(t)); }
  }
  out.receipts = receipts.size;
  out.avg = out.receipts ? out.gross / out.receipts : 0;
  return out;
}

// ---------- rendering ----------
function renderTabs() {
  const nav = $("#tabs");
  nav.innerHTML = TABS.map(([id, label, icon]) =>
    `<button type="button" data-tab="${id}" aria-current="${state.tab === id ? "page" : "false"}">` +
    `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>` +
    `<span>${label}</span></button>`).join("");
}
function renderStoreFilter() {
  const names = [...new Set([...(state.live?.transactions || []), ...(state.baseline || [])].map((t) => t.store).filter((s) => s && s !== "—"))].sort();
  const options = [["all", "Toate"], ...names.map((n) => [n, n.replace(/^MAGNET\s*/i, "MAGNET ")])];
  $("#store-filter").innerHTML = options.map(([v, l]) =>
    `<button type="button" data-store="${esc(v)}" aria-pressed="${state.store === v}">${esc(l)}</button>`).join("");
}
function renderLivePill() {
  const pill = $("#live-pill"), text = $("#live-text");
  if (!state.live && !state.loading) { pill.hidden = true; return; }
  pill.hidden = false;
  pill.classList.toggle("is-error", !!state.error);
  pill.classList.toggle("is-loading", state.loading);
  if (state.loading) { text.textContent = "Se actualizează…"; return; }
  if (state.error) { text.textContent = "Eroare · reîncearcă"; return; }
  const s = Math.round((Date.now() - state.live.fetchedAt) / 1000);
  text.textContent = "Live · " + (s < 10 ? "acum" : s < 60 ? `acum ${s} s` : `acum ${Math.round(s / 60)} min`);
}

function render() {
  renderTabs();
  renderLivePill();
  $("#filterbar").hidden = state.tab === "home" || state.tab === "sales" || state.tab === "team" || state.tab === "plan" || state.tab === "taxes" || state.tab === "settings" || !getKey();
  // Embedded pages live in iframes; keep them alive across live refreshes.
  if (state.tab === "sales" && $("#dash-frame")?.dataset.tab === state.tab) return;
  if (state.tab === "taxes" && $("#taxes-frame")?.dataset.tab === state.tab) return;
  const view = $("#view");
  if (state.tab === "home") view.innerHTML = renderHome();
  else if (state.tab === "today") { view.innerHTML = renderToday(); afterTodayRender(); }
  else if (state.tab === "plan") view.innerHTML = renderPlan();
  else if (state.tab === "settings") { view.innerHTML = renderSettings(); if (!state.pay.bonus && !state.pay.bonusLoading && !state.pay.bonusTried) loadBonus(); }
  else if (state.tab === "sales") { view.innerHTML = renderSalesFrame(); bindSalesFrame(); }
  else if (state.tab === "taxes") { view.innerHTML = renderTaxesFrame(); bindTaxesFrame(); }
  else if (state.tab === "team") { view.innerHTML = renderPayroll(); if (!state.pay.data && !state.pay.loading && !state.pay.error) loadPayroll(); }
  else { state.tab = "home"; view.innerHTML = renderHome(); }
}

// ---------- motion & interaction ----------
const prevValues = new Map();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (t) => 1 - Math.pow(1 - t, 3);
function animateCounts() {
  document.querySelectorAll("[data-count]").forEach((el) => {
    const key = el.dataset.count, to = Number(el.dataset.value) || 0, fmt = el.dataset.fmt === "lei" ? lei : num;
    const from = prevValues.has(key) ? prevValues.get(key) : 0;
    prevValues.set(key, to);
    if (key === "net" && prevValues.has("__net_seen") && to > from) {
      const badge = $("#net-delta");
      if (badge) { badge.textContent = "+" + lei(to - from); badge.hidden = false; badge.classList.remove("pop"); void badge.offsetWidth; badge.classList.add("pop"); }
    }
    if (key === "net") prevValues.set("__net_seen", 1);
    if (from === to || reduceMotion) { el.textContent = fmt(to); return; }
    const start = performance.now(), dur = 900;
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      el.textContent = fmt(from + (to - from) * ease(t));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
function afterTodayRender() {
  animateCounts();
  const ring = document.querySelector("[data-ring]");
  if (ring && !state.drawn) requestAnimationFrame(() => requestAnimationFrame(() => ring.style.setProperty("--p", ring.dataset.ring)));
  if (state.live) state.drawn = true;
  bindChartCursor();
}
function bindChartCursor() {
  const svg = $("#day-chart"), tip = $("#chart-tip"), cur = $("#chart-cursor"), c = state.chart;
  if (!svg || !c) return;
  const move = (ev) => {
    const box = svg.getBoundingClientRect();
    const px = (ev.clientX - box.left) / box.width * c.W;
    const i = Math.max(0, Math.min(c.steps.length - 1, Math.round((px - c.L) / c.pw * (c.steps.length - 1))));
    const xx = c.x(i), t = c.today[i], a = c.avg[i];
    cur.setAttribute("visibility", "visible");
    cur.querySelector("line").setAttribute("x1", xx); cur.querySelector("line").setAttribute("x2", xx);
    const ct = cur.querySelector(".c-today"), ca = cur.querySelector(".c-avg");
    if (t != null) { ct.setAttribute("cx", xx); ct.setAttribute("cy", c.y(t)); ct.style.display = ""; } else ct.style.display = "none";
    if (a != null) { ca.setAttribute("cx", xx); ca.setAttribute("cy", c.y(a)); ca.style.display = ""; } else ca.style.display = "none";
    const hh = String(Math.floor(c.steps[i] / 60)).padStart(2, "0") + ":" + String(c.steps[i] % 60).padStart(2, "0");
    tip.innerHTML = `<b>${hh}</b>${t != null ? `<span><i class="lg-today"></i>Azi ${lei(t)}</span>` : ""}${a != null ? `<span><i class="lg-avg"></i>Media ${lei(a)}</span>` : ""}${t != null && a ? `<span class="${t >= a ? "up" : "down"}">${pct((t / a - 1) * 100)}</span>` : ""}`;
    tip.hidden = false;
    const left = xx / c.W * box.width;
    tip.style.left = Math.max(8, Math.min(box.width - tip.offsetWidth - 8, left - tip.offsetWidth / 2)) + "px";
  };
  const leave = () => { cur.setAttribute("visibility", "hidden"); tip.hidden = true; };
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointerleave", leave);
}

// 'Vânzări' = the complete dashboard (same login), without the site header/footer.
// New stamp per app load: the embedded dashboard page is never served from the browser cache.
const FRAME_STAMP = Date.now().toString(36);
function renderSalesFrame() {
  return `<iframe id="dash-frame" data-tab="sales" class="dash-frame" src="../?dashboard&embed=1&r=${FRAME_STAMP}" title="Dashboard vânzări" loading="eager"></iframe>`;
}
function renderTaxesFrame() {
  return `<iframe id="taxes-frame" data-tab="taxes" class="dash-frame" src="../taxe/?embed=1" title="Taxe MAGNET" loading="eager"></iframe>`;
}
function bindTaxesFrame() {
  const frame = $("#taxes-frame");
  if (!frame) return;
  const fit = () => { try { const doc = frame.contentDocument; if (doc) frame.style.height = Math.max(720, doc.documentElement.scrollHeight) + "px"; } catch (_) {} };
  frame.addEventListener("load", () => {
    fit();
    try { new ResizeObserver(fit).observe(frame.contentDocument.body); } catch (_) {}
  });
}
function bindSalesFrame() {
  const frame = $("#dash-frame");
  if (!frame) return;
  const fit = () => {
    try { const doc = frame.contentDocument; if (doc) frame.style.height = Math.max(600, doc.documentElement.scrollHeight) + "px"; } catch (_) {}
  };
  frame.addEventListener("load", () => {
    fit();
    try {
      const doc = frame.contentDocument;
      new ResizeObserver(fit).observe(doc.body);
      // Links inside the dashboard that leave it open in the whole window.
      doc.addEventListener("click", (e) => { const a = e.target.closest("a[href]"); if (a && !a.target) { e.preventDefault(); location.href = a.href; } });
    } catch (_) {}
  });
}


function todayModel() {
  const { date: today, time: now } = chisinauNow();
  const liveRows = (state.live?.transactions || []).filter(storeMatch);
  const base = (state.baseline || []).filter(storeMatch);
  const nowMin = minutes(now);
  const wd = weekday(today);
  const sameDays = [];
  for (let w = 1; w <= BASELINE_WEEKS; w++) sameDays.push(addDays(today, -7 * w));
  const perDay = sameDays.map((d) => {
    const rows = base.filter((t) => t.date === d);
    return { date: d, rows, soFar: aggregate(rows.filter((t) => minutes(t.time) <= nowMin)).net, full: aggregate(rows).net };
  }).filter((d) => d.rows.length);
  const avgSoFar = perDay.length ? perDay.reduce((s, d) => s + d.soFar, 0) / perDay.length : null;
  const avgFull = perDay.length ? perDay.reduce((s, d) => s + d.full, 0) / perDay.length : null;
  const agg = aggregate(liveRows);
  const projection = avgFull != null && avgSoFar != null ? agg.net + Math.max(0, avgFull - avgSoFar) : null;

  // Cumulative by 15-minute step for chart: today vs average same weekday.
  const opening = Math.min(9 * 60, ...[...liveRows, ...perDay.flatMap((d) => d.rows)].map((t) => minutes(t.time)));
  const closing = Math.max(19 * 60, ...[...liveRows, ...perDay.flatMap((d) => d.rows)].map((t) => minutes(t.time)));
  const start = Math.floor(opening / 60) * 60, end = Math.ceil(closing / 60) * 60;
  const steps = [];
  for (let m = start; m <= end; m += 15) steps.push(m);
  const cum = (rows, m) => aggregate(rows.filter((t) => minutes(t.time) <= m)).net;
  const avgSeries = perDay.length ? steps.map((m) => perDay.reduce((s, d) => s + cum(d.rows, m), 0) / perDay.length) : [];
  const todaySeries = steps.filter((m) => m <= nowMin + 15).map((m) => cum(liveRows, m));

  // Store split today
  const stores = new Map();
  for (const t of liveRows) { const s = t.store || "—"; stores.set(s, (stores.get(s) || 0) + (t.type === "return" ? -1 : 1) * Math.abs(Number(t.price) || 0)); }

  // Receipts feed
  const receipts = new Map();
  for (const t of liveRows) {
    const k = receiptKey(t);
    if (!receipts.has(k)) receipts.set(k, { key: k, time: t.time, store: t.store, employee: t.employee, type: t.type, total: 0, lines: [] });
    const r = receipts.get(k);
    r.total += (t.type === "return" ? -1 : 1) * Math.abs(Number(t.price) || 0);
    r.lines.push(t);
  }
  const feed = [...receipts.values()].sort((a, b) => minutes(b.time) - minutes(a.time));

  // Month and goal
  const month = today.slice(0, 7);
  const monthNet = aggregate(base.filter((t) => t.date.startsWith(month))).net + agg.net;
  const goal = goalFor(month, state.store);
  const daysInMonth = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0).getDate();
  const daysLeft = daysInMonth - Number(today.slice(8, 10)) + 1;
  const neededPerDay = goal > monthNet ? (goal - monthNet) / daysLeft : 0;

  const est = estimatorFor(today, agg.net);
  const estToday = est ? est.estimatePeriod([today]).estimate : null;
  const estWeek = est ? { ...est.estimatePeriod(weekDates(today)), past: est.pastWeeks(today), week: isoWeek(today).week } : null;
  const estMonth = est ? { ...est.estimatePeriod(monthDates(today)), past: est.pastMonths(today) } : null;
  return { today, now, nowMin, wd, agg, avgSoFar, avgFull, projection, perDay, steps, avgSeries, todaySeries, stores, feed, monthNet, goal, daysLeft, neededPerDay, est, estToday, estWeek, estMonth };
}

// Estimates are built per store and added up, so a store opened this year
// (no past-year history) does not inflate the pace of the others.
function netByDateFor(store, today) {
  const rows = state.daily.filter((r) => store === "all" || r.store === store);
  const byDate = new Map();
  for (const r of rows) byDate.set(r.date, (byDate.get(r.date) || 0) + Number(r.net || 0));
  const first = rows.reduce((m, r) => (r.date < m ? r.date : m), today);
  for (let d = first; d < today; d = addDays(d, 1)) if (!byDate.has(d)) byDate.set(d, 0); // no sales = real zero
  return { byDate, first };
}
function storeEstimator(store, today, todayNet) {
  const { byDate, first } = netByDateFor(store, today);
  // Past-year comparison needs the same 8 weeks one year ago.
  const hasHistory = first <= addDays(today, -364 - 56);
  return { store, kind: hasHistory ? "history" : "recent", first, est: hasHistory ? createEstimator(byDate, today, todayNet) : createRecentEstimator(byDate, today, todayNet) };
}
function estimatorFor(today, todayNet) {
  if (!state.daily || !state.daily.length) return null;
  const liveByStore = new Map();
  for (const t of state.live?.transactions || []) liveByStore.set(t.store, (liveByStore.get(t.store) || 0) + (t.type === "return" ? -1 : 1) * Math.abs(Number(t.price) || 0));
  const stores = state.store !== "all" ? [state.store] : [...new Set(state.daily.map((r) => r.store))].filter((s) => s && s !== "—");
  const parts = stores.map((st) => storeEstimator(st, today, liveByStore.get(st) || 0));
  const combined = combineEstimators(parts);
  // Past-year references (same date, same week, same month) come from the shop total.
  const total = createEstimator(netByDateFor(state.store, today).byDate, today, todayNet);
  return { ...combined, trend: total.trend, dayBasis: total.dayBasis, pastWeeks: total.pastWeeks, pastMonths: total.pastMonths };
}
const shortDate = (iso) => iso.slice(8, 10) + "." + iso.slice(5, 7) + "." + iso.slice(0, 4);
const monthName = (iso, fmt = "long") => new Intl.DateTimeFormat("ro-MD", { month: fmt, timeZone: "UTC" }).format(new Date(iso.slice(0, 7) + "-15T12:00:00Z"));

function renderEstimates(m) {
  if (!m.est) return state.daily ? "" : `<section class="card o2 est-card"><h2>Estimări</h2><p class="muted">Se încarcă istoricul…</p></section>`;
  const dd = (iso) => new Intl.DateTimeFormat("ro-MD", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z")).replace(/\./g, "");
  // One comparison per year: the same weekday last year(s) (what a Monday sells vs a Monday).
  const refs = m.est.dayBasis(m.today), byYear = new Map();
  for (const r of refs) { const y = r.date.slice(0, 4); if (!byYear.has(y) || r.kind === "weekday") byYear.set(y, r); }
  const chip = (label, value, est) => {
    const d = value > 0 && est > 0 ? (est - value) / value * 100 : null;
    return `<span class="cmp"><small>${label}</small><b>${lei(value)}</b>${d != null ? `<em class="${d >= 0 ? "up" : "down"}">${d >= 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(0)}%</em>` : ""}</span>`;
  };
  const row = (label, hint, actual, estimate, chips, goal) => {
    const p = estimate > 0 ? Math.min(100, actual / estimate * 100) : 0;
    const g = goal && estimate ? Math.min(100, goal / Math.max(goal, estimate) * 100) : null;
    return `<div class="est-row">
      <div class="est-top"><div><span>${label}</span><small>${hint}</small></div><div class="est-val"><small>estimat</small><strong>~${lei(estimate)}</strong></div></div>
      <div class="est-bar"><i style="width:${p.toFixed(1)}%"></i>${g != null ? `<em style="left:${g.toFixed(1)}%" title="obiectiv"></em>` : ""}</div>
      <div class="est-meta"><span>realizat <b>${lei(actual)}</b></span>${goal ? `<span>obiectiv <b>${lei(goal)}</b></span>` : ""}</div>
      ${chips ? `<div class="cmp-list"><small class="cmp-label">Anii trecuți</small>${chips}</div>` : ""}
    </div>`;
  };
  const dayChips = [...byYear.values()].sort((a, b) => b.date.localeCompare(a.date)).map((r) => chip(dd(r.date) + " " + r.date.slice(0, 4), r.net, m.estToday)).join("");
  const yearChips = (list, est) => list.map((x) => chip(String(x.year), x.net, est)).join("");
  const how = m.est.parts.map((p) => p.kind === "history"
    ? `<li><b>${esc(p.store)}</b>: media acelorași zile din anii trecuți, ajustată cu ritmul de acum (${p.est.trend >= 1 ? "vinde cu " + Math.round((p.est.trend - 1) * 100) + "% mai mult" : "vinde cu " + Math.round((1 - p.est.trend) * 100) + "% mai puțin"} decât în aceleași săptămâni de anul trecut).</li>`
    : `<li><b>${esc(p.store)}</b>: magazin nou (din ${shortDate(p.first)}), deci media lui pe zi a săptămânii din ultimele 8 săptămâni.</li>`).join("");
  return `<section class="card o2 est-card">
    <div class="card-head"><h2>Estimări</h2><span class="muted est-sub">ce va ieși până la final, în ritmul de acum</span></div>
    ${row("Azi", esc(dd(m.today)), m.agg.net, m.estToday, dayChips)}
    ${row(`Săptămâna ${m.estWeek.week}`, "luni – duminică", m.estWeek.actual, m.estWeek.estimate, yearChips(m.estWeek.past, m.estWeek.estimate))}
    ${row(monthName(m.today).replace(/^./, (c) => c.toUpperCase()), `${m.daysLeft} zile rămase`, m.estMonth.actual, m.estMonth.estimate, yearChips(m.estMonth.past, m.estMonth.estimate), m.goal)}
    <details class="est-how"><summary>Cum se calculează?</summary><ul>${how}</ul><p>Totalul e suma magazinelor. ▲/▼ arată estimarea de acum față de anul respectiv.</p></details>
  </section>`;
}

function renderToday() {
  if (!state.live) {
    return state.error ? `<section class="card error-card"><h2>Nu s-au putut încărca datele</h2><p>${esc(state.error)}</p><button type="button" class="btn-primary" data-action="refresh">Reîncearcă</button></section>`
      : `<section class="card skeleton"><div></div><div></div><div></div></section>`;
  }
  const m = todayModel();
  const delta = m.avgSoFar ? (m.agg.net - m.avgSoFar) / m.avgSoFar * 100 : null;
  const deltaClass = delta == null ? "" : delta >= 0 ? "up" : "down";
  const goalPct = m.goal ? Math.min(100, m.monthNet / m.goal * 100) : 0;

  const hero = `
  <section class="card hero-card o1">
    <div class="hero-head"><span class="kicker">${esc(longDate(m.today))}</span><button type="button" class="link-btn" data-action="refresh">Actualizează</button></div>
    <div class="hero-value"><span data-count="net" data-value="${m.agg.net}" data-fmt="lei">${lei(m.agg.net)}</span><span class="delta-badge" id="net-delta" hidden></span></div>
    <div class="hero-sub">${m.avgSoFar != null
      ? `<b class="${deltaClass}">${pct(delta)}</b> față de media ultimelor ${m.perDay.length} ${weekdayPlural(m.today)} până la ${esc(m.now)} (${lei(m.avgSoFar)})`
      : "Nu există încă zile comparabile în istoric."}</div>
    <div class="hero-stats">
      <div><small>Bonuri</small><strong><span data-count="receipts" data-value="${m.agg.receipts}" data-fmt="num">${num(m.agg.receipts)}</span></strong></div>
      <div><small>Bon mediu</small><strong><span data-count="avg" data-value="${m.agg.avg}" data-fmt="lei">${lei(m.agg.avg)}</span></strong></div>
      <div><small>Produse</small><strong><span data-count="items" data-value="${m.agg.items}" data-fmt="num">${num(m.agg.items)}</span> buc</strong></div>
      <div><small>Estimat azi</small><strong>${m.estToday != null ? lei(m.estToday) : m.projection != null ? lei(m.projection) : "—"}</strong></div>
    </div>
  </section>`;

  const goal = `
  <section class="card goal-card o3">
    <div class="goal-ring" data-ring="${goalPct.toFixed(1)}" style="--p:${state.drawn ? goalPct.toFixed(1) : 0}"><span>${m.goal ? goalPct.toFixed(0) + "%" : "—"}</span></div>
    <div class="goal-body">
      <span class="kicker">Obiectiv ${esc(new Intl.DateTimeFormat("ro-MD", { month: "long", timeZone: "UTC" }).format(new Date(m.today + "T12:00:00Z")))}</span>
      <strong><span data-count="month" data-value="${m.monthNet}" data-fmt="lei">${lei(m.monthNet)}</span> <small>/ ${m.goal ? lei(m.goal) : "nesetat"}</small></strong>
      <p>${!m.goal ? "Setează obiectivul în tab-ul Plan." : m.monthNet >= m.goal ? "Obiectiv atins. 🎉" : `Rămân ${lei(m.goal - m.monthNet)} · ~${lei(m.neededPerDay)} pe zi în următoarele ${m.daysLeft} zile`}${m.estMonth && m.goal ? `<br>Estimarea lunii: <b class="${m.estMonth.estimate >= m.goal ? "up" : "down"}">~${lei(m.estMonth.estimate)}</b> (${pct((m.estMonth.estimate / m.goal - 1) * 100)} față de obiectiv)` : ""}</p>
    </div>
  </section>`;

  const chart = renderDayChart(m);

  const storeTotal = [...m.stores.values()].reduce((s, v) => s + Math.max(0, v), 0) || 1;
  const stores = state.store === "all" && m.stores.size > 1 ? `
  <section class="card o5">
    <h2>Pe magazine azi</h2>
    <div class="split">${[...m.stores.entries()].sort((a, b) => b[1] - a[1]).map(([s, v], i) =>
      `<div class="split-row"><span>${esc(s)}</span><div class="bar"><i class="c${i % 3}" style="width:${(Math.max(0, v) / storeTotal * 100).toFixed(1)}%"></i></div><b>${lei(v)}</b></div>`).join("")}</div>
  </section>` : "";

  const feed = `
  <section class="card o6">
    <div class="card-head"><h2>Ultimele vânzări</h2><span class="muted">${m.feed.length} bonuri azi</span></div>
    ${m.feed.length ? `<ol class="feed">${m.feed.slice(0, 20).map((r) => `
      <li class="${state.freshReceipts.has(r.key) ? "is-new" : ""}${r.type === "return" ? " is-return" : ""}${state.openReceipt === r.key ? " is-open" : ""}" data-receipt="${esc(r.key)}" tabindex="0" role="button" aria-expanded="${state.openReceipt === r.key}">
        <time>${esc(r.time)}</time>
        <div class="feed-main">
          <div class="feed-products">${r.lines.slice(0, 3).map((l) => esc(l.product) + (Number(l.quantity) > 1 ? ` <span>×${num(l.quantity)}</span>` : "")).join(" · ")}${r.lines.length > 3 ? ` <span>+${r.lines.length - 3}</span>` : ""}</div>
          <div class="feed-meta">${esc(r.store)} · ${esc(r.employee)}${r.type === "return" ? " · retur" : ""}</div>
        </div>
        <b>${lei(r.total)}</b>
        ${state.openReceipt === r.key ? `<div class="receipt-detail">${r.lines.map((l) => `<div><span>${esc(l.product)}</span><span>${num(l.quantity)} × ${lei(Math.abs(Number(l.price) || 0) / (Number(l.quantity) || 1))}</span><b>${lei(Math.abs(Number(l.price) || 0))}</b></div>`).join("")}<div class="receipt-foot"><span>Bon ${esc(r.lines[0]?.receipt || "")}</span><b>${lei(r.total)}</b></div></div>` : ""}
      </li>`).join("")}</ol>` : `<p class="muted">Încă nicio vânzare azi.</p>`}
  </section>`;

  const err = state.error ? `<div class="notice">⚠ ${esc(state.error)} Afișez ultimele date primite.</div>` : "";
  return err + `<div class="grid-today"><div class="col">${hero}${chart}${stores}</div><div class="col">${renderEstimates(m)}${goal}${feed}</div></div>`;
}

function renderDayChart(m) {
  if (!m.steps.length) return "";
  const W = 640, H = 220, L = 44, R = 10, T = 12, B = 26;
  const pw = W - L - R, ph = H - T - B;
  const max = Math.max(1, ...m.avgSeries, ...m.todaySeries) * 1.1;
  const x = (i) => L + (i / (m.steps.length - 1)) * pw;
  const y = (v) => T + ph - (Math.max(0, v) / max) * ph;
  const path = (series) => series.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1)).join("");
  const area = m.todaySeries.length ? path(m.todaySeries) + `L${x(m.todaySeries.length - 1).toFixed(1)},${(T + ph).toFixed(1)}L${x(0).toFixed(1)},${(T + ph).toFixed(1)}Z` : "";
  const hours = m.steps.map((s, i) => [s, i]).filter(([s]) => s % 120 === 0);
  const grid = [0.5, 1].map((p) => `<line x1="${L}" x2="${W - R}" y1="${y(max * p / 1.1).toFixed(1)}" y2="${y(max * p / 1.1).toFixed(1)}"/><text x="${L - 6}" y="${(y(max * p / 1.1) + 4).toFixed(1)}" text-anchor="end">${Math.round(max * p / 1.1 / 1000 * 10) / 10}k</text>`).join("");
  const nowIdx = m.todaySeries.length - 1;
  state.chart = { W, H, L, T, pw, ph, steps: m.steps, today: m.todaySeries, avg: m.avgSeries, x, y };
  return `
  <section class="card o4">
    <div class="card-head"><h2>Cum merge ziua</h2><div class="legend"><span><i class="lg-today"></i>Azi</span><span><i class="lg-avg"></i>Media ${esc(weekdayPlural(m.today))}</span></div></div>
    <svg class="day-chart${state.drawn ? "" : " draw"}" id="day-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vânzări cumulate azi față de media zilelor similare">
      <defs><linearGradient id="todayFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd400" stop-opacity=".35"/><stop offset="1" stop-color="#ffd400" stop-opacity="0"/></linearGradient></defs>
      <g class="grid">${grid}</g>
      ${m.avgSeries.length ? `<path class="avg-line" d="${path(m.avgSeries)}"/>` : ""}
      ${area ? `<path d="${area}" fill="url(#todayFill)"/><path class="today-line" pathLength="1" d="${path(m.todaySeries)}"/>` : ""}
      ${nowIdx >= 0 ? `<circle class="now-dot" cx="${x(nowIdx).toFixed(1)}" cy="${y(m.todaySeries[nowIdx]).toFixed(1)}" r="5"/>` : ""}
      <g class="cursor" id="chart-cursor" visibility="hidden"><line y1="${T}" y2="${T + ph}"/><circle class="c-today" r="5"/><circle class="c-avg" r="4"/></g>
      <rect class="hit" x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"/>
      <g class="axis">${hours.map(([s, i]) => `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === m.steps.length - 1 ? "end" : "middle"}">${String(s / 60).padStart(2, "0")}:00</text>`).join("")}</g>
    </svg>
    <div class="chart-tip" id="chart-tip" hidden></div>
  </section>`;
}

// Goals: per store as "<period>@<store>" (month-specific, else the store's
// default). The total is the sum of the stores; without store goals, the
// shop-wide goal is used.
function storeGoal(ym, store) {
  const g = state.goals || {};
  return g[ym + "@" + store] ?? g["default@" + store] ?? 0;
}
function goalStores() {
  return [...new Set(Object.keys(state.goals || {}).filter((k) => k.includes("@")).map((k) => k.split("@")[1]))];
}
function goalFor(ym, store = "all") {
  if (!state.goals) return 0;
  if (store !== "all") return storeGoal(ym, store);
  const stores = goalStores();
  if (stores.length) return stores.reduce((s, st) => s + storeGoal(ym, st), 0);
  return state.goals[ym] ?? state.goals.default ?? 0;
}
function knownStores() {
  const names = new Set(goalStores());
  for (const r of state.daily || []) if (r.store && r.store !== "—") names.add(r.store);
  for (const t of state.live?.transactions || []) if (t.store && t.store !== "—") names.add(t.store);
  return [...names].sort((a, b) => a.localeCompare(b, "ro"));
}
function monthNetByStore(ym, today) {
  const by = new Map();
  for (const r of state.daily || []) if (r.date.startsWith(ym) && r.date < today) by.set(r.store, (by.get(r.store) || 0) + Number(r.net || 0));
  for (const t of state.live?.transactions || []) by.set(t.store, (by.get(t.store) || 0) + (t.type === "return" ? -1 : 1) * Math.abs(Number(t.price) || 0));
  return by;
}

// ---------- Angajați: pontaj + calcul salariu (protejat) ----------
// A store day is worked when it has receipts. Day pay = fixed + % of the store's
// day sales + 25 L per level; split equally if several consultants sold that day.
async function loadPayroll() {
  const p = state.pay;
  p.month ||= chisinauNow().date.slice(0, 7);
  p.loading = true; p.error = "";
  try { [p.data, p.bonus] = await Promise.all([api({ action: "payroll", month: p.month }), api({ action: "bonus" }).catch(() => null)]); }
  catch (err) { p.error = err.message; p.data = null; }
  p.loading = false;
  if (state.tab === "team") render();
}
function payrollModel(data, store) {
  // Who worked = who sold in CloudShop (seller account on the receipts), mapped to
  // the staff list from Setări (name + aliases). Admins are shown, never paid.
  const rule = data.rules[store] || { daily: 0, percent: 0 }, levels = data.levels, B = data.levelBonus;
  const norm = (x) => String(x || "").trim().toUpperCase();
  const idx = new Map();
  for (const p of data.staffList || []) for (const n of [p.name, ...(p.aliases || [])]) if (n) idx.set(norm(n), p);
  const byDay = new Map();
  const codes = new Map((data.staffList || []).map((p) => [p.code, p]));
  const plan = new Map((data.schedule || []).filter((e) => e.store === store).map((e) => [e.date, e.code]));
  for (const r of data.rows.filter((r) => r.store === store)) {
    if (!byDay.has(r.date)) byDay.set(r.date, { date: r.date, net: 0, people: [] });
    const d = byDay.get(r.date); d.net += Number(r.net) || 0;
    if (Number(r.receipts) > 0) {
      let st = idx.get(norm(r.employee));
      // Shared till account → the person in the schedule for that day.
      if (st?.shared && codes.get(plan.get(r.date))) st = codes.get(plan.get(r.date));
      d.people.push({ name: st?.name || r.employee || "—", admin: st?.role === "admin" || st?.role === "extra", pct: st?.percent ?? rule.percent, net: Number(r.net) || 0, receipts: Number(r.receipts), first: r.first, last: r.last });
    }
  }
  // Pay follows who actually sold (CloudShop). The schedule is only the plan:
  // when it says someone else, the day is flagged so the schedule can be updated.
  const byCode = new Map((data.staffList || []).map((p) => [p.code, p]));
  const sched = new Map((data.schedule || []).filter((e) => e.store === store).map((e) => [e.date, e.code]));
  for (const d of byDay.values()) {
    const p = byCode.get(sched.get(d.date)); if (!p || !d.people.length) continue;
    if (!d.people.every((q) => q.name === p.name)) d.mismatch = p.name;
    const merged = new Map(); for (const q of d.people) { const m = merged.get(q.name); if (m) { m.net += q.net; m.receipts += q.receipts; m.first = [m.first, q.first].sort()[0]; m.last = [m.last, q.last].sort()[1]; } else merged.set(q.name, { ...q }); }
    d.people = [...merged.values()];
  }
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).filter((d) => d.people.length);
  const emp = new Map();
  for (const d of days) {
    d.level = levels.filter((v) => d.net >= v).length;
    const paidPeople = d.people.filter((q) => !q.admin), n = paidPeople.length;
    d.admin = n === 0;
    d.fixed = d.share = d.bonus = d.pay = 0;
    for (const q of paidPeople) {
      const fixed = rule.daily / n, share = d.net * q.pct / 100 / n, bonus = d.level * B / n;
      d.fixed += fixed; d.share += share; d.bonus += bonus; d.pay += fixed + share + bonus;
      if (!emp.has(q.name)) emp.set(q.name, { name: q.name, days: 0, shared: 0, own: 0, fixed: 0, share: 0, bonus: 0, pay: 0 });
      const e = emp.get(q.name); e.days += 1; if (n > 1) e.shared += 1; e.own += q.net;
      e.fixed += fixed; e.share += share; e.bonus += bonus; e.pay += fixed + share + bonus;
    }
  }
  const paid = days.filter((d) => !d.admin);
  const sum = (k) => paid.reduce((s, d) => s + d[k], 0);
  return { rule, B, days, paidDays: paid.length, employees: [...emp.values()].sort((a, b) => b.pay - a.pay), total: { net: sum("net"), fixed: sum("fixed"), share: sum("share"), bonus: sum("bonus"), pay: sum("pay") } };
}
function renderPayroll() {
  const p = state.pay, d = p.data;
  const month = p.month || chisinauNow().date.slice(0, 7);
  const monthLabel = new Intl.DateTimeFormat("ro-MD", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "-15T12:00:00Z"));
  // Schedules can be planned up to 3 months ahead.
  const maxMonth = (() => { const [y, m] = chisinauNow().date.slice(0, 7).split("-").map(Number); return new Date(Date.UTC(y, m + 2, 1)).toISOString().slice(0, 7); })();
  const isCurrent = month >= maxMonth;
  if (d && !d.rules[p.store]) p.store = Object.keys(d.rules)[0];
  const head = `<section class="card pay-head">
    <div class="pay-month"><button type="button" class="pay-nav" data-pay-month="-1" aria-label="Luna trecută">‹</button><b>${esc(monthLabel)}</b><button type="button" class="pay-nav" data-pay-month="1" ${isCurrent ? "disabled" : ""} aria-label="Luna următoare">›</button></div>
    ${d ? `<div class="pay-stores">${Object.keys(d.rules).map((st) => `<button type="button" data-pay-store="${esc(st)}" aria-pressed="${st === p.store}">${esc(st)}</button>`).join("")}</div>` : ""}
    <a class="pay-public" href="../salariu/" target="_blank" rel="noopener">Pagina consultanților ↗</a>
  </section>`;
  if (p.loading || (!d && !p.error)) return head + `<section class="card"><p class="muted">Se calculează pontajul…</p></section>`;
  if (p.error) return head + `<section class="card"><p>${esc(p.error)}</p></section>`;
  if (!d.rules[p.store]) p.store = Object.keys(d.rules)[0];
  if (month > chisinauNow().date.slice(0, 7)) return head + `<section class="card"><p class="muted" style="margin:0">Luna nu a început încă: aici faci graficul din timp. Consultanții îl văd pe pagina lor ca „luna viitoare”.</p></section>` + renderScheduleEditor(d);
  const m = payrollModel(d, p.store), r = m.rule;
  const dl = (iso) => new Intl.DateTimeFormat("ro-MD", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z"));
  const hm = (t) => (t || "").slice(0, 5);
  const empRows = m.employees.map((e) => `<tr><td><b>${esc(e.name)}</b>${e.shared ? `<small>${e.shared} ${e.shared === 1 ? "zi împărțită" : "zile împărțite"}</small>` : ""}</td><td data-l="Zile">${e.days}</td><td data-l="Fix">${lei(e.fixed)}</td><td data-l="%">${lei(e.share)}</td><td data-l="Bonus">${lei(e.bonus)}</td><td data-l="De plată"><b class="pay-amt">${lei(e.pay)}</b></td></tr>`).join("");
  const dayRows = m.days.slice().reverse().map((x) => `<tr><td><b>${esc(dl(x.date))}</b></td><td>${x.people.map((q) => `${esc(q.name)}${q.admin ? ' <em class="adm-tag">Admin</em>' : ""} <small>${hm(q.first)}–${hm(q.last)}</small>`).join("")}${x.mismatch ? `<small class="mismatch">⚠ în grafic: ${esc(x.mismatch)}</small>` : ""}</td><td class="num">${lei(x.net)}</td><td class="num">${d.bonusEnabled !== false && x.level ? "★".repeat(x.level) : "—"}</td><td class="num">${x.admin ? '<small class="muted">Admin</small>' : `<b>${lei(x.pay)}</b>`}</td></tr>`).join("");
  return head + `
  <section class="card">
    <div class="pay-total"><span>Total salarii ${esc(p.store)}</span><b>${lei(m.total.pay)}</b><small>${m.paidDays} zile × ${lei(r.daily)} + % din ${lei(m.total.net)}${d.bonusEnabled === false ? "" : " + bonus " + lei(m.total.bonus)}</small></div>
    <div class="table-wrap"><table class="pay-table"><thead><tr><th>Consultant</th><th>Zile</th><th>Fix</th><th>%</th><th>Bonus</th><th>De plată</th></tr></thead><tbody>${empRows || `<tr><td colspan="6" class="muted">Nicio tură în luna aceasta.</td></tr>`}</tbody></table></div>
    <p class="muted pay-note">Cine a lucrat se ia din CloudShop (contul de pe bonuri); la contul comun al casei (Masha) se ia din grafic. ⚠ = graficul arăta altă persoană în ziua aceea. Câștigul zilei = ${lei(r.daily)} fix magazin + procentul consultantului (${(d.staffList || []).filter((q) => q.role !== "admin" && q.role !== "extra").map((q) => esc(q.name) + " " + (q.percent ?? r.percent) + "%").join(", ")}) din vânzările magazinului${d.bonusEnabled === false ? ". Bonusul pe niveluri e dezactivat (Setări)." : ` + ${m.B} L / nivel (${d.levels.map((v) => v / 1000 + "k").join(", ")}).`} Dacă în aceeași zi au vândut doi consultanți, câștigul zilei se împarte egal.</p>
  </section>
  <section class="card">
    <h2 class="pay-h">Pontaj · ${esc(p.store)}</h2>
    <div class="table-wrap"><table class="pay-days"><thead><tr><th>Zi</th><th>Consultant · tura</th><th class="num">Vânzări</th><th class="num">Nivel</th><th class="num">Câștig</th></tr></thead><tbody>${dayRows}</tbody></table></div>
  </section>
  ${renderScheduleEditor(d)}`;
}
const SCHED_CYCLE = (staff) => [...Object.keys(staff), "X", ""];
async function loadBonus() {
  // Load once per visit; an error must not trigger another load on every render.
  state.pay.bonusLoading = true; state.pay.bonusTried = true;
  try {
    const [b, p, st] = await Promise.all([api({ action: "bonus" }), api({ action: "staff-pins" }).catch(() => null), api({ action: "staff" }).catch(() => null)]);
    state.pay.staffCfg = Array.isArray(st?.staff) ? st : null;
    state.pay.bonus = Array.isArray(b?.levels) ? b : null;
    state.pay.pins = p?.staff ? p : null;
  } catch (err) { state.pay.bonusMsg = err.message; }
  state.pay.bonusLoading = false;
  if (state.tab === "settings") render();
}
function renderPins() {
  const p = state.pay.pins; if (!p) return "";
  return `<section class="card"><div class="card-head"><h2 class="pay-h">PIN consultanți</h2></div>
    <p class="muted pay-note" style="margin:0 0 10px">Fiecare consultant intră pe pagina de salariu cu PIN-ul lui (4 cifre) și vede doar salariul lui. PIN-ul se salvează criptat: nu se poate citi înapoi, doar schimba.</p>
    <div class="pin-rows">${Object.entries(p.staff).map(([c, n]) => `<form class="pin-row" data-pin-code="${esc(c)}">
      <b>${esc(n)}</b><span class="pin-state ${p.set[c] ? "ok" : ""}">${p.set[c] ? "PIN setat" : "fără PIN"}</span>
      <input name="pin" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" minlength="4" placeholder="${p.set[c] ? "PIN nou (4 cifre)" : "setează PIN (4 cifre)"}" title="Exact 4 cifre" required>
      <button type="submit" class="btn-primary">Salvează</button>
      ${p.set[c] ? `<button type="button" class="btn-ghost" data-pin-remove="${esc(c)}">Șterge</button>` : ""}
    </form>`).join("")}</div>
    <p class="muted" id="pin-status">${esc(state.pay.pinMsg || "")}</p>
  </section>`;
}
async function savePin(body) {
  const res = await fetch(API + "?action=staff-pins", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-Dashboard-Key": getKey() }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || "Eroare " + res.status);
  state.pay.pins = j;
}
function renderStaff() {
  const c = state.pay.staffCfg; if (!c) return "";
  const rows = state.pay.staffDraft ||= c.staff.map((p) => ({ ...p, aliases: (p.aliases || []).join(", ") }));
  const sellers = c.sellers || [];
  const known = new Set(rows.flatMap((p) => [p.name, ...String(p.aliases).split(",")].map((x) => x.trim().toUpperCase())));
  const unmapped = sellers.filter((x) => x.name && !known.has(String(x.name).toUpperCase()));
  return `<section class="card"><div class="card-head"><h2 class="pay-h">Consultanți</h2></div>
    <p class="muted pay-note" style="margin:0 0 10px">Lista vine automat din CloudShop: orice cont care vinde apare aici, în pontaj și pe pagina consultanților, cu numele din CloudShop. Aici setezi doar procentul, nivelul, cine e Admin și conturile vechi (ex. CONSULTANT → MASHA).</p>
    <datalist id="cs-sellers">${sellers.map((x) => `<option value="${esc(x.name)}">`).join("")}</datalist>
    <form id="staff-form" class="staff-rows">
      ${rows.map((p, i) => `<div class="staff-row${p.auto ? " auto" : ""}" data-i="${i}">${p.auto ? `<span class="auto-tag">nou din CloudShop</span>` : ""}
        <label><small>Cont CloudShop</small><input name="name" list="cs-sellers" value="${esc(p.name)}" required></label>
        <label class="s-code"><small>Literă grafic</small><input name="code" maxlength="1" value="${esc(p.code)}" required></label>
        <label class="s-role"><small>Rol</small><select name="role"><option value="consultant"${p.role !== "admin" && p.role !== "extra" ? " selected" : ""}>Consultant</option><option value="admin"${p.role === "admin" ? " selected" : ""}>Admin · fără salariu</option><option value="extra"${p.role === "extra" ? " selected" : ""}>Opțional · fără salariu</option></select></label>
        <label class="s-pct"><small>% din vânzări</small><input name="percent" type="number" min="0" max="50" step="0.5" value="${esc(p.percent ?? "")}" placeholder="% magazin"></label>
        <label class="s-lvl"><small>Nivel</small><input name="level" value="${esc(p.level || "")}" placeholder="junior / middle"></label>
        <label class="s-alias"><small>Și conturile (vechi)</small><input name="aliases" value="${esc(p.aliases)}" placeholder="ex. CONSULTANT"></label>
        <label class="s-shared"><input type="checkbox" name="shared"${p.shared ? " checked" : ""}> <span>Cont comun al casei — ziua se dă după grafic</span></label>
        <button type="button" class="btn-ghost s-del" data-staff-del="${i}" aria-label="Șterge">✕</button>
      </div>`).join("")}
      <div class="staff-actions"><button type="button" class="btn-ghost" data-staff-add>+ Adaugă persoană</button><button type="submit" class="btn-primary">Salvează consultanții</button></div>
    </form>
    <p class="muted" id="staff-status">${esc(state.pay.staffMsg || "")}</p>
  </section>`;
}
function readStaffForm() {
  return [...document.querySelectorAll("#staff-form .staff-row")].map((r) => ({
    name: r.querySelector("[name=name]").value, code: r.querySelector("[name=code]").value, role: r.querySelector("[name=role]").value,
    percent: r.querySelector("[name=percent]").value, level: r.querySelector("[name=level]").value, aliases: r.querySelector("[name=aliases]").value, shared: r.querySelector("[name=shared]").checked,
  }));
}
function renderSettings() {
  return `${renderStaff()}
  ${renderBonusSettings()}
  ${renderPins()}
  <section class="card"><div class="card-head"><h2 class="pay-h">Pagini</h2></div>
    <div class="settings-links">
      <a href="../salariu/" target="_blank" rel="noopener">Pagina consultanților ↗<small>salariu și grafic, fără parolă</small></a>
      <a href="../">Site-ul MAGNET<small>START · COMPARE · POWER · AUTO · WIRELESS</small></a>
      <button type="button" data-tab="team">Grafic și pontaj<small>în tabul Angajați</small></button>
    </div>
  </section>`;
}
function renderBonusSettings() {
  const b = state.pay.bonus;
  if (!b) return `<section class="card"><h2 class="pay-h">Sistem de bonus</h2><p class="muted">${state.pay.bonusLoading ? "Se încarcă…" : "Setările nu sunt disponibile încă — Worker-ul din Cloudflare trebuie actualizat (Deploy)." + (state.pay.bonusMsg ? " (" + esc(state.pay.bonusMsg) + ")" : "")}</p>${state.pay.bonusLoading ? "" : `<button type="button" class="btn-ghost" data-action="retry-settings">Reîncearcă</button>`}</section>`;
  return `<section class="card bonus-card">
    <div class="card-head"><h2 class="pay-h">Sistem de bonus</h2></div>
    <form id="bonus-form" class="bonus-form">
      <label class="switch"><input type="checkbox" name="enabled" ${b.enabled ? "checked" : ""}><i></i><span>${b.enabled ? "Activ" : "Dezactivat"}</span></label>
      <label><small>Praguri pe zi (L), separate prin virgulă</small><input name="levels" inputmode="numeric" value="${esc(b.levels.join(", "))}"></label>
      <label><small>Bonus pentru fiecare prag atins (L)</small><input name="amount" type="number" min="0" step="5" value="${esc(b.amount)}"></label>
      <button type="submit" class="btn-primary">Salvează bonusul</button>
      <span class="muted" id="bonus-status">${esc(state.pay.bonusMsg || "")}</span>
    </form>
    <p class="muted pay-note">Dezactivat: nu se mai adaugă bonus la salariu, iar pe pagina consultanților dispar nivelurile și bonusul. Se aplică imediat la toată luna afișată.</p>
  </section>`;
}
function renderScheduleEditor(d) {
  const p = state.pay; p.edit ||= {};
  const daysIn = new Date(Date.UTC(+d.month.slice(0, 4), +d.month.slice(5, 7), 0)).getUTCDate();
  const dates = Array.from({ length: daysIn }, (_, i) => `${d.month}-${String(i + 1).padStart(2, "0")}`);
  const base = new Map((d.schedule || []).map((e) => [e.date + "|" + e.store, e.code]));
  const val = (k) => (k in p.edit ? p.edit[k] : base.get(k) || "");
  const wd = (x) => new Intl.DateTimeFormat("ro-MD", { weekday: "narrow", timeZone: "UTC" }).format(new Date(x + "T12:00:00Z"));
  const dirty = Object.keys(p.edit).length;
  const dow = (x) => new Date(x + "T12:00:00Z").getUTCDay();
  const gap = (x, tag) => (dow(x) === 1 && x.slice(8) !== "01" ? `<${tag} class="gap"></${tag}>` : "");
  const dcl = (x) => [dow(x) === 0 || dow(x) === 6 ? "we" : "", dow(x) === 1 && x.slice(8) !== "01" ? "wk" : ""].filter(Boolean).join(" ");
  return `<section class="card">
    <div class="card-head"><h2 class="pay-h">Grafic · ${esc(d.month)}</h2></div>
    <p class="muted pay-note" style="margin:0 0 8px">Atinge o căsuță ca să schimbi: ${Object.entries(d.staff).map(([c, n]) => `<b>${esc(c)}</b> ${esc(n)}`).join(" → ")} → <b>–</b> închis → gol. Program: M1 Ma–V 09–17, S–L 09–15 · M2 10–19.</p>
    <div class="sched-scroll"><table class="sched"><thead><tr><th></th>${dates.map((x) => gap(x, "th") + `<th class="${dcl(x)}">${+x.slice(8)}<br><small>${esc(wd(x))}</small></th>`).join("")}</tr></thead>
    <tbody>${Object.keys(d.rules).map((st) => `<tr><th>${esc(st.replace(/^MAGNET\s*/, "M"))}</th>${dates.map((x) => { const k = x + "|" + st, c = val(k); return gap(x, "td") + `<td class="${dcl(x)}"><button type="button" data-sched="${esc(k)}" class="sc-${c === "X" ? "x" : c ? c : "n"}${k in p.edit ? " ch" : ""}">${c === "X" ? "–" : esc(c)}</button></td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
    <div class="sched-actions"><button type="button" class="btn-ghost" data-sched-copy>Copiază luna precedentă</button><button type="button" class="btn-ghost" data-sched-clear>Golește</button><button type="button" class="btn-primary" data-sched-save ${dirty ? "" : "disabled"}>Salvează graficul${dirty ? ` (${dirty})` : ""}</button><span id="sched-status" class="muted">${esc(p.schedMsg || "")}</span></div>
  </section>`;
}


// ---------- Home: store-level operating pace ----------
function homeStoreHours(store, iso) {
  const wd = weekday(iso);
  if (/MAGNET\s*1/i.test(store)) return (wd >= 2 && wd <= 5) ? [9, 17] : [9, 15];
  if (/MAGNET\s*2/i.test(store)) return [10, 19];
  return null;
}
function homeScheduleCode(store, iso) {
  const e = (state.schedule?.entries || []).find((x) => x.date === iso && x.store === store);
  return e ? String(e.code ?? "") : "";
}
function homeIsScheduled(store, iso) {
  const code = homeScheduleCode(store, iso);
  return !!code && code !== "X";
}
function homeMonthNet(store, month, today) {
  let total = 0;
  for (const r of state.daily || []) if (r.store === store && r.date.startsWith(month) && r.date < today) total += Number(r.net || 0);
  for (const t of state.live?.transactions || []) if (t.store === store) total += (t.type === "return" ? -1 : 1) * Math.abs(Number(t.price) || 0);
  return total;
}
function homeHistoryDayWeight(store, iso, fallback) {
  const rows = state.daily || [];
  const first = rows.filter((r) => r.store === store).reduce((m, r) => r.date < m ? r.date : m, iso);
  const start = first > addDays(iso, -56) ? first : addDays(iso, -56);
  const values = [];
  for (let d = start; d < iso; d = addDays(d, 1)) {
    if (weekday(d) !== weekday(iso)) continue;
    const row = rows.find((r) => r.store === store && r.date === d);
    values.push(Number(row?.net || 0));
  }
  const positive = values.filter((v) => v > 0);
  if (positive.length) return positive.reduce((a, b) => a + b, 0) / positive.length;
  return fallback || 1;
}
function homeHourWeights(store, iso, hours) {
  const rows = (state.baseline || []).filter((t) => t.store === store && t.date < iso && weekday(t.date) === weekday(iso));
  const byHour = new Map(hours.map((h) => [h, 0]));
  for (const t of rows) {
    const h = Math.floor(minutes(t.time) / 60);
    if (byHour.has(h) && t.type !== "return") byHour.set(h, byHour.get(h) + Math.abs(Number(t.price) || 0));
  }
  const sum = [...byHour.values()].reduce((a, b) => a + b, 0);
  if (sum > 0) return byHour;
  return new Map(hours.map((h) => [h, 1]));
}
function homeStoreModel(store, today, now) {
  const month = today.slice(0, 7);
  const goal = storeGoal(month, store);
  const monthActual = homeMonthNet(store, month, today);
  const monthRemaining = Math.max(0, goal - monthActual);
  const todaySales = aggregate((state.live?.transactions || []).filter((t) => t.store === store)).net;
  const window = homeStoreHours(store, today);
  const scheduled = homeIsScheduled(store, today);
  const historyRows = (state.daily || []).filter((r) => r.store === store && r.date < today && r.date >= addDays(today, -56));
  const avgFallback = historyRows.length ? historyRows.reduce((s, r) => s + Number(r.net || 0), 0) / Math.max(1, historyRows.length) : 1;
  const remainingDates = [];
  for (let d = today; d.startsWith(month); d = addDays(d, 1)) if (homeIsScheduled(store, d)) remainingDates.push(d);
  const weights = remainingDates.map((d) => homeHistoryDayWeight(store, d, avgFallback));
  const weightTotal = weights.reduce((a, b) => a + b, 0);
  const todayIndex = remainingDates.indexOf(today);
  // Today's full target is allocated from the balance before today's sales.
  const balanceBeforeToday = monthRemaining + todaySales;
  const dailyTarget = goal > 0 && scheduled && todayIndex >= 0 && weightTotal > 0
    ? balanceBeforeToday * weights[todayIndex] / weightTotal : 0;
  const dayRemaining = Math.max(0, dailyTarget - todaySales);
  const monthlyPerOpenDay = remainingDates.length ? monthRemaining / remainingDates.length : 0;
  let elapsedExpected = 0, remainingWeight = 0, currentHourPace = null, hoursLeft = 0;
  if (window && scheduled) {
    const [open, close] = window;
    const currentMinutes = minutes(now);
    const hours = Array.from({ length: close - open }, (_, i) => open + i);
    const hourWeights = homeHourWeights(store, today, hours);
    const totalWeight = hours.reduce((s, h) => s + hourWeights.get(h), 0) || hours.length || 1;
    const elapsedWeight = hours.reduce((s, h) => {
      const fraction = Math.max(0, Math.min(1, (currentMinutes - h * 60) / 60));
      return s + hourWeights.get(h) * fraction;
    }, 0);
    elapsedExpected = dailyTarget * elapsedWeight / totalWeight;
    const slots = hours.map((h) => {
      const fraction = Math.max(0, Math.min(1, ((h + 1) * 60 - Math.max(currentMinutes, h * 60)) / 60));
      return { h, fraction, weight: hourWeights.get(h) * fraction };
    }).filter((x) => x.fraction > 0);
    remainingWeight = slots.reduce((s, x) => s + x.weight, 0);
    hoursLeft = slots.reduce((s, x) => s + x.fraction, 0);
    const current = slots[0];
    if (current && remainingWeight > 0) currentHourPace = dayRemaining * current.weight / remainingWeight / current.fraction;
  }
  const onTrack = scheduled && (todaySales >= elapsedExpected || dayRemaining <= 0);
  return { store, goal, monthActual, monthRemaining, todaySales, window, scheduled, dailyTarget, dayRemaining, monthlyPerOpenDay, openDaysLeft: remainingDates.length, progress: goal > 0 ? Math.min(100, monthActual / goal * 100) : 0, dayProgress: dailyTarget > 0 ? Math.min(100, todaySales / dailyTarget * 100) : 0, elapsedExpected, currentHourPace, hoursLeft, onTrack };
}
function renderHomeStore(m) {
  const status = !m.scheduled ? '<span class="home-status muted">Fără tură în grafic</span>' : m.dayRemaining <= 0 ? '<span class="home-status up">Planul zilei atins</span>' : m.onTrack ? '<span class="home-status up">În grafic</span>' : '<span class="home-status down">Sub ritm</span>';
  const target = m.scheduled ? lei(m.dailyTarget) : "—";
  const todayLeft = m.scheduled ? lei(m.dayRemaining) : "—";
  const pace = m.currentHourPace != null && m.hoursLeft > 0 ? lei(m.currentHourPace) + " / oră" : m.scheduled && m.dayRemaining > 0 ? "Program încheiat" : "—";
  return '<section class="card home-store-card"><div class="home-card-head"><h2>' + esc(m.store) + '</h2>' + status + '</div><div class="home-sales-value">' + lei(m.todaySales) + '</div><div class="muted home-caption">Vânzări astăzi</div><div class="home-progress"><div><span>Planul zilei</span><b>' + target + '</b></div><div class="bar"><i style="width:' + m.dayProgress.toFixed(1) + '%"></i></div><div><span>Mai trebuie azi</span><b>' + todayLeft + '</b></div></div><div class="home-pace"><span>Ritm necesar acum</span><b>' + pace + '</b></div><div class="home-month"><div class="home-month-head"><b>Obiectiv lunar</b><strong>' + (m.goal ? lei(m.monthActual) + ' / ' + lei(m.goal) : 'Nesetat') + '</strong></div><div class="bar"><i style="width:' + m.progress.toFixed(1) + '%"></i></div><div class="home-month-foot"><span>' + m.progress.toFixed(0) + '% realizat</span><b>' + (m.goal ? lei(m.monthRemaining) + ' rămași' : '—') + '</b></div><div class="home-open-day">Necesar mediu: <b>' + (m.goal ? lei(m.monthlyPerOpenDay) + ' / zi programată' : '—') + '</b> · ' + m.openDaysLeft + ' zile programate rămase</div></div></section>';
}
function renderHome() {
  if (!state.live) return state.error ? '<section class="card error-card"><h2>Home nu s-a putut încărca</h2><p>' + esc(state.error) + '</p><button type="button" class="btn-primary" data-action="refresh">Reîncearcă</button></section>' : '<section class="card skeleton"><div></div><div></div><div></div></section>';
  if (!state.schedule) return '<section class="card error-card"><h2>Graficul nu este disponibil</h2><p>' + esc(state.scheduleError || 'Nu am putut încărca graficul acestei luni.') + '</p><button type="button" class="btn-primary" data-action="refresh">Reîncearcă</button></section>';
  const { date: today, time: now } = chisinauNow();
  const stores = knownStores().filter((s) => /MAGNET\s*[12]/i.test(s));
  const models = stores.map((s) => homeStoreModel(s, today, now));
  const totalToday = models.reduce((s, m) => s + m.todaySales, 0);
  const totalGoal = models.reduce((s, m) => s + m.goal, 0);
  const totalMonth = models.reduce((s, m) => s + m.monthActual, 0);
  const totalRemaining = Math.max(0, totalGoal - totalMonth);
  const totalDayTarget = models.reduce((s, m) => s + m.dailyTarget, 0);
  const totalDayProgress = totalDayTarget > 0 ? Math.min(100, totalToday / totalDayTarget * 100) : 0;
  const monthProgress = totalGoal > 0 ? Math.min(100, totalMonth / totalGoal * 100) : 0;
  const monthLabel = new Intl.DateTimeFormat("ro-MD", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(today.slice(0, 7) + '-15T12:00:00Z'));
  const updated = state.live?.fetchedAt ? new Intl.DateTimeFormat("ro-MD", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Chisinau" }).format(new Date(state.live.fetchedAt)) : "—";
  return '<div class="home-page"><div class="home-title-row"><div><span class="kicker">' + esc(longDate(today)) + '</span><h1>Home</h1></div><span class="home-updated">Actualizat ' + updated + '</span></div><div class="home-stores">' + models.map(renderHomeStore).join('') + '</div><section class="card home-total-card"><div class="home-card-head"><h2>TOTAL MAGNET</h2><span class="home-status">Rezultat cumulat</span></div><div class="home-total-value">' + lei(totalToday) + '</div><div class="muted home-caption">Vânzări astăzi · ambele magazine</div><div class="home-total-grid"><div><span>Plan zilnic cumulat</span><b>' + (totalDayTarget ? lei(totalDayTarget) : '—') + '</b></div><div><span>Mai trebuie azi</span><b>' + (totalDayTarget ? lei(Math.max(0, totalDayTarget - totalToday)) : '—') + '</b></div></div><div class="bar"><i style="width:' + totalDayProgress.toFixed(1) + '%"></i></div><div class="home-total-month"><div><span>Obiectiv lunar cumulat · ' + esc(monthLabel) + '</span><b>' + lei(totalMonth) + ' / ' + (totalGoal ? lei(totalGoal) : 'nesetat') + '</b></div><div class="bar"><i style="width:' + monthProgress.toFixed(1) + '%"></i></div><div class="home-month-foot"><span>' + monthProgress.toFixed(0) + '% realizat</span><b>' + (totalGoal ? lei(totalRemaining) + ' rămași' : '—') + '</b></div></div></section></div>';
}

function renderPlan() {
  const { date: today } = chisinauNow();
  const month = today.slice(0, 7);
  const stores = knownStores(), done = monthNetByStore(month, today);
  const monthName = new Intl.DateTimeFormat("ro-MD", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "-15T12:00:00Z"));
  const anyOwn = stores.some((st) => state.goals?.[month + "@" + st] != null);
  const daysIn = monthDates(today).length, dayNo = Number(today.slice(8, 10)), daysLeft = daysIn - dayNo + 1;
  const timePct = (dayNo - 0.5) / daysIn * 100; // where the month should be today
  // Month-end estimate per store (same model as the Azi tab).
  const live = new Map();
  for (const t of state.live?.transactions || []) live.set(t.store, (live.get(t.store) || 0) + (t.type === "return" ? -1 : 1) * Math.abs(Number(t.price) || 0));
  const estOf = (st) => { try { return state.daily?.length ? storeEstimator(st, today, live.get(st) || 0).est.estimatePeriod(monthDates(today)).estimate : null; } catch (_) { return null; } };
  const box = (label, g, d, est, extra) => {
    const p = g ? d / g * 100 : 0, left = Math.max(0, g - d), need = g ? left / daysLeft : 0;
    const ep = g && est != null ? est / g * 100 : null;
    const status = !g ? "" : p >= 100 ? `<span class="plan-chip ok">Atins 🎉</span>` : ep != null ? `<span class="plan-chip ${ep >= 100 ? "ok" : ep >= 90 ? "mid" : "low"}">${ep >= 100 ? "Pe drum bun" : ep >= 90 ? "Aproape" : "Sub ritm"}</span>` : "";
    return `<div class="plan-box${extra.total ? " plan-total" : ""}">
      <div class="plan-head"><b>${esc(label)}</b>${status}</div>
      ${extra.input || `<div class="plan-total-value" id="goal-total">${g ? lei(g) : "—"}</div>`}
      <div class="plan-bar" title="Linia arată unde ar trebui să fii azi"><i style="width:${Math.min(100, p).toFixed(1)}%"></i><em style="left:${timePct.toFixed(1)}%"></em></div>
      <div class="plan-stats">
        <div><small>Realizat</small><strong>${lei(d)}</strong><span>${g ? p.toFixed(0) + "%" : "—"}</span></div>
        <div><small>Rămas</small><strong>${g ? lei(left) : "—"}</strong><span>${daysLeft} ${daysLeft === 1 ? "zi" : "zile"}</span></div>
        <div><small>Necesar / zi</small><strong>${g ? lei(need) : "—"}</strong><span>din azi</span></div>
        <div><small>Estimare lună</small><strong>${est != null ? "~" + lei(est) : "—"}</strong><span>${ep != null ? ep.toFixed(0) + "% din obiectiv" : ""}</span></div>
      </div>
    </div>`;
  };
  const rows = stores.map((st) => box(st, storeGoal(month, st), done.get(st) || 0, estOf(st), {
    input: `<label class="goal-input"><input type="number" inputmode="numeric" min="0" step="500" data-goal-store="${esc(st)}" value="${storeGoal(month, st) || ""}" placeholder="obiectiv în lei"><span>L</span></label>`,
  })).join("");
  const total = stores.reduce((s, st) => s + storeGoal(month, st), 0), totalDone = stores.reduce((s, st) => s + (done.get(st) || 0), 0);
  const ests = stores.map(estOf), totalEst = ests.every((x) => x != null) && ests.length ? ests.reduce((a, b) => a + b, 0) : null;
  return `
  <section class="card plan-card">
    <div class="plan-title"><div><h2>Obiectiv lunar · ${esc(monthName)}</h2><p class="muted">Ziua ${dayNo} din ${daysIn} · totalul e suma magazinelor · se salvează pentru toate dispozitivele</p></div></div>
    <form id="goal-form" class="plan-form">
      <div class="plan-grid">
        ${rows || `<p class="muted">Se încarcă magazinele…</p>`}
        ${box("Total magazine", total, totalDone, totalEst, { total: true })}
      </div>
      <div class="plan-actions">
        <label class="check"><input type="checkbox" id="goal-month-only" ${anyOwn ? "checked" : ""}> <span>Doar pentru ${esc(monthName)}<small>Nebifat: obiectivele se aplică fiecărei luni.</small></span></label>
        <button type="submit" class="btn-primary">Salvează obiectivele</button>
      </div>
      <p class="muted" id="goal-status"></p>
    </form>
  </section>
  <section class="card soon plan-forecast"><div><h2>Prognoza anului</h2><p>Pe luni, pe fiecare magazin, față de media anilor trecuți.</p></div><button type="button" class="btn-ghost" data-action="open-forecast">Vezi prognoza →</button></section>`;
}

// ---------- auth & events ----------
function showApp(on) {
  $("#login").hidden = on;
  $("#tabs").hidden = !on;
  $("#filterbar").hidden = !on;
  $("#logout-btn").hidden = !on;
  if (!on) { $("#view").innerHTML = ""; $("#live-pill").hidden = true; }
}
function logout(message = "") {
  stopLive(); clearKey();
  Object.assign(state, { live: null, baseline: null, goals: null, seenReceipts: new Set(), freshReceipts: new Set(), error: "" });
  showApp(false);
  $("#login-error").textContent = message;
}
async function enter() {
  showApp(true);
  render();
  await refresh({ full: true });
  startLive();
}

document.addEventListener("submit", async (e) => {
  if (e.target.matches?.("[data-pin-code]")) {
    e.preventDefault();
    const code = e.target.dataset.pinCode, pin = e.target.pin.value.trim();
    $("#pin-status").textContent = "Se salvează…";
    try { await savePin({ code, pin }); state.pay.pinMsg = `PIN-ul pentru ${state.pay.pins.staff[code]} a fost salvat ✓`; }
    catch (err) { state.pay.pinMsg = err.message; }
    render(); return;
  }
  if (e.target.id === "staff-form") {
    e.preventDefault();
    const list = readStaffForm().map((p) => ({ ...p, aliases: p.aliases.split(",").map((x) => x.trim()).filter(Boolean) }));
    $("#staff-status").textContent = "Se salvează…";
    try {
      const res = await fetch(API + "?action=staff", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-Dashboard-Key": getKey() }, body: JSON.stringify({ staff: list }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Eroare " + res.status);
      state.pay.staffCfg = j; state.pay.staffDraft = null; state.pay.staffMsg = "Salvat ✓ — pontajul și pagina consultanților folosesc noile date."; state.pay.data = null;
      [state.pay.pins] = await Promise.all([api({ action: "staff-pins" }).catch(() => state.pay.pins)]);
    } catch (err) { state.pay.staffMsg = err.message; }
    render(); return;
  }
  if (e.target.id === "bonus-form") {
    e.preventDefault();
    const f = e.target, btn = f.querySelector("button");
    const body = { enabled: f.enabled.checked, levels: f.levels.value.split(/[,;\s]+/).map(Number).filter((v) => v > 0), amount: Number(f.amount.value) };
    btn.disabled = true; $("#bonus-status").textContent = "Se salvează…";
    try {
      const res = await fetch(API + "?action=bonus", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-Dashboard-Key": getKey() }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Eroare " + res.status);
      state.pay.bonus = j; state.pay.bonusMsg = "Salvat ✓"; state.pay.data = null; render();
    } catch (err) { $("#bonus-status").textContent = err.message; btn.disabled = false; }
    return;
  }
  if (e.target.id === "login-form") {
    e.preventDefault();
    const key = $("#login-key").value.trim(), btn = e.target.querySelector("button");
    if (!key) return;
    btn.disabled = true; $("#login-error").textContent = "";
    try {
      await api({ action: "diagnostics" }, key);
      setKey(key, $("#remember").checked);
      $("#login-key").value = "";
      await enter();
    } catch (err) {
      $("#login-error").textContent = err.message;
    } finally { btn.disabled = false; }
  }
  if (e.target.id === "goal-form") {
    e.preventDefault();
    const status = $("#goal-status"), btn = e.target.querySelector("button[type=submit]");
    const period = $("#goal-month-only").checked ? chisinauNow().date.slice(0, 7) : "default";
    const inputs = [...document.querySelectorAll("[data-goal-store]")].filter((i) => Number(i.value) > 0);
    if (!inputs.length) { status.textContent = "Completează obiectivul cel puțin pentru un magazin."; return; }
    status.textContent = "Se salvează…"; btn.disabled = true;
    try {
      for (const input of inputs) {
        const res = await fetch(API + "?action=goals", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-Dashboard-Key": getKey() }, body: JSON.stringify({ period, store: input.dataset.goalStore, amount: Number(input.value) }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Nu s-a putut salva.");
        state.goals = Object.fromEntries((data.goals || []).map((g) => [g.period, Number(g.amount)]));
      }
      render();
      $("#goal-status").textContent = "Salvat ✓";
    } catch (err) { status.textContent = err.message + " Obiectivele NU au fost salvate complet."; btn.disabled = false; }
  }
});

document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]");
  if (tab) { state.tab = tab.dataset.tab; state.drawn = false; render(); window.scrollTo({ top: 0 }); history.replaceState(null, "", "#" + state.tab); return; }
  const store = e.target.closest("[data-store]");
  if (store) { state.store = store.dataset.store; state.drawn = false; prevValues.clear(); renderStoreFilter(); render(); return; }
  const forecast = e.target.closest("[data-action=open-forecast]");
  if (forecast) { sessionStorage.setItem("magnet-dashboard-view", "forecast"); state.tab = "sales"; render(); window.scrollTo({ top: 0 }); history.replaceState(null, "", "#sales"); return; }
  const sc = e.target.closest("[data-sched]");
  if (sc && state.pay.data) {
    const d = state.pay.data, k = sc.dataset.sched, cyc = SCHED_CYCLE(d.staff);
    const base = (d.schedule || []).find((x) => x.date + "|" + x.store === k)?.code || "";
    const cur = k in state.pay.edit ? state.pay.edit[k] : base, nxt = cyc[(cyc.indexOf(cur) + 1) % cyc.length];
    if (nxt === base) delete state.pay.edit[k]; else state.pay.edit[k] = nxt;
    state.pay.schedMsg = ""; const y = window.scrollY, sl = document.querySelector(".sched-scroll")?.scrollLeft; render(); window.scrollTo({ top: y }); const el = document.querySelector(".sched-scroll"); if (el) el.scrollLeft = sl; return;
  }
  if (e.target.closest("[data-sched-copy]") && state.pay.data) {
    // Copy the previous month day by day (1→1, 2→2…); Alina adjusts what differs, then saves.
    const d = state.pay.data, [y, m] = d.month.split("-").map(Number), prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
    const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
    state.pay.schedMsg = "Se copiază…"; render();
    api({ action: "schedule", month: prev }).then((r) => {
      const src = new Map((r.schedule || []).map((x) => [x.date.slice(8) + "|" + x.store, x.code]));
      const base = new Map((d.schedule || []).map((x) => [x.date + "|" + x.store, x.code]));
      let n = 0;
      for (const st of Object.keys(d.rules)) for (let i = 1; i <= daysIn; i++) {
        const dd = String(i).padStart(2, "0"), code = src.get(dd + "|" + st); if (code == null) continue;
        const k = `${d.month}-${dd}|${st}`;
        if ((base.get(k) || "") === code) delete state.pay.edit[k]; else { state.pay.edit[k] = code; n++; }
      }
      state.pay.schedMsg = n ? `Copiat din ${prev}: ${n} căsuțe. Verifică și apasă „Salvează graficul”.` : `Luna ${prev} nu are grafic de copiat.`;
    }).catch((err) => { state.pay.schedMsg = err.message; }).finally(render);
    return;
  }
  if (e.target.closest("[data-sched-clear]") && state.pay.data) {
    const d = state.pay.data;
    for (const x of d.schedule || []) state.pay.edit[x.date + "|" + x.store] = "";
    state.pay.schedMsg = "Graficul e gol. Apasă „Salvează graficul” ca să rămână așa."; render(); return;
  }
  if (e.target.closest("[data-sched-save]") && state.pay.data) {
    const d = state.pay.data, map = new Map((d.schedule || []).map((x) => [x.date + "|" + x.store, x.code]));
    for (const [k, v] of Object.entries(state.pay.edit)) map.set(k, v);
    const entries = [...map].filter(([, c]) => c).map(([k, code]) => { const [date, store] = k.split("|"); return { date, store, code }; });
    const btn = e.target.closest("[data-sched-save]"); btn.disabled = true; $("#sched-status").textContent = "Se salvează…";
    fetch(API + "?action=schedule", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-Dashboard-Key": getKey() }, body: JSON.stringify({ month: d.month, entries }) })
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Eroare " + r.status); d.schedule = j.schedule; if (state.schedule?.month === d.month) state.schedule.entries = j.schedule || []; state.pay.edit = {}; state.pay.schedMsg = "Salvat ✓ — consultanții îl văd imediat."; render(); })
      .catch((err) => { state.pay.schedMsg = err.message; render(); });
    return;
  }
  if (e.target.closest("[data-action=retry-settings]")) { state.pay.bonusTried = false; state.pay.bonusMsg = ""; render(); return; }
  if (e.target.closest("[data-staff-add]")) { state.pay.staffDraft = [...readStaffForm(), { name: "", code: "", role: "consultant", percent: 5, level: "", aliases: "" }]; render(); return; }
  const sdel = e.target.closest("[data-staff-del]");
  if (sdel) { const list = readStaffForm(); list.splice(Number(sdel.dataset.staffDel), 1); state.pay.staffDraft = list; render(); return; }
  const pinRemove = e.target.closest("[data-pin-remove]");
  if (pinRemove) {
    const code = pinRemove.dataset.pinRemove;
    savePin({ code, remove: true }).then(() => { state.pay.pinMsg = "PIN-ul a fost șters."; }).catch((err) => { state.pay.pinMsg = err.message; }).finally(render);
    return;
  }
  const payStore = e.target.closest("[data-pay-store]");
  if (payStore) { state.pay.store = payStore.dataset.payStore; render(); return; }
  const payMonth = e.target.closest("[data-pay-month]");
  if (payMonth && !payMonth.disabled) {
    const [y, mo] = (state.pay.month || chisinauNow().date.slice(0, 7)).split("-").map(Number), dt = new Date(Date.UTC(y, mo - 1 + Number(payMonth.dataset.payMonth), 1));
    state.pay.month = dt.toISOString().slice(0, 7); state.pay.data = null; state.pay.edit = {}; state.pay.schedMsg = ""; render(); return;
  }
  const receipt = e.target.closest("[data-receipt]");
  if (receipt) { state.openReceipt = state.openReceipt === receipt.dataset.receipt ? null : receipt.dataset.receipt; render(); return; }
  if (e.target.closest("[data-action=refresh]") || e.target.closest("#live-pill")) { refresh(); return; }
  if (e.target.closest("#logout-btn")) logout();
});

document.addEventListener("input", (e) => {
  if (e.target.matches?.("[data-goal-store]")) {
    const sum = [...document.querySelectorAll("[data-goal-store]")].reduce((s, i) => s + (Number(i.value) || 0), 0);
    $("#goal-total").textContent = sum ? lei(sum) : "—";
    return;
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.("[data-receipt]")) { e.preventDefault(); e.target.click(); }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && getKey() && state.live && Date.now() - state.live.fetchedAt > LIVE_INTERVAL_MS) refresh();
});

// ---------- boot ----------
const fromHash = location.hash.slice(1);
if (TABS.some(([id]) => id === fromHash)) state.tab = fromHash;
renderTabs();
if (getKey()) {
  api({ action: "diagnostics" }).then(enter).catch((err) => err.auth ? logout("Sesiunea a expirat. Introdu parola din nou.") : enter());
} else {
  showApp(false);
}
document.addEventListener("change", (e) => {
  if (e.target.matches?.("#bonus-form [name=enabled]")) e.target.closest(".switch").querySelector("span").textContent = e.target.checked ? "Activ" : "Dezactivat";
});
