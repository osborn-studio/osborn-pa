// requireAdmin(request): a verified browser session whose profiles.role is 'admin' (second-user design
// §3.1 "admin 引导": every ownerAdmin decision reads profiles.role). Bearer credentials of any kind are
// refused (integration token disabled, no native principals), and every failure is closed: 401 without a
// session, 403 for anything else. Interim local helper for the invite routes; the integrator will swap it
// for ownerAdmin(request) from integration-auth.js.
import { resolveAuthorizedUser } from './resolve-user.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const deny = (status, code) => ({ ok: false, status, code });

async function defaultSupabase() {
  return (await import('../knowledge/supabase.js')).getServiceSupabase();
}

export async function requireAdmin(request, {
  authenticate = r => resolveAuthorizedUser(r, { integrationToken: null }),
  supabase = defaultSupabase,
} = {}) {
  let identity;
  try { identity = await authenticate(request); } catch { return deny(401, 'SESSION_REQUIRED'); }
  if (identity?.error || identity?.source !== 'session' || !UUID.test(identity?.userId || '')) return deny(401, 'SESSION_REQUIRED');
  try {
    const db = await supabase();
    const { data, error } = await db.from('profiles').select('role').eq('id', identity.userId).maybeSingle();
    if (error || data?.role !== 'admin') return deny(403, 'ADMIN_REQUIRED');
  } catch {
    return deny(403, 'ADMIN_REQUIRED');
  }
  return { ok: true, userId: identity.userId };
}
