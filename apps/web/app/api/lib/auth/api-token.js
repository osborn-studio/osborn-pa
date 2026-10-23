// app/api/lib/auth/api-token.js
// Personal API tokens and service principals (second-user design §3.1, migration
// 20261010100000_access_model). The database stores only sha256(token); this module hashes a
// well-formed token (32 random bytes as 43-character base64url) and calls the RPCs:
//   issue_api_token           — session client (auth.uid() owns the token); plaintext returned once.
//   resolve_api_token         — service client; {user_id, kind} for an unrevoked token.
//   resolve_service_principal — service client; {id, kind, tenant_scope} for an unrevoked principal.
// Malformed input never reaches the database, and every failure is a stable `{ok:false, code}`.
//
// Kind `agent` (agent gateway spec §3.1, migration 20261023130000): a personal token with a non-empty subset of
// AGENT_SCOPES and a mandatory expiry (1 hour .. 90 days, measured by the database). Its scopes and expiry travel
// with resolve_api_token; every other kind keeps its previous behaviour. Which routes accept which kind stays the
// caller's business (resolve-user.js `principals.api_token`): nothing here makes an agent token valid anywhere.

import { createHash } from 'node:crypto';

export const API_TOKEN_KINDS = ['clipper', 'ima_connector', 'bot', 'agent'];
/** The only scopes an `agent` token can carry (the database CHECK is the authority; this is the local mirror). */
export const AGENT_SCOPES = Object.freeze(['knowledge:read', 'knowledge:capture', 'life:read', 'life:write']);
export const AGENT_TOKEN_MIN_SECONDS = 3600;
export const AGENT_TOKEN_MAX_SECONDS = 90 * 86400;
export const SERVICE_PRINCIPAL_KINDS = ['owner_integration', 'brain_worker', 'materializer_device', 'scheduler'];
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for exactly 43 base64url characters (32 random bytes, unpadded). */
export function isTokenShape(token) {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

/** sha256 hex of a well-formed token; throws TOKEN_SHAPE otherwise so garbage never hits the DB. */
export function hashToken(token) {
  if (!isTokenShape(token)) throw new Error('TOKEN_SHAPE');
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

async function callRpc(db, name, params, failureCode) {
  if (!db || typeof db.rpc !== 'function') return { ok: false, code: failureCode };
  try {
    const { data, error } = (await db.rpc(name, params)) ?? {};
    if (error || !data || typeof data !== 'object') return { ok: false, code: failureCode };
    return data;
  } catch {
    return { ok: false, code: failureCode };
  }
}

const isUuid = value => typeof value === 'string' && UUID_PATTERN.test(value);
const isTimestamp = value => typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
const isAgentScopeList = value => Array.isArray(value) && value.length >= 1 && value.every(scope => AGENT_SCOPES.includes(scope));

/**
 * @returns {Promise<{ok:true,id:string,userId:string,kind:string|null,scopes:string[],expiresAt:string|null}|{ok:false,code:string}>}
 */
export async function resolveApiToken(db, token) {
  if (!isTokenShape(token)) return { ok: false, code: 'TOKEN_SHAPE' };
  const data = await callRpc(db, 'resolve_api_token', { p_hash: hashToken(token) }, 'TOKEN_RESOLVE_FAILED');
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'TOKEN_RESOLVE_FAILED' };
  if (!isUuid(data.id) || !isUuid(data.user_id) || (data.kind !== null && !API_TOKEN_KINDS.includes(data.kind))) {
    return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  }
  // A database that predates the gateway migration answers without scopes / expires_at: fine for non-agent kinds
  // (agent tokens cannot exist there), a failure for an agent token.
  const scopes = data.scopes === undefined ? [] : data.scopes;
  const expiresAt = data.expires_at === undefined ? null : data.expires_at;
  if (!Array.isArray(scopes) || !scopes.every(scope => typeof scope === 'string')) return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  if (expiresAt !== null && !isTimestamp(expiresAt)) return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  if (data.kind === 'agent' && (!isAgentScopeList(scopes) || expiresAt === null)) return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  return { ok: true, id: data.id, userId: data.user_id, kind: data.kind, scopes, expiresAt };
}

/**
 * @returns {Promise<{ok:true,id:string,kind:string,tenantScope:object}|{ok:false,code:string}>}
 */
export async function resolveServicePrincipal(db, token) {
  if (!isTokenShape(token)) return { ok: false, code: 'TOKEN_SHAPE' };
  const data = await callRpc(db, 'resolve_service_principal', { p_hash: hashToken(token) }, 'TOKEN_RESOLVE_FAILED');
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'TOKEN_RESOLVE_FAILED' };
  const scope = data.tenant_scope;
  if (!isUuid(data.id) || !SERVICE_PRINCIPAL_KINDS.includes(data.kind) || !scope || typeof scope !== 'object' || Array.isArray(scope)) {
    return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  }
  return { ok: true, id: data.id, kind: data.kind, tenantScope: scope };
}

/**
 * Issue a personal token for the signed-in user (db must be the session client). `agent` tokens need
 * `{ scopes, expiresInSeconds }`; every other kind refuses them and calls the RPC exactly as before.
 * @returns {Promise<{ok:true,id:string,token:string,kind:string,label:string|null,createdAt:string,scopes?:string[],expiresAt?:string}|{ok:false,code:string}>}
 */
export async function issueApiToken(db, kind, label = null, { scopes, expiresInSeconds } = {}) {
  if (!API_TOKEN_KINDS.includes(kind)) return { ok: false, code: 'TOKEN_KIND_INVALID' };
  if (label !== null && label !== undefined && (typeof label !== 'string' || label.trim().length > 80)) return { ok: false, code: 'INVALID_INPUT' };
  const params = { p_kind: kind, p_label: label ?? null };
  if (kind === 'agent') {
    if (!isAgentScopeList(scopes)) return { ok: false, code: 'TOKEN_SCOPES_INVALID' };
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < AGENT_TOKEN_MIN_SECONDS || expiresInSeconds > AGENT_TOKEN_MAX_SECONDS) {
      return { ok: false, code: 'TOKEN_EXPIRY_INVALID' };
    }
    params.p_scopes = [...new Set(scopes)];
    params.p_expires_in_seconds = expiresInSeconds;
  } else if (scopes !== undefined || expiresInSeconds !== undefined) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  const data = await callRpc(db, 'issue_api_token', params, 'TOKEN_ISSUE_FAILED');
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'TOKEN_ISSUE_FAILED' };
  if (!isUuid(data.id) || !isTokenShape(data.token) || !API_TOKEN_KINDS.includes(data.kind) || typeof data.created_at !== 'string') {
    return { ok: false, code: 'TOKEN_ISSUE_FAILED' };
  }
  const issued = { ok: true, id: data.id, token: data.token, kind: data.kind, label: data.label ?? null, createdAt: data.created_at };
  if (kind === 'agent') {
    if (data.kind !== 'agent' || !isAgentScopeList(data.scopes) || !isTimestamp(data.expires_at)) return { ok: false, code: 'TOKEN_ISSUE_FAILED' };
    return { ...issued, scopes: data.scopes, expiresAt: data.expires_at };
  }
  return issued;
}

/**
 * A brain_worker principal by token, revoked ones included: the erase channel must still accept the
 * principal whose last tenant was just deleted. Not a credential check for any other use.
 * @returns {Promise<{ok:true,id:string,revoked:boolean}|{ok:false,code:string}>}
 */
export async function lookupBrainWorkerPrincipal(db, token) {
  if (!isTokenShape(token)) return { ok: false, code: 'TOKEN_SHAPE' };
  const data = await callRpc(db, 'brain_worker_principal_lookup', { p_hash: hashToken(token) }, 'TOKEN_RESOLVE_FAILED');
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'TOKEN_RESOLVE_FAILED' };
  if (!isUuid(data.id) || data.kind !== 'brain_worker' || typeof data.revoked !== 'boolean') return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  return { ok: true, id: data.id, revoked: data.revoked };
}

/**
 * Has any brain_worker principal ever been registered (revoked included)? Errors are `{ok:false}`:
 * the caller must treat an unknown answer as "yes" for the purpose of the legacy-token cutoff.
 * @returns {Promise<{ok:true,registered:boolean}|{ok:false,code:string}>}
 */
export async function brainWorkerPrincipalsRegistered(db) {
  const data = await callRpc(db, 'brain_worker_principal_count', {}, 'TOKEN_RESOLVE_FAILED');
  if (data.ok !== true || !Number.isSafeInteger(Number(data.count)) || Number(data.count) < 0) return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  return { ok: true, registered: Number(data.count) > 0 };
}

/**
 * The label of one of the user's own tokens, for pa.whoami (agent gateway spec §4). Scoped by user as well as id so a stale or
 * forged id can never read another user's row. Best effort by contract: any problem is `null`.
 * @returns {Promise<string|null>}
 */
export async function getApiTokenLabel(db, { userId, tokenId }) {
  if (!isUuid(userId) || !isUuid(tokenId) || !db || typeof db.from !== 'function') return null;
  try {
    const { data } = (await db.from('api_tokens').select('label, name').eq('id', tokenId).eq('user_id', userId).maybeSingle()) ?? {};
    const label = data?.label ?? data?.name ?? null;
    return typeof label === 'string' ? label.slice(0, 80) : null;
  } catch {
    return null;
  }
}
