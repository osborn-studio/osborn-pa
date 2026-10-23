// GET /api/brain-spend-reconcile — cron-only reconciliation of brain_analysis spend reservations
// (docs/superpowers/specs/2026-10-22-brain-spend-reconcile-design.md). Users come from
// brain_spend_reconcile_users() — everyone with an outstanding brain_analysis reservation, whatever their
// feature grants are today; each gets one brain_spend_reconcile(p_user) call, which settles
// reservations that have usage evidence, releases the ones whose job never reached `start`, and keeps
// (and counts) every unknown. Off switch: BRAIN_SPEND_RECONCILE=off. Query parameters are ignored.
// One user's failure is counted and never stops the others; a user under deletion is refused by the
// deletion hold (ACCOUNT_DELETION_PENDING) and counted as `deleting`, not as a failure. The response and
// the log carry counts only — never a job, reservation or user id.
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const COUNTS = ['candidates', 'settled', 'settled_micro_cny', 'released', 'released_micro_cny', 'unknown', 'awaiting_evidence', 'live', 'busy', 'orphan', 'mismatch', 'failed'];
const asCount = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function usersToReconcile() {
  const { data, error } = await getServiceSupabase().rpc('brain_spend_reconcile_users');
  if (error || !Array.isArray(data)) throw new Error('reconcile_users_unavailable');
  return [...new Set(data.filter(id => typeof id === 'string' && UUID.test(id)).map(id => id.toLowerCase()))];
}

export async function GET(request) {
  if (!cronAuth(request)) return reply({ error: 'unauthorized' }, 401);
  if (process.env.BRAIN_SPEND_RECONCILE === 'off') return reply({ ok: true, status: 'disabled' });
  let users;
  try {
    users = await usersToReconcile();
  } catch {
    return reply({ ok: false, error: 'reconcile_unavailable' }, 503);
  }
  const totals = Object.fromEntries(COUNTS.map(key => [key, 0]));
  const summary = { users: users.length, checked: 0, deleting: 0, failed_users: 0 };
  let oldest = null;
  for (const user of users) {
    let data;
    try {
      const res = await getServiceSupabase().rpc('brain_spend_reconcile', { p_user: user });
      if (res.error) throw new Error(String(res.error.message || 'rpc_error'));
      data = res.data;
    } catch (error) {
      if (/ACCOUNT_DELETION_PENDING/.test(String(error && error.message))) summary.deleting++;
      else summary.failed_users++;
      continue;
    }
    if (!data || data.ok !== true) { summary.failed_users++; continue; }
    summary.checked++;
    for (const key of COUNTS) totals[key] += asCount(data[key]);
    const hours = data.unknown_oldest_hours;
    if (typeof hours === 'number' && Number.isFinite(hours) && (oldest === null || hours > oldest)) oldest = hours;
  }
  const body = { ...summary, ...totals, unknown_oldest_hours: oldest };
  console.log(`[brain-spend-reconcile] users=${summary.users} checked=${summary.checked} deleting=${summary.deleting} failed_users=${summary.failed_users} settled=${totals.settled} released=${totals.released} unknown=${totals.unknown} awaiting_evidence=${totals.awaiting_evidence} busy=${totals.busy} failed=${totals.failed}`);
  if (summary.users > 0 && summary.checked === 0 && summary.deleting < summary.users) return reply({ ok: false, error: 'reconcile_unavailable', ...body }, 503);
  return reply({ ok: true, ...body });
}
