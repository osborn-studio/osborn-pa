// GET /api/brain-machine-health — cron-only cloud Brain stall check; alerts each granted user on
// their own verified Telegram binding (second-user design §3.4, I6). Off switch: BRAIN_STALL_ALERT=off.
// Runs a few times a day from vercel.json. Users come from feature_grant_users('brain_machine');
// one user's failure is counted and never stops the others. A user without a verified binding is
// skipped (counted) — the TELEGRAM_CHAT_ID fallback applies to the owner only while unbound.
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { sendTelegramMessage } from '../lib/telegram.js';
import { assessStall, stallMessage } from '../lib/brain-cloud/stall.js';
import { grantedUsers, telegramDestination } from '../lib/channel-binding.js';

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
  if (counts.users > 0 && counts.checked === 0) return reply({ ok: false, error: 'health_unavailable', ...counts }, 503);
  return reply({ ok: true, waiting, ...counts });
}
