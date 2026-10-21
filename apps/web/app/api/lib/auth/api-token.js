// app/api/lib/auth/api-token.js
// Personal API tokens and service principals (second-user design §3.1, migration
// 20261010100000_access_model). The database stores only sha256(token); this module hashes a
// well-formed token (32 random bytes as 43-character base64url) and calls the RPCs:
//   issue_api_token           — session client (auth.uid() owns the token); plaintext returned once.
//   resolve_api_token         — service client; {user_id, kind} for an unrevoked token.
//   resolve_service_principal — service client; {id, kind, tenant_scope} for an unrevoked principal.
// Malformed input never reaches the database, and every failure is a stable `{ok:false, code}`.
//
// Not yet wired into resolve-user.js or any route — P0-b does that.

import { createHash } from 'node:crypto';

export const API_TOKEN_KINDS = ['clipper', 'ima_connector', 'bot'];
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

/**
 * @returns {Promise<{ok:true,id:string,userId:string,kind:string|null}|{ok:false,code:string}>}
 */
export async function resolveApiToken(db, token) {
  if (!isTokenShape(token)) return { ok: false, code: 'TOKEN_SHAPE' };
  const data = await callRpc(db, 'resolve_api_token', { p_hash: hashToken(token) }, 'TOKEN_RESOLVE_FAILED');
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'TOKEN_RESOLVE_FAILED' };
  if (!isUuid(data.id) || !isUuid(data.user_id) || (data.kind !== null && !API_TOKEN_KINDS.includes(data.kind))) {
    return { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  }
  return { ok: true, id: data.id, userId: data.user_id, kind: data.kind };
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
 * Issue a personal token for the signed-in user (db must be the session client).
 * @returns {Promise<{ok:true,id:string,token:string,kind:string,label:string|null,createdAt:string}|{ok:false,code:string}>}
 */
export async function issueApiToken(db, kind, label = null) {
  if (!API_TOKEN_KINDS.includes(kind)) return { ok: false, code: 'TOKEN_KIND_INVALID' };
  if (label !== null && label !== undefined && (typeof label !== 'string' || label.trim().length > 80)) return { ok: false, code: 'INVALID_INPUT' };
  const data = await callRpc(db, 'issue_api_token', { p_kind: kind, p_label: label ?? null }, 'TOKEN_ISSUE_FAILED');
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'TOKEN_ISSUE_FAILED' };
  if (!isUuid(data.id) || !isTokenShape(data.token) || !API_TOKEN_KINDS.includes(data.kind) || typeof data.created_at !== 'string') {
    return { ok: false, code: 'TOKEN_ISSUE_FAILED' };
  }
  return { ok: true, id: data.id, token: data.token, kind: data.kind, label: data.label ?? null, createdAt: data.created_at };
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
