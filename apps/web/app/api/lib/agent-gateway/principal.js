// app/api/lib/agent-gateway/principal.js
// resolveAgentPrincipal (agent gateway spec §3.3, G1): the gateway's ONLY credential is `Authorization: Bearer <api_token of
// kind agent>`. It never reads cookies (so there is no session/credential conflict to resolve), never looks at a legacy
// bearer or service principal, and refuses a token in the URL without parsing it. Everything that is not a live agent token is
// the same 401; an infrastructure failure while resolving is a 503 (fail closed, but not a verdict on the credential).
import { AGENT_SCOPES, isTokenShape, resolveApiToken } from '../auth/api-token.js';
import { getServiceSupabase } from '../knowledge/supabase.js';

const UNAUTHORIZED = Object.freeze({ ok: false, status: 401, code: 'UNAUTHORIZED' });
const UNAVAILABLE = Object.freeze({ ok: false, status: 503, code: 'TEMPORARILY_UNAVAILABLE' });
const BEARER = /^Bearer[ \t]+([^\s,]+)$/i;

/**
 * @param {Request} request
 * @param {{ getDb?: () => object, now?: () => Date, resolveToken?: Function }} [deps]
 * @returns {Promise<{ok:true,userId:string,tokenId:string,scopes:string[],expiresAt:string}|{ok:false,status:401|503,code:string}>}
 */
export async function resolveAgentPrincipal(request, deps = {}) {
  const { getDb = getServiceSupabase, now = () => new Date(), resolveToken = resolveApiToken } = deps;
  try {
    // A token in the URL is refused before anything else looks at it (URLs end up in logs and history).
    let search;
    try { search = new URL(request.url).searchParams; } catch { return UNAUTHORIZED; }
    if (search.has('token')) return UNAUTHORIZED;
    const header = request.headers.get('authorization');
    const match = typeof header === 'string' ? BEARER.exec(header.trim()) : null;
    if (!match || !isTokenShape(match[1])) return UNAUTHORIZED;
    const resolved = await resolveToken(getDb(), match[1]);
    if (!resolved?.ok) return resolved?.code === 'TOKEN_RESOLVE_FAILED' ? UNAVAILABLE : UNAUTHORIZED;
    if (resolved.kind !== 'agent') return UNAUTHORIZED;
    const expiresAtMs = Date.parse(resolved.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now().getTime()) return UNAUTHORIZED;
    const scopes = Array.isArray(resolved.scopes) ? [...new Set(resolved.scopes)] : [];
    if (scopes.length < 1 || !scopes.every(scope => AGENT_SCOPES.includes(scope))) return UNAUTHORIZED;
    return { ok: true, userId: resolved.userId, tokenId: resolved.id, scopes, expiresAt: resolved.expiresAt };
  } catch {
    return UNAVAILABLE;
  }
}
