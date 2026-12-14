// Public repair status: the client enters the ticket number and phone number.
const API = "https://magnet-sales-api.igdigori.workers.dev/";
const FLOW = ["Primit", "În diagnosticare", "În așteptarea aprobării", "În reparație", "Gata", "Predat"];
const LABELS = {
  "Primit": "Am primit telefonul",
  "În diagnosticare": "Căutăm cauza problemei",
  "În așteptarea aprobării": "Așteptăm acordul tău pentru preț",
  "În reparație": "Se repară",
  "Gata": "Gata, îl poți ridica",
  "Predat": "Predat"
};
const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const when = v => v ? new Intl.DateTimeFormat("ro-MD", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Chisinau" }).format(new Date(v)) : "—";

const params = new URLSearchParams(location.search);
if (params.get("t")) $("#ticket").value = params.get("t");
if (params.get("t")) $("#phone").focus();

function render(t) {
  const at = FLOW.indexOf(t.status);
  const steps = at < 0 ? "" : '<ol class="steps">' + FLOW.map((s, i) =>
    `<li class="${i < at ? "done" : i === at ? "now" : ""}"><i>${i < at ? "✓" : i + 1}</i>${esc(LABELS[s])}</li>`).join("") + "</ol>";
  const stopped = t.status === "Anulat" ? '<p class="stopped">Reparația a fost anulată. Te rugăm să ne contactezi.</p>' : "";
  $("#result").innerHTML = `<h2>${esc(t.device)}</h2><div class="code">${esc(t.ticketCode)}</div>${stopped}${steps}
    <div class="facts"><div><small>Status</small><b>${esc(t.status)}</b></div><div><small>Actualizat</small><b>${esc(when(t.updatedAt))}</b></div>
    <div class="wide"><small>Problema</small><b>${esc(t.issue)}</b></div>
    ${t.priceEstimate ? `<div class="wide"><small>Preț estimativ</small><b>${Number(t.priceEstimate).toLocaleString("ro-MD")} lei</b></div>` : ""}</div>`;
  $("#result").hidden = false;
}

$("#lookup").addEventListener("submit", async e => {
  e.preventDefault();
  const button = e.target.querySelector("button");
  $("#error").textContent = "";
  $("#result").hidden = true;
  button.disabled = true;
  try {
    const url = new URL(API);
    url.searchParams.set("action", "repair-status");
    url.searchParams.set("ticket", $("#ticket").value.trim());
    url.searchParams.set("phone", $("#phone").value.trim());
    const r = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ticket) throw new Error(data.error || "Nu am putut verifica acum. Încearcă din nou.");
    render(data.ticket);
    history.replaceState(null, "", "?t=" + encodeURIComponent(data.ticket.ticketCode));
  } catch (err) {
    $("#error").textContent = err.message;
  } finally {
    button.disabled = false;
  }
});
