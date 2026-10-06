// GET /api/brain-machine-health — cron-only cloud Brain stall check; alerts the owner on Telegram.
// Off switch: BRAIN_STALL_ALERT=off. Runs a few times a day from vercel.json.
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { sendTelegramMessage } from '../lib/telegram.js';
import { assessStall, stallMessage } from '../lib/brain-cloud/stall.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  if (!cronAuth(request)) return reply({ error: 'unauthorized' }, 401);
  if (process.env.BRAIN_STALL_ALERT === 'off') return reply({ ok: true, status: 'disabled' });
  const owner = process.env.OWNER_USER_ID;
  if (!UUID.test(owner || '')) return reply({ ok: false, error: 'owner_unconfigured' }, 503);
  let health;
  try {
    const { data, error } = await getServiceSupabase().rpc('brain_machine_health', { p_user: owner });
    if (error || !data) throw new Error('health_unavailable');
    health = data;
  } catch {
    return reply({ ok: false, error: 'health_unavailable' }, 503);
  }
  const assessment = assessStall(health, Date.now());
  const notified = assessment.stalled ? (await sendTelegramMessage(stallMessage(assessment))).ok === true : false;
  return reply({ ok: true, stalled: assessment.stalled, waiting: assessment.waiting, notified });
}
