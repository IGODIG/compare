// Small helpers shared by the team pages and the client status page.
export const API = "https://magnet-sales-api.igdigori.workers.dev/";
// Escape text before putting it into HTML.
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
