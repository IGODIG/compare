// Scheduled work: CloudShop import, stock refresh, Telegram reminders and the evening summary.
import { addDays, dateInZone, getSetting, setSetting, timeInZone } from './core.js';
import { cloudshopApi } from './cloudshop.js';
import { importSales } from './sales.js';
import { linkTelegram, sendDailySummary } from './messages.js';
import { sendTaxReminders } from './taxes.js';
import { sendZReminder, sendZSummary } from './z.js';
import { syncStock } from './stock.js';

// Cron: pull recent CloudShop sales into D1 so the dashboard stays current
// without anyone pressing the import button. Re-importing is safe: documents
// and lines are upserted by id.
//  - hourly ("0 * * * *"): today and yesterday
//  - every minute ("* * * * *"): today only, so new receipts are announced
//    on Telegram within about a minute
//  - nightly ("0 1 * * *"): the whole current month; in the first 3 days of a
//    month also the previous month, so late corrections are picked up.
// Every-minute CloudShop sync only between these local hours (stores' working day, with margin).
const LIVE_FROM_HOUR = 8;

const LIVE_TO_HOUR = 22;

async function syncRecent(env, mode = 'hourly') {
  let to = dateInZone(new Date().toISOString());
  let from = addDays(to, -1);
  if (mode === 'live') from = to;
  // The every-minute cron already keeps today current; the hourly run only re-checks yesterday.
  if (mode === 'hourly') to = from;
  if (mode === 'month') {
    from = to.slice(0, 8) + '01';
    if (Number(to.slice(8, 10)) <= 3) from = addDays(from, -1).slice(0, 8) + '01';
  }
  // Link the Telegram chat automatically the first time it is possible
  // (someone wrote to the bot and D1 accepts writes).
  if (mode === 'live' && env.TELEGRAM_BOT_TOKEN && env.DB) {
    const chats = await getSetting(env.DB, 'telegram_chats', []).catch(() => null);
    if (chats && !chats.length) await linkTelegram(env).catch(() => {});
  }
  let error = null,
    receipts;
  try {
    receipts = (await importSales(env, from, to)).summary.receipts;
  } catch (e) {
    console.error('cloudshop import', mode, e);
    error = String(e.message || e).slice(0, 500);
  }
  const status = error ? 'error' : 'ok';
  // The minute run records its state only on errors and once an hour (saves ~1.400 D1 writes a day).
  const quietMinute = mode === 'live' && !error && timeInZone(new Date().toISOString()).slice(3, 5) !== '00';
  if (env.DB && !quietMinute) {
    await env.DB.prepare(
      'INSERT INTO sync_state (sync_key, last_completed_date, status, last_error, updated_at) ' +
        'VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ' +
        'ON CONFLICT(sync_key) DO UPDATE SET last_completed_date=excluded.last_completed_date, ' +
        'status=excluded.status, last_error=excluded.last_error, updated_at=CURRENT_TIMESTAMP'
    )
      .bind('cron:cloudshop:' + mode, to, status, error)
      .run();
  }
  return { from, to, status, documents: receipts };
}

export async function scheduled(event, env, ctx) {
  if (event.cron === '0 18 * * *' || event.cron === '0 17 * * *') {
    // Send at 20:00 local time whatever the DST offset is.
    const hour = Number(timeInZone(new Date().toISOString()).slice(0, 2));
    if (hour === 20) ctx.waitUntil(sendDailySummary(env));
    return;
  }
  const local = timeInZone(new Date().toISOString());
  const localHour = Number(local.slice(0, 2));
  if (local.slice(3, 5) === '00' && localHour >= 9 && localHour <= 17) ctx.waitUntil(sendTaxReminders(env));
  // 21:00: remind the team if today's Z report is missing in a store.
  if (event.cron === '* * * * *' && env.DB && local.slice(0, 5) === '21:00')
    ctx.waitUntil(sendZReminder(env, dateInZone(new Date().toISOString())).catch(() => {}));
  if (event.cron === '* * * * *' && env.DB)
    ctx.waitUntil(
      getSetting(env.DB, 'z_telegram_now', false)
        .then(async (now) => {
          if (now === true) {
            await setSetting(env.DB, 'z_telegram_now', false);
            await sendZSummary(env);
          }
          // The evening summary on demand (e.g. to preview a new layout): app_settings "summary_telegram_now".
          if ((await getSetting(env.DB, 'summary_telegram_now', false)) === true) {
            await setSetting(env.DB, 'summary_telegram_now', false);
            await sendDailySummary(env);
          }
        })
        .catch(() => {})
    );
  const mode = event.cron === '0 1 * * *' ? 'month' : event.cron === '* * * * *' ? 'live' : 'hourly';
  // The stores are closed at night: the every-minute sync runs only in working hours.
  // The hourly run still re-checks yesterday, so a late receipt is never lost.
  if (mode === 'live' && (localHour < LIVE_FROM_HOUR || localHour >= LIVE_TO_HOUR)) return;
  ctx.waitUntil(syncRecent(env, mode));
  // Stock and demand for Stocuri & Aprovizionare: once an hour, the last month again at night.
  if (mode !== 'live' && env.DB && env.CLOUDSHOP_API_TOKEN)
    ctx.waitUntil(syncStock(env, cloudshopApi(env), { recheckDays: mode === 'month' ? 29 : 3 }).catch(() => {}));
}
