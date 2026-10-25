// GET /api/agent-gateway-prune — cron-only retention for the agent gateway tables (agent gateway spec §3.5 / §4.2 / §4.3):
// call log 30 days, idempotency rows 7 days, rate-limit buckets 2 days. The work is one age-based, user-free RPC
// (public.agent_gateway_prune, service_role only), so the route is thin: authenticate the scheduler, call it once, return the
// three counts. The response and the log carry counts only. Query parameters are ignored. A failure is a 503 so the platform
// cron shows it as failed; the next daily run simply catches up (the RPC is idempotent and age-based).
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';

export const dynamic = 'force-dynamic';

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const asCount = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

export async function GET(request) {
  if (!cronAuth(request)) return reply({ error: 'unauthorized' }, 401);
  let data;
  try {
    const res = await getServiceSupabase().rpc('agent_gateway_prune');
    if (res.error) throw new Error('rpc_error');
    data = res.data;
  } catch {
    console.error('[agent-gateway-prune] failed');
    return reply({ ok: false, error: 'prune_unavailable' }, 503);
  }
  if (!data || data.ok !== true) {
    console.error('[agent-gateway-prune] unexpected answer');
    return reply({ ok: false, error: 'prune_unavailable' }, 503);
  }
  const body = { ok: true, call_log: asCount(data.call_log), idempotency: asCount(data.idempotency), rate_bucket: asCount(data.rate_bucket) };
  console.log(`[agent-gateway-prune] call_log=${body.call_log} idempotency=${body.idempotency} rate_bucket=${body.rate_bucket}`);
  return reply(body);
}
