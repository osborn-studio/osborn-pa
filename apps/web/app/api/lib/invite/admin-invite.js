// /api/admin/invite (second-user design §4.1). Admin browser session only (inviteAdminGate over
// ownerAdmin), same origin.
//   GET                          → the invite rows (admin_invite_list) + grant catalogue + Phase-1 defaults
//   POST {email, grants?}        → admin_invite_create, then Supabase Auth Admin inviteUserByEmail with
//                                  redirectTo <origin>/auth/callback?next=/auth/set-password
//   POST {action:'resend', id}   → admin_invite_resend, then inviteUserByEmail again
//   POST {action:'revoke', id}   → admin_invite_revoke (no email)
// The invite row is written first, so a failed email leaves a pending invite the admin can resend.
// Responses carry invite rows only: never the action link, provider error text or other users' data.
import { authCallbackUrl } from '../../../../lib/auth/redirects.js';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS, normalizeInviteGrants } from './grants.js';
import { ownerAdmin } from '../auth/integration-auth.js';
import { assertSameOrigin, fail, failure, readJson, reply } from './http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const REFUSAL_STATUS = { INVITE_EXISTS: 409, INVITE_EMAIL_EXISTS: 409, INVITE_ACCEPTED: 409, INVITE_REVOKED: 409, ACCOUNT_ACTIVE: 409, NOT_FOUND: 404 };
export const INVITE_REDIRECT_NEXT = '/auth/set-password';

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

async function sendInvite(sb, request, invite) {
  try {
    const { error } = await sb.auth.admin.inviteUserByEmail(invite.email, {
      redirectTo: authCallbackUrl(new URL(request.url).origin, INVITE_REDIRECT_NEXT),
    });
    if (!error) return reply({ ok: true, invite });
  } catch { /* fall through: provider failure is reported by a stable code only */ }
  return reply({ ok: false, code: 'INVITE_EMAIL_FAILED', invite }, 502);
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
          if (!['resend', 'revoke'].includes(input.action) || !UUID.test(String(input.id || ''))) throw fail('INVALID_INPUT', 422);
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
