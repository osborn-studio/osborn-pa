// POST /api/invite/accept (second-user design §4.1 step 4): called by /auth/set-password once the invitee
// has set a password in their invite session. Marks the session user's invite accepted through the
// service RPC invite_mark_accepted (idempotent). Session only, same origin; an account without an invite
// (the owner) gets {status:'none'}. Before a password exists the RPC refuses: 409 PASSWORD_NOT_SET.
import { assertSameOrigin, fail, failure, reply } from './http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createInviteAcceptHandler({ authenticate, supabase }) {
  return async request => {
    try {
      assertSameOrigin(request);
      const identity = await authenticate(request).catch(() => null);
      if (identity?.error || identity?.source !== 'session' || !UUID.test(identity?.userId || '')) throw fail('SESSION_REQUIRED', 401);
      const { data, error } = await (await supabase()).rpc('invite_mark_accepted', { p_user: identity.userId });
      if (error || !data || typeof data !== 'object') throw fail('INVITE_UNAVAILABLE', 503);
      if (data.ok === true) return reply({ ok: true, status: data.status, already: data.already === true });
      if (data.code === 'NOT_FOUND') return reply({ ok: true, status: 'none', already: false });
      if (data.code === 'INVITE_REVOKED') throw fail('INVITE_REVOKED', 403);
      // The database checks auth.users.encrypted_password: no password yet means onboarding is not over.
      if (data.code === 'PASSWORD_NOT_SET') throw fail('PASSWORD_NOT_SET', 409);
      throw fail('INVITE_UNAVAILABLE', 503);
    } catch (e) { return failure(e); }
  };
}
