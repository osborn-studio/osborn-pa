// GET /api/brain-machine-health — cron-only cloud Brain stall check; alerts each granted user on
// their own verified Telegram binding (second-user design §3.4, I6). Off switch: BRAIN_STALL_ALERT=off.
// Runs a few times a day from vercel.json. Users come from feature_grant_users('brain_machine');
// one user's failure is counted and never stops the others. A user without a verified binding is
// skipped (counted) — the TELEGRAM_CHAT_ID fallback applies to the owner only while unbound.
// Second pass (same cron, reported under `daily`): the daily reading loop. Its cron fails closed on
// dependency outages and leaves no trace but a missing daily_run row, so a user granted
// brain_daily_automation whose last run is 30h+ old is alerted the same way. This pass is
// best-effort: its failures are counted and never turn the cloud check into a 503.
// Third pass (reported under `spend`, same best-effort rule): users granted brain_machine whose Brain
// spend reconciliation keeps 48h+ "unknown" reservations (jobs that ran but never reported usage) are
// told on their own binding (docs/superpowers/specs/2026-10-23-brain-spend-unknown-alert-design.md).
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { sendTelegramMessage } from '../lib/telegram.js';
import { assessStall, stallMessage } from '../lib/brain-cloud/stall.js';
import { assessDailyStall, dailyStallMessage } from '../lib/brain-reading/daily-stall.js';
import { assessSpend, spendMessage } from '../lib/brain-cloud/spend-alert.js';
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
  const spend = await spendPass(users);
  if (counts.users > 0 && counts.checked === 0) return reply({ ok: false, error: 'health_unavailable', ...counts, daily, spend }, 503);
  return reply({ ok: true, waiting, ...counts, daily, spend });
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

// Third pass: unknown spend reservations. Only users who hold brain_machine AND still have an outstanding
// brain_analysis reservation are reconciled here (reconcile is idempotent; the daily cron stays the
// authority for everyone else). Everything is best effort and counts only — never an id.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function spendPass(granted) {
  if (process.env.BRAIN_SPEND_RECONCILE === 'off') return { status: 'disabled' };
  let candidates;
  try {
    const { data, error } = await getServiceSupabase().rpc('brain_spend_reconcile_users');
    if (error || !Array.isArray(data)) throw new Error('spend_unavailable');
    candidates = [...new Set(data.filter(id => typeof id === 'string' && UUID.test(id)).map(id => id.toLowerCase()))];
  } catch {
    return { error: 'spend_unavailable' };
  }
  const allowed = new Set(granted.map(id => String(id).toLowerCase()));
  const users = candidates.filter(id => allowed.has(id));
  const counts = { users: users.length, candidates: candidates.length, checked: 0, unknown_users: 0, alerted: 0, notified: 0, skipped_no_binding: 0, deleting: 0, failed: 0 };
  for (const user of users) {
    let result;
    try {
      const res = await getServiceSupabase().rpc('brain_spend_reconcile', { p_user: user });
      if (res.error) throw new Error(String(res.error.message || 'rpc_error'));
      result = res.data;
    } catch (error) {
      if (/ACCOUNT_DELETION_PENDING/.test(String(error && error.message))) counts.deleting++;
      else counts.failed++;
      continue;
    }
    if (!result || result.ok !== true) { counts.failed++; continue; }
    counts.checked++;
    const assessment = assessSpend(result, Date.now());
    if (assessment.unknown > 0) counts.unknown_users++;
    if (!assessment.alert) continue;
    counts.alerted++;
    try {
      const destination = await telegramDestination(user, process.env);
      if (!destination) { counts.skipped_no_binding++; continue; }
      if ((await sendTelegramMessage(spendMessage(assessment), { chatId: destination.chatId })).ok === true) counts.notified++;
      else counts.failed++;
    } catch {
      counts.failed++;
    }
  }
  console.log(`[brain-machine-health] spend users=${counts.users} candidates=${counts.candidates} checked=${counts.checked} unknown_users=${counts.unknown_users} alerted=${counts.alerted} notified=${counts.notified} skipped_no_binding=${counts.skipped_no_binding} deleting=${counts.deleting} failed=${counts.failed}`);
  return counts;
}
