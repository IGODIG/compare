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
  tab: "today",
  store: "all",
  live: null,          // { transactions, fetchedAt }
  baseline: null,      // D1 transactions for the comparison window and month to date
  daily: null,         // D1 daily totals per store since HISTORY_START (for estimates)
  goals: null,
  seenReceipts: new Set(),
  freshReceipts: new Set(),
  loading: false,
  drawn: false,
  chart: null,
  openReceipt: null,
  period: { type: "month", offset: 0 },
  groupToken: 0,
  productRows: null,
  productPrev: null,
  productQuery: "",
  productSort: "qty",
  productShowAll: false,
  error: "",
  timer: null,
  ticker: null,
};

const TABS = [
  ["today", "Azi", '<path d="M3 12h4l3-8 4 16 3-8h4"/>'],
  ["sales", "Vânzări", '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>'],
  ["products", "Produse", '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>'],
  ["team", "Echipa", '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.3-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.6c2.6.2 4.3 1.9 5 5.4"/>'],
  ["plan", "Plan", '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>'],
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
  state.timer = setInterval(() => { if (!document.hidden && state.tab === "today") refresh(); }, LIVE_INTERVAL_MS);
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
  const view = $("#view");
  if (state.tab === "today") { view.innerHTML = renderToday(); afterTodayRender(); }
  else if (state.tab === "plan") view.innerHTML = renderPlan();
  else if (state.tab === "products") view.innerHTML = renderGroupedTab("products");
  else if (state.tab === "team") view.innerHTML = renderGroupedTab("team");
  else view.innerHTML = renderSoon(state.tab);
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

// ---------- period (Produse, Echipa) ----------
const PERIOD_TYPES = [["day", "Zi"], ["week", "Săptămână"], ["month", "Lună"], ["season", "Sezon"], ["year", "An"]];
function periodRange(type, offset, today) {
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  if (type === "day") {
    const d = addDays(today, offset);
    return { from: d, to: d, label: offset === 0 ? "Azi" : offset === -1 ? "Ieri" : cap(longDate(d)) };
  }
  if (type === "week") {
    const w = isoWeek(today), monday = addDays(weekDates(today)[0], offset * 7), sunday = addDays(monday, 6);
    return { from: monday, to: sunday, label: `Săptămâna ${isoWeek(monday).week} · ${shortDate(monday).slice(0, 5)}–${shortDate(sunday)}`, iso: w };
  }
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)) - 1;
  let start, len;
  if (type === "month") { start = new Date(Date.UTC(y, m + offset, 1)); len = 1; }
  else if (type === "season") { const sm = m === 11 ? 11 : m < 2 ? -1 : m - (m - 2) % 3; start = new Date(Date.UTC(y, sm + offset * 3, 1)); len = 3; }
  else { start = new Date(Date.UTC(y + offset, 0, 1)); len = 12; }
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + len, 0));
  const from = start.toISOString().slice(0, 10), to = end.toISOString().slice(0, 10);
  let label;
  if (type === "month") label = cap(new Intl.DateTimeFormat("ro-MD", { month: "long", year: "numeric", timeZone: "UTC" }).format(start));
  else if (type === "season") { const i = Math.floor(((start.getUTCMonth() + 1) % 12) / 3); label = ["Iarna", "Primăvara", "Vara", "Toamna"][i] + " " + (i === 0 ? start.getUTCFullYear() + "–" + (start.getUTCFullYear() + 1) : start.getUTCFullYear()); }
  else label = "Anul " + start.getUTCFullYear();
  return { from, to, label };
}
function shiftYear(range) {
  const back = (d) => { const c = (Number(d.slice(0, 4)) - 1) + d.slice(4); return new Date(c + "T12:00:00Z").toISOString().slice(0, 10) === c ? c : addDays((Number(d.slice(0, 4)) - 1) + d.slice(4, 8) + "28", 0); };
  return { from: back(range.from), to: back(range.to) };
}
function clampToToday(range, today) { return { ...range, to: range.to > today ? today : range.to }; }

const groupCache = new Map();
async function loadGrouped(action, range) {
  const key = [action, range.from, range.to, state.store].join("|");
  if (groupCache.has(key)) return groupCache.get(key);
  const params = { action, from: range.from, to: range.to };
  if (state.store !== "all") params.store = state.store;
  const p = api(params).then((d) => d.rows || []);
  groupCache.set(key, p);
  p.catch(() => groupCache.delete(key));
  return p;
}

function periodControls() {
  const { date: today } = chisinauNow();
  const r = periodRange(state.period.type, state.period.offset, today);
  return `<section class="period-bar">
    <div class="segmented" role="group" aria-label="Tip perioadă">${PERIOD_TYPES.map(([k, l]) => `<button type="button" data-period-type="${k}" aria-pressed="${state.period.type === k}">${l}</button>`).join("")}</div>
    <div class="period-nav"><strong>${esc(r.label)}</strong></div>
  </section>`;
}

function renderGroupedTab(kind) {
  const token = ++state.groupToken;
  setTimeout(() => fillGrouped(kind, token), 0);
  return periodControls() + `<div id="grouped"><section class="card skeleton"><div></div><div></div><div></div></section></div>`;
}

async function fillGrouped(kind, token) {
  const { date: today } = chisinauNow();
  const range = periodRange(state.period.type, state.period.offset, today);
  const cur = clampToToday(range, today);
  const host = $("#grouped");
  try {
    if (kind === "products") {
      const last = shiftYear(cur);
      const [rows, prev] = await Promise.all([loadGrouped("products", cur), loadGrouped("products", last).catch(() => [])]);
      if (token !== state.groupToken) return;
      state.productRows = rows; state.productPrev = prev;
      host.innerHTML = renderProducts(rows, prev, last);
    } else {
      const days = Math.round((Date.parse(cur.to) - Date.parse(cur.from)) / 86400000) + 1;
      const prevRange = { from: addDays(cur.from, -days), to: addDays(cur.from, -1) };
      if (state.period.type === "month" || state.period.type === "season" || state.period.type === "year") {
        const p = periodRange(state.period.type, state.period.offset - 1, today);
        prevRange.from = p.from; prevRange.to = addDays(p.from, days - 1);
      }
      const [rows, prev] = await Promise.all([loadGrouped("employees", cur), loadGrouped("employees", prevRange).catch(() => [])]);
      if (token !== state.groupToken) return;
      host.innerHTML = renderTeam(rows, prev);
    }
    growBars(host);
  } catch (err) {
    if (token !== state.groupToken) return;
    host.innerHTML = `<section class="card error-card"><h2>Nu s-au putut încărca datele</h2><p>${esc(err.message)}</p></section>`;
  }
}
function growBars(root) {
  root.querySelectorAll("[data-w]").forEach((el) => { el.style.width = "0%"; });
  requestAnimationFrame(() => requestAnimationFrame(() => root.querySelectorAll("[data-w]").forEach((el) => { el.style.width = el.dataset.w + "%"; })));
}

// Product names in CloudShop change over time, so year-over-year comparison
// is done per category.
const CATEGORIES = [
  ["Pelicule", /pelicul|hidrogel|folie/i],
  ["Sticle de protecție", /sticl/i],
  ["Huse", /\bhus|carcas|case\b/i],
  ["Cabluri", /cablu|cable/i],
  ["Încărcătoare", /înc[ăa]rc|incarc|adaptor|charger|blok/i],
  ["Suporturi auto", /suport|holder/i],
  ["Căști", /c[ăa][șs]ti|airpods|headset|earbuds/i],
  ["AUX", /\baux\b/i],
];
const categoryOf = (name) => (CATEGORIES.find(([, re]) => re.test(name)) || ["Altele"])[0];
function byCategory(rows) {
  const m = new Map();
  for (const r of rows) { const c = categoryOf(String(r.name)), v = m.get(c) || { name: c, qty: 0, net: 0 }; v.qty += Number(r.qty) || 0; v.net += Number(r.net) || 0; m.set(c, v); }
  return m;
}

function renderProducts(rows, prev, last) {
  const sold = rows.filter((r) => Number(r.qty) > 0);
  if (!sold.length) return `<section class="card"><p class="muted">Nicio vânzare în această perioadă.</p></section>`;
  const totalQty = sold.reduce((s, r) => s + Number(r.qty), 0), totalNet = sold.reduce((s, r) => s + Number(r.net), 0);
  const prevRank = new Map(prev.filter((r) => Number(r.qty) > 0).map((r, i) => [r.name, { rank: i + 1, qty: Number(r.qty) }]));
  sold.sort((a, b) => Number(b.qty) - Number(a.qty) || String(a.name).localeCompare(String(b.name), "ro"));
  const top = sold.slice(0, 5);
  const topHtml = top.map((r, i) => {
    const p = prevRank.get(r.name), share = Number(r.qty) / totalQty * 100;
    const pos = 1 + sold.filter((x) => Number(x.qty) > Number(r.qty)).length;
    return `<li class="top5-item"><span class="rank r${pos}">${pos}</span><div class="top5-body">
      <div class="top5-line"><span class="top5-name">${esc(r.name)}</span><b>${num(r.qty)} buc</b></div>
      <div class="bar thin"><i class="c0" data-w="${Math.max(2, share).toFixed(1)}"></i></div>
      <div class="top5-meta">${lei(r.net)} · ${share.toFixed(share < 10 ? 1 : 0)}% din bucăți${p ? ` · anul trecut locul ${p.rank}` : ""}</div>
    </div></li>`;
  }).join("");
  const cats = [...byCategory(sold).values()].sort((a, b) => b.net - a.net), prevCats = byCategory(prev.filter((r) => Number(r.qty) > 0));
  const catTotal = cats.reduce((s, c) => s + Math.max(0, c.net), 0) || 1;
  const catHtml = cats.map((c, i) => {
    const pc = prevCats.get(c.name), d = pc && pc.net > 0 ? (c.net - pc.net) / pc.net * 100 : null;
    return `<li><span class="cat-name">${esc(c.name)}</span><div class="bar thin"><i class="c${i % 3}" data-w="${(Math.max(0, c.net) / catTotal * 100).toFixed(1)}"></i></div><span class="cat-q">${num(c.qty)} buc</span><b>${lei(c.net)}</b><span class="cat-d ${d == null ? "" : d >= 0 ? "up" : "down"}">${d == null ? "—" : pct(d)}</span></li>`;
  }).join("");
  return `
  <div class="grid-two">
    <section class="card">
      <div class="card-head"><h2>Top 5 produse</h2><span class="muted">${num(totalQty)} buc · ${lei(totalNet)}</span></div>
      <ol class="top5-list">${topHtml}</ol>
    </section>
    <section class="card">
      <div class="card-head"><h2>Pe categorii</h2><span class="muted">față de ${esc(last.from.slice(0, 4))}</span></div>
      <ol class="cat-list">${catHtml}</ol>
    </section>
    <section class="card">
      <div class="card-head"><h2>Toate produsele</h2><span class="muted">${sold.length} produse</span></div>
      <div class="list-tools">
        <input type="search" id="product-search" placeholder="Caută produs…" value="${esc(state.productQuery)}" autocomplete="off">
        <div class="segmented small" role="group" aria-label="Sortare">
          <button type="button" data-product-sort="qty" aria-pressed="${state.productSort === "qty"}">buc</button>
          <button type="button" data-product-sort="net" aria-pressed="${state.productSort === "net"}">lei</button>
        </div>
      </div>
      <div id="product-list">${productListHtml()}</div>
    </section>
  </div>`;
}
function productListHtml() {
  const q = state.productQuery.trim().toLocaleLowerCase("ro");
  let rows = (state.productRows || []).filter((r) => Number(r.qty) > 0 && (!q || String(r.name).toLocaleLowerCase("ro").includes(q)));
  rows = [...rows].sort((a, b) => state.productSort === "net" ? Number(b.net) - Number(a.net) : Number(b.qty) - Number(a.qty) || Number(b.net) - Number(a.net));
  const shown = state.productShowAll ? rows : rows.slice(0, 25);
  if (!rows.length) return `<p class="muted">Niciun produs găsit.</p>`;
  return `<ol class="plist">${shown.map((r, i) => `<li><span class="pi">${i + 1}</span><span class="pn">${esc(r.name)}</span><span class="pq">${num(r.qty)} buc</span><b>${lei(r.net)}</b></li>`).join("")}</ol>
    ${rows.length > shown.length ? `<button type="button" class="btn-ghost wide" data-action="show-all-products">Arată toate (${rows.length})</button>` : ""}`;
}

function renderTeam(rows, prev) {
  const people = rows.filter((r) => Number(r.receipts) > 0 || Number(r.net) !== 0);
  if (!people.length) return `<section class="card"><p class="muted">Nicio vânzare în această perioadă.</p></section>`;
  const total = people.reduce((s, r) => s + Math.max(0, Number(r.net)), 0) || 1, max = Math.max(...people.map((r) => Number(r.net))) || 1;
  const prevBy = new Map(prev.map((r) => [r.name, Number(r.net)]));
  return `<div class="team-grid">${people.map((r, i) => {
    const net = Number(r.net), receipts = Number(r.receipts), avg = receipts ? Number(r.gross) / receipts : 0, pn = prevBy.get(r.name);
    const delta = pn ? (net - pn) / pn * 100 : null;
    const initials = String(r.name).split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    return `<section class="card person">
      <div class="person-head"><span class="avatar a${i % 4}">${esc(initials)}</span><div><h2>${esc(r.name)}</h2><span class="muted">${(Math.max(0, net) / total * 100).toFixed(0)}% din vânzări · ${num(r.days)} zile</span></div>${i === 0 && people.length > 1 ? `<span class="crown" title="Locul 1">🏆</span>` : ""}</div>
      <div class="person-net">${lei(net)}${delta != null ? ` <small class="${delta >= 0 ? "up" : "down"}">${pct(delta)}</small>` : ""}</div>
      <div class="bar"><i class="c${i % 3}" data-w="${(Math.max(0, net) / max * 100).toFixed(1)}"></i></div>
      <div class="person-stats">
        <div><small>Bonuri</small><strong>${num(receipts)}</strong></div>
        <div><small>Bon mediu</small><strong>${lei(avg)}</strong></div>
        <div><small>Produse</small><strong>${num(r.items)}</strong></div>
        <div><small>Pe zi</small><strong>${lei(Number(r.days) ? net / Number(r.days) : 0)}</strong></div>
        <div><small>Retururi</small><strong>${num(r.returns)}</strong></div>
      </div>
    </section>`;
  }).join("")}</div><p class="est-note">Procentul de lângă sumă: față de perioada anterioară de aceeași lungime.</p>`;
}

function renderSoon(tab) {
  const label = TABS.find(([id]) => id === tab)?.[1] || "";
  return `<section class="card soon"><h2>${esc(label)}</h2><p>Secțiunea se mută aici în pasul următor. Până atunci o găsești în dashboard-ul complet.</p><a class="btn-ghost" href="../?dashboard">Deschide dashboard-ul complet</a></section>`;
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
  const refs = m.est.dayBasis(m.today);
  const pastList = (list) => list.length ? list.map((x) => `${x.year}: <b>${lei(x.net)}</b>`).join(" · ") : "fără date";
  const row = (label, actual, estimate, sub) => {
    const p = estimate > 0 ? Math.min(100, actual / estimate * 100) : 0;
    return `<div class="est-row"><div class="est-top"><span>${label}</span><strong>~${lei(estimate)}</strong></div>
      <div class="est-bar"><i style="width:${p.toFixed(1)}%"></i></div>
      <div class="est-sub">${lei(actual)} realizat · ${sub}</div></div>`;
  };
  const dayRefs = refs.length ? refs.map((r) => `${r.kind === "date" ? shortDate(r.date) : new Intl.DateTimeFormat("ro-MD", { weekday: "short", timeZone: "UTC" }).format(new Date(r.date + "T12:00:00Z")).replace(".", "") + " " + shortDate(r.date)}: <b>${lei(r.net)}</b>`).join(" · ") : "fără date";
  return `<section class="card o2 est-card">
    <div class="card-head"><h2>Estimări</h2></div>
    <div class="pace-list">${m.est.parts.map((p) => p.kind === "history"
      ? `<span class="pace ${p.est.trend >= 1 ? "up" : "down"}" title="Ultimele 8 săptămâni față de aceleași săptămâni din anii trecuți">${esc(p.store)} · ritm ${pct((p.est.trend - 1) * 100)}</span>`
      : `<span class="pace" title="Magazin fără istoric pe anul trecut">${esc(p.store)} · media de la ${shortDate(p.first).slice(0, 5)}</span>`).join("")}</div>
    ${row("Azi", m.agg.net, m.estToday, dayRefs)}
    ${row(`Săptămâna ${m.estWeek.week}`, m.estWeek.actual, m.estWeek.estimate, pastList(m.estWeek.past))}
    ${row(monthName(m.today).replace(/^./, (c) => c.toUpperCase()), m.estMonth.actual, m.estMonth.estimate, pastList(m.estMonth.past) + (m.goal ? ` · obiectiv <b>${lei(m.goal)}</b>` : ""))}
    <p class="est-note">Pe fiecare magazin: media acelorași zile din anii trecuți × ritmul lui; un magazin nou folosește media lui pe zi de la deschidere. Totalul = suma magazinelor.</p>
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

function renderPlan() {
  const { date: today } = chisinauNow();
  const month = today.slice(0, 7);
  const stores = knownStores(), done = monthNetByStore(month, today);
  const monthName = new Intl.DateTimeFormat("ro-MD", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "-15T12:00:00Z"));
  const anyOwn = stores.some((st) => state.goals?.[month + "@" + st] != null);
  const total = stores.reduce((s, st) => s + storeGoal(month, st), 0), totalDone = stores.reduce((s, st) => s + (done.get(st) || 0), 0);
  const rows = stores.map((st, i) => {
    const g = storeGoal(month, st), d = done.get(st) || 0, p = g ? Math.min(100, d / g * 100) : 0;
    return `<div class="goal-store">
      <div class="goal-store-head"><b>${esc(st)}</b><span class="muted">${lei(d)} realizat${g ? ` · <b class="${p >= 100 ? "up" : ""}">${p.toFixed(0)}%</b>` : ""}</span></div>
      <label class="goal-input"><input type="number" inputmode="numeric" min="0" step="500" data-goal-store="${esc(st)}" value="${g || ""}" placeholder="obiectiv în lei"><span>L</span></label>
      <div class="bar"><i class="c${i % 3}" style="width:${p.toFixed(1)}%"></i></div>
    </div>`;
  }).join("");
  const tp = total ? Math.min(100, totalDone / total * 100) : 0;
  return `
  <section class="card plan-card">
    <div class="card-head"><h2>Obiectiv lunar · ${esc(monthName)}</h2></div>
    <p class="muted">Pui obiectivul fiecărui magazin. Totalul e suma lor. Se salvează în baza MAGNET, la fel pe toate dispozitivele.</p>
    <form id="goal-form" class="goal-form wide-form">
      ${rows || `<p class="muted">Se încarcă magazinele…</p>`}
      <div class="goal-total">
        <div class="goal-store-head"><b>Total magazine</b><span class="muted">${lei(totalDone)} realizat${total ? ` · <b>${tp.toFixed(0)}%</b>` : ""}</span></div>
        <div class="goal-total-value" id="goal-total">${total ? lei(total) : "—"}</div>
        <div class="bar"><i class="c1" style="width:${tp.toFixed(1)}%"></i></div>
      </div>
      <label class="check"><input type="checkbox" id="goal-month-only" ${anyOwn ? "checked" : ""}> Doar pentru ${esc(monthName)}</label>
      <p class="muted small-note">Nebifat: obiectivele se aplică fiecărei luni.</p>
      <button type="submit" class="btn-primary">Salvează obiectivele</button>
      <p class="muted" id="goal-status"></p>
    </form>
  </section>
  <section class="card soon"><h2>Prognoza anului</h2><p>Se mută aici în pasul următor. Până atunci e în dashboard-ul complet, tab-ul „Prognoză”.</p><a class="btn-ghost" href="../?dashboard">Deschide dashboard-ul complet</a></section>`;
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
  const pt = e.target.closest("[data-period-type]");
  if (pt) { state.period = { type: pt.dataset.periodType, offset: 0 }; state.productShowAll = false; render(); return; }
  const ps = e.target.closest("[data-period-step]");
  if (ps) { const st = Number(ps.dataset.periodStep); state.period.offset = st === 0 ? 0 : Math.min(0, state.period.offset + st); state.productShowAll = false; render(); return; }
  const sort = e.target.closest("[data-product-sort]");
  if (sort) { state.productSort = sort.dataset.productSort; document.querySelectorAll("[data-product-sort]").forEach((b) => b.setAttribute("aria-pressed", b === sort)); $("#product-list").innerHTML = productListHtml(); return; }
  if (e.target.closest("[data-action=show-all-products]")) { state.productShowAll = true; $("#product-list").innerHTML = productListHtml(); return; }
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
  if (e.target.id === "product-search") { state.productQuery = e.target.value; state.productShowAll = false; $("#product-list").innerHTML = productListHtml(); }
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
