// /api/admin/invite (second-user design §4.1). Admin browser session only (inviteAdminGate over
// ownerAdmin), same origin.
//   GET                          → the invite rows (admin_invite_list) + grant catalogue + Phase-1 defaults
//   POST {email, grants?}        → admin_invite_create, then Supabase Auth Admin inviteUserByEmail with
//                                  redirectTo <origin>/auth/callback?next=/auth/set-password
//   POST {action:'resend', id}   → admin_invite_resend, then inviteUserByEmail again; when the invite's account
//                                  already exists and GoTrue refuses to re-invite (confirmed address), a password
//                                  recovery link to /auth/reset?stage=set instead (delivery: 'recovery')
//   POST {action:'revoke', id}   → admin_invite_revoke (no email)
//   POST {action:'temporary_password', id} → W1 (docs/superpowers/specs/2026-10-23-admin-temp-password-design.md):
//                                  begin RPC → Auth Admin updateUserById (14-char one-time password, email_confirm,
//                                  app_metadata.password_change_required) → read-back → issued RPC (invite accepted +
//                                  audit). The plaintext password is returned exactly once in this response and is
//                                  never stored, logged or audited.
// The invite row is written first, so a failed email leaves a pending invite the admin can resend.
// Responses carry invite rows only: never the action link, provider error text or other users' data.
import { authCallbackUrl } from '../../../../lib/auth/redirects.js';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS, normalizeInviteGrants } from './grants.js';
import { ownerAdmin } from '../auth/integration-auth.js';
import { assertSameOrigin, fail, failure, readJson, reply } from './http.js';
import { generateTemporaryPassword, passwordCheck } from './temp-password.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const REFUSAL_STATUS = { INVITE_EXISTS: 409, INVITE_EMAIL_EXISTS: 409, INVITE_ACCEPTED: 409, INVITE_REVOKED: 409, INVITE_NO_ACCOUNT: 409, NOT_FOUND: 404 };
export const INVITE_REDIRECT_NEXT = '/auth/set-password';
export const RECOVERY_REDIRECT_NEXT = '/auth/reset?stage=set';

async function rpc(sb, name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) {
    const message = String(error.message || '');
    if (/ACCESS_(ADMIN_REQUIRED|FORBIDDEN|AUTH_REQUIRED)/.test(message)) throw fail('ADMIN_REQUIRED', 403);
    if (/INVALID_INPUT/.test(message)) throw fail('INVALID_INPUT', 422);
    if (/ACCOUNT_DELETION_PENDING/.test(message)) throw fail('ACCOUNT_DELETION_PENDING', 409);
    throw fail('INVITE_UNAVAILABLE', 503);
  }
  if (!data || typeof data !== 'object') throw fail('INVITE_UNAVAILABLE', 503);
  if (data.ok !== true) throw fail(REFUSAL_STATUS[data.code] ? data.code : 'INVITE_UNAVAILABLE', REFUSAL_STATUS[data.code] || 503);
  return data;
}

// account_exists (admin_invite_resend, 2026-10-23) says the invite already created its auth user. GoTrue refuses
// inviteUserByEmail once that address is confirmed, so the fallback is the ordinary password-recovery email,
// which lands on the same "choose a password" step. Whether the invitee ever set a password is not known here
// (nor to the database); the response carries invite rows only, never a link or provider text.
async function sendInvite(sb, request, invite) {
  const { account_exists: accountExists, ...row } = invite || {};
  const origin = new URL(request.url).origin;
  try {
    const { error } = await sb.auth.admin.inviteUserByEmail(row.email, { redirectTo: authCallbackUrl(origin, INVITE_REDIRECT_NEXT) });
    if (!error) return reply({ ok: true, invite: row, delivery: 'invite' });
  } catch { /* fall through: provider failure is reported by a stable code only */ }
  if (accountExists === true) {
    try {
      const { error } = await sb.auth.resetPasswordForEmail(row.email, { redirectTo: authCallbackUrl(origin, RECOVERY_REDIRECT_NEXT) });
      if (!error) return reply({ ok: true, invite: row, delivery: 'recovery' });
    } catch { /* same */ }
  }
  return reply({ ok: false, code: 'INVITE_EMAIL_FAILED', invite: row }, 502);
}

// Temporary password (W1 §3.3). Anything uncertain about the GoTrue write is TEMP_PASSWORD_FAILED (502); a read-back
// that shows another fingerprint means a concurrent issue overwrote this password (409). In both cases, and when
// the issued step fails, the password is not returned: the admin retries and the next password replaces this one.
async function issueTemporaryPassword(sb, actor, id) {
  const begin = await rpc(sb, 'admin_invite_password_begin', { p_actor: actor, p_invite: id });
  const userId = begin.user_id;
  if (typeof userId !== 'string' || !UUID.test(userId)) throw fail('INVITE_UNAVAILABLE', 503);
  if (userId === actor) throw fail('SELF_TARGET', 409);
  const password = generateTemporaryPassword();
  const check = passwordCheck(password);
  try {
    const { error } = await sb.auth.admin.updateUserById(userId, {
      password,
      email_confirm: true,
      app_metadata: { password_change_required: true, temp_password_check: check },
    });
    if (error) throw new Error('update');
    const read = await sb.auth.admin.getUserById(userId);
    if (read?.error || !read?.data?.user) throw new Error('readback');
    if (read.data.user.app_metadata?.temp_password_check !== check) throw fail('TEMP_PASSWORD_SUPERSEDED', 409);
  } catch (e) {
    throw e?.status ? e : fail('TEMP_PASSWORD_FAILED', 502);
  }
  const issued = await rpc(sb, 'admin_invite_password_issued', { p_actor: actor, p_invite: id });
  return { invite: issued.invite, password };
}

/**
 * The invite routes' admin gate: ownerAdmin (profiles.role = 'admin', fail closed) narrowed to a browser
 * session. ownerAdmin's 401 (no principal) stays 401; its 403 stays 403. The server-to-server credentials
 * ownerAdmin also admits (INTEGRATION_TOKEN, service_principal:owner_integration) are refused with 403:
 * an invite is issued by a person, and every invite RPC records that admin as p_actor.
 * @returns {Promise<{ ok: true, userId: string } | { ok: false, status: 401|403, code: string }>}
 */
export async function inviteAdminGate(request, { ownerAdminImpl = ownerAdmin, ...deps } = {}) {
  let gate;
  try { gate = await ownerAdminImpl(request, deps); } catch { gate = { ok: false, status: 401 }; }
  if (!gate?.ok) return gate?.status === 401 ? { ok: false, status: 401, code: 'SESSION_REQUIRED' } : { ok: false, status: 403, code: 'ADMIN_REQUIRED' };
  if (gate.via !== 'session' || !UUID.test(gate.userId || '')) return { ok: false, status: 403, code: 'ADMIN_REQUIRED' };
  return { ok: true, userId: gate.userId };
}

export function createAdminInviteHandlers({ adminGate = inviteAdminGate, supabase }) {
  const admin = async request => {
    const gate = await adminGate(request);
    if (!gate?.ok) throw fail(gate?.code || 'ADMIN_REQUIRED', gate?.status === 401 ? 401 : 403);
    return gate.userId;
  };
  return {
    async GET(request) {
      try {
        const actor = await admin(request);
        const data = await rpc(await supabase(), 'admin_invite_list', { p_actor: actor });
        return reply({ ok: true, invites: Array.isArray(data.invites) ? data.invites : [], catalogue: FEATURE_CATALOGUE, defaults: PHASE1_INVITE_GRANTS });
      } catch (e) { return failure(e); }
    },
    async POST(request) {
      try {
        assertSameOrigin(request);
        const actor = await admin(request);
        const input = await readJson(request);
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('INVALID_INPUT', 422);
        const sb = await supabase();
        if (input.action !== undefined) {
          if (!['resend', 'revoke', 'temporary_password'].includes(input.action) || !UUID.test(String(input.id || ''))) throw fail('INVALID_INPUT', 422);
          if (input.action === 'temporary_password') {
            const { invite, password } = await issueTemporaryPassword(sb, actor, input.id);
            return reply({ ok: true, invite, temporary_password: password, must_change: true });
          }
          const data = await rpc(sb, `admin_invite_${input.action}`, { p_actor: actor, p_invite: input.id });
          return input.action === 'resend' ? sendInvite(sb, request, data.invite) : reply({ ok: true, invite: data.invite });
        }
        const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
        const grants = normalizeInviteGrants(input.grants);
        if (!email || email.length > 254 || !EMAIL.test(email) || !grants) throw fail('INVALID_INPUT', 422);
        const data = await rpc(sb, 'admin_invite_create', { p_actor: actor, p_email: email, p_grants: grants });
        return sendInvite(sb, request, data.invite);
      } catch (e) { return failure(e); }
    },
  };
}
