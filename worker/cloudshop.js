// CloudShop client. The API is only read (GET); nothing is ever changed there.
import { dateInZone, number, timeInZone } from './core.js';

const API_BASE = 'https://connect-api.cloudshop.ru/api/v4';

const PAGE_SIZE = 100;

function unwrapRows(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ['data', 'documents', 'sales', 'items', 'results']) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

async function cloudshopGet(path, params, token) {
  const url = new URL(API_BASE + path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  const response = await fetch(url, {
    headers: { 'X-CloudShop-API-Access-Token': token, Accept: 'application/json' },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    const responseText = await response.text();
    let detail = responseText;
    try {
      const parsed = JSON.parse(responseText);
      detail = parsed.error || parsed.message || JSON.stringify(parsed);
    } catch (_) {}
    detail = String(detail || 'Fără detalii în răspuns.').slice(0, 700);
    throw new Error('CloudShop ' + path + ' — HTTP ' + response.status + ': ' + detail);
  }
  return response.json();
}

export async function fetchPaged(path, params, token) {
  const all = [];
  for (let offset = 0; offset < 10000; offset += PAGE_SIZE) {
    const payload = await cloudshopGet(path, { ...params, limit: PAGE_SIZE, offset }, token);
    const rows = unwrapRows(payload);
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    if (offset + PAGE_SIZE >= 10000)
      throw new Error('Prea multe documente pentru o singură interogare. Restrânge intervalul.');
  }
  return all;
}

// Read-only CloudShop access for the other modules.
export const cloudshopApi = (env) => ({
  get: (path, params) => cloudshopGet(path, params, env.CLOUDSHOP_API_TOKEN),
  paged: (path, params) => fetchPaged(path, params, env.CLOUDSHOP_API_TOKEN),
});

export async function fetchStores(token) {
  const payload = await cloudshopGet('/stores', { limit: 1000, offset: 0 }, token);
  const rows = Array.isArray(payload?.shops) ? payload.shops : unwrapRows(payload);
  return new Map(rows.map((store) => [String(store.id), store.name || store.address || String(store.id)]));
}

export function normalizeDocument(doc, stores, isReturn = false) {
  const timestamp = doc.processed_at || doc.timeline?.processed_at || doc.created_at || doc.timeline?.created_at;
  const date = dateInZone(timestamp);
  if (!date) return null;

  const lines = Array.isArray(doc.line_items) ? doc.line_items : [];
  const items = lines.reduce((sum, line) => sum + Math.abs(number(line.quantity)), 0);
  const storeId = doc.location_id || doc.references?.store?.id || doc.references?.store_id || '';
  const employee = doc.actor?.name || doc.actor?.email || doc.user?.name || doc.user_name || doc.user_id || '—';

  // Line prices in CloudShop are list prices. Spread any receipt-level discount
  // across the lines so product totals add up to what the customer paid.
  const docTotal = Math.abs(number(doc.total_price));
  const listTotal = lines.reduce((sum, line) => sum + number(line.price) * Math.abs(number(line.quantity)), 0);
  const ratio = listTotal > 0 ? docTotal / listTotal : 1;

  return {
    id: String(doc.id || doc.uuid || doc.order_number || doc.name || ''),
    date,
    time: timeInZone(timestamp),
    total: Math.abs(number(doc.total_price)),
    isReturn,
    items,
    receipt: doc.order_number || doc.name || doc.id || '—',
    employee,
    store: stores.get(String(storeId)) || doc.references?.store?.name || '—',
    storeId: String(storeId || ''),
    lines: lines.map((line) => ({
      product: line.title || line.name || 'Produs',
      quantity: Math.abs(number(line.quantity)),
      price: Math.round(number(line.price) * Math.abs(number(line.quantity)) * ratio * 100) / 100,
    })),
  };
}
