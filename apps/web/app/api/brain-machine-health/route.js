// GET /api/brain-machine-health — cron-only cloud Brain stall check; alerts each granted user on
// their own verified Telegram binding (second-user design §3.4, I6). Off switch: BRAIN_STALL_ALERT=off.
// Runs a few times a day from vercel.json. Users come from feature_grant_users('brain_machine');
// one user's failure is counted and never stops the others. A user without a verified binding is
// skipped (counted) — the TELEGRAM_CHAT_ID fallback applies to the owner only while unbound.
// Second pass (same cron, reported under `daily`): the daily reading loop. Its cron fails closed on
// dependency outages and leaves no trace but a missing daily_run row, so a user granted
// brain_daily_automation whose last run is 30h+ old is alerted the same way. This pass is
// best-effort: its failures are counted and never turn the cloud check into a 503.
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { sendTelegramMessage } from '../lib/telegram.js';
import { assessStall, stallMessage } from '../lib/brain-cloud/stall.js';
import { assessDailyStall, dailyStallMessage } from '../lib/brain-reading/daily-stall.js';
import { grantedUsers, telegramDestination } from '../lib/channel-binding.js';
import { featureEnabled, flagMode } from '../lib/auth/feature-flag.js';

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  if (!cronAuth(request)) return reply({ error: 'unauthorized' }, 401);
  if (process.env.BRAIN_STALL_ALERT === 'off') return reply({ ok: true, status: 'disabled' });
  let users;
  try {
    users = await grantedUsers('brain_machine');
  } catch {
    return reply({ ok: false, error: 'health_unavailable' }, 503);
  }
  const counts = { users: users.length, checked: 0, stalled: 0, notified: 0, skipped_no_binding: 0, failed: 0 };
  let waiting = 0;
  for (const user of users) {
    let health;
    try {
      const { data, error } = await getServiceSupabase().rpc('brain_machine_health', { p_user: user });
      if (error || !data) throw new Error('health_unavailable');
      health = data;
    } catch {
      counts.failed++;
      continue;
    }
    counts.checked++;
    const assessment = assessStall(health, Date.now());
    waiting += assessment.waiting || 0;
    if (!assessment.stalled) continue;
    counts.stalled++;
    let destination = null;
    try {
      destination = await telegramDestination(user, process.env);
    } catch {
      counts.failed++;
      continue;
    }
    if (!destination) {
      counts.skipped_no_binding++;
      continue;
    }
    if ((await sendTelegramMessage(stallMessage(assessment), { chatId: destination.chatId })).ok === true) counts.notified++;
  }
  console.log(`[brain-machine-health] users=${counts.users} checked=${counts.checked} stalled=${counts.stalled} notified=${counts.notified} skipped_no_binding=${counts.skipped_no_binding} failed=${counts.failed}`);
  // The daily pass is independent of the cloud health RPC: run it before the cloud verdict so a
  // cloud-health outage cannot hide a stalled daily loop (the 503 keeps its meaning).
  const daily = await dailyLoopPass();
  if (counts.users > 0 && counts.checked === 0) return reply({ ok: false, error: 'health_unavailable', ...counts, daily }, 503);
  return reply({ ok: true, waiting, ...counts, daily });
}

// Same eligibility as /api/brain-reading-daily: all three flags on globally, and each user passing all
// three (owner only in 'owner' mode). A user the scheduler would not run for cannot be "stalled".
const DAILY_FLAGS = ['BRAIN_DAILY_AUTOMATION', 'BRAIN_DAILY_LOOP_ENABLED', 'BRAIN_READING_ENABLED'];
async function dailyLoopPass() {
  const env = process.env;
  if (DAILY_FLAGS.some(flag => !flagMode(flag, env))) return { status: 'disabled' };
  let users;
  try {
    users = await grantedUsers('brain_daily_automation');
  } catch {
    return { error: 'daily_unavailable' };
  }
  const counts = { users: users.length, not_eligible: 0, checked: 0, paused: 0, stalled: 0, notified: 0, skipped_no_binding: 0, failed: 0 };
  for (const user of users) {
    let eligible = true;
    for (const flag of DAILY_FLAGS) if (!(await featureEnabled(flag, user, env))) { eligible = false; break; }
    if (!eligible) { counts.not_eligible++; continue; }
    let health;
    try {
      const { data, error } = await getServiceSupabase().rpc('brain_daily_health', { p_user: user });
      if (error || !data) throw new Error('daily_unavailable');
      health = data;
    } catch {
      counts.failed++;
      continue;
    }
    counts.checked++;
    const assessment = assessDailyStall(health, Date.now());
    if (assessment.paused) counts.paused++;
    if (!assessment.stalled) continue;
    counts.stalled++;
    let destination = null;
    try {
      destination = await telegramDestination(user, env);
    } catch {
      counts.failed++;
      continue;
    }
    if (!destination) {
      counts.skipped_no_binding++;
      continue;
    }
    if ((await sendTelegramMessage(dailyStallMessage(assessment), { chatId: destination.chatId })).ok === true) counts.notified++;
  }
  console.log(`[brain-machine-health] daily users=${counts.users} not_eligible=${counts.not_eligible} checked=${counts.checked} paused=${counts.paused} stalled=${counts.stalled} notified=${counts.notified} skipped_no_binding=${counts.skipped_no_binding} failed=${counts.failed}`);
  return counts;
}
