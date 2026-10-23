// GET /api/llm-spend-reconcile — cron-only reconciliation of llm_text / embedding spend reservations
// (docs/superpowers/specs/2026-10-23-llm-spend-reconcile-design.md). Users come from
// llm_spend_reconcile_users() — everyone with an outstanding reservation on those meters, whatever their
// feature grants are today; each gets one llm_spend_reconcile(p_user) call, which settles reservations that
// have a priced usage row, releases the ones the provider provably refused, releases the ones with no usage
// trace after 24 h (a fee waiver, reported as released_unevidenced), and keeps (and counts) every ambiguous one.
// This is the retry PR #162 deferred: streamed/embedding settlements that failed or never ran.
// Off switch: LLM_SPEND_RECONCILE=off. Query parameters are ignored.
// One user's failure is counted and never stops the others; a user under deletion is refused by the deletion
// hold (ACCOUNT_DELETION_PENDING) and counted as `deleting`, not as a failure. The response and the log carry
// counts only — never a request, reservation or user id.
import { cronAuth } from '../lib/notion.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';

export const maxDuration = 60;

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const COUNTS = ['candidates', 'settled', 'settled_micro_cny', 'released', 'released_micro_cny', 'released_unevidenced', 'released_unevidenced_micro_cny',
  'unknown', 'young', 'busy', 'mismatch', 'ambiguous', 'failed'];
const asCount = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function usersToReconcile() {
  const { data, error } = await getServiceSupabase().rpc('llm_spend_reconcile_users');
  if (error || !Array.isArray(data)) throw new Error('reconcile_users_unavailable');
  return [...new Set(data.filter(id => typeof id === 'string' && UUID.test(id)).map(id => id.toLowerCase()))];
}

export async function GET(request) {
  if (!cronAuth(request)) return reply({ error: 'unauthorized' }, 401);
  if (process.env.LLM_SPEND_RECONCILE === 'off') return reply({ ok: true, status: 'disabled' });
  let users;
  try {
    users = await usersToReconcile();
  } catch {
    return reply({ ok: false, error: 'reconcile_unavailable' }, 503);
  }
  const totals = Object.fromEntries(COUNTS.map(key => [key, 0]));
  const summary = { users: users.length, checked: 0, deleting: 0, failed_users: 0 };
  let oldest = null, truncated = false;
  for (const user of users) {
    let data;
    try {
      const res = await getServiceSupabase().rpc('llm_spend_reconcile', { p_user: user });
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
    if (data.truncated === true) truncated = true;
    const hours = data.unknown_oldest_hours;
    if (typeof hours === 'number' && Number.isFinite(hours) && (oldest === null || hours > oldest)) oldest = hours;
  }
  const body = { ...summary, ...totals, unknown_oldest_hours: oldest, truncated };
  console.log(`[llm-spend-reconcile] users=${summary.users} checked=${summary.checked} deleting=${summary.deleting} failed_users=${summary.failed_users} settled=${totals.settled} released=${totals.released} released_unevidenced=${totals.released_unevidenced} unknown=${totals.unknown} ambiguous=${totals.ambiguous} mismatch=${totals.mismatch} busy=${totals.busy} failed=${totals.failed} truncated=${truncated}`);
  if (summary.users > 0 && summary.checked === 0 && summary.deleting < summary.users) return reply({ ok: false, error: 'reconcile_unavailable', ...body }, 503);
  return reply({ ok: true, ...body });
}
