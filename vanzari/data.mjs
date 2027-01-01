// Vânzări: reading the sales. Live from CloudShop (also saves new receipts), history from the MAGNET database.
import { addDays } from '../assets/js/common.mjs?v=2cdce1e771';
import { BASELINE_WEEKS, HISTORY_START, api, chisinauNow, receiptKey, state } from './shared.mjs?v=5d88b41d7c';

export async function loadBaseline() {
  const { date: today } = chisinauNow();
  const monthStart = today.slice(0, 8) + '01';
  const from = [addDays(today, -7 * BASELINE_WEEKS), monthStart].sort()[0];
  const to = addDays(today, -1);
  if (to < from) {
    state.baseline = [];
    return;
  }
  const data = await api({ from, to, action: 'database' });
  state.baseline = data.transactions || [];
}

export async function loadDaily() {
  const { date: today } = chisinauNow();
  const data = await api({ from: HISTORY_START, to: addDays(today, -1), action: 'daily' });
  state.daily = data.days || [];
}

export async function loadGoals() {
  try {
    const data = await api({ action: 'goals' });
    state.goals = Object.fromEntries((data.goals || []).map((g) => [g.period, Number(g.amount)]));
  } catch (_) {
    state.goals = {};
  }
}

export async function loadLive() {
  const { date: today } = chisinauNow();
  const data = await api({ from: today, to: today });
  const tx = data.transactions || [];
  const keys = new Set(tx.map(receiptKey));
  state.freshReceipts = state.live ? new Set([...keys].filter((k) => !state.seenReceipts.has(k))) : new Set();
  state.seenReceipts = keys;
  state.live = { transactions: tx, fetchedAt: Date.now(), date: today };
}
