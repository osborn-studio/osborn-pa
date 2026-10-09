// app/api/lib/auth/principal.js
// Unified principal representation (second-user design §3.2 "统一的主体表示", plan P0-b1 §1).
//
// Every resolution produces one principal:
//   { principal_type: 'session' | 'api_token' | 'service_principal' | 'legacy' | null,
//     kind:           api_token: clipper | ima_connector | bot
//                     service_principal: owner_integration | brain_worker | materializer_device | scheduler
//                     legacy: inbox | integration | cron | ima_connector  (null for the owner fallback)
//     user_id:        the resolved auth.users id, or null,
//     provenance:     'native' | 'legacy_inbox' | 'legacy_integration' | 'legacy_cron' | 'legacy_ima' | 'owner_fallback' | null }
//
// Routes authorize on principal_type and kind only. provenance exists for audit and retirement
// statistics (principal-observation.js) and never takes part in an authorization decision.
// The legacy `source` string every caller of resolveUserId already consumes is derived from the
// principal by principalSource(), so adding the principal changes no existing `{userId, source}`.

export const PRINCIPAL_TYPES = Object.freeze(['session', 'api_token', 'service_principal', 'legacy']);
export const LEGACY_KINDS = Object.freeze(['inbox', 'integration', 'cron', 'ima_connector']);
export const PROVENANCES = Object.freeze(['native', 'legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'owner_fallback']);

const LEGACY_PROVENANCE = Object.freeze({ inbox: 'legacy_inbox', integration: 'legacy_integration', cron: 'legacy_cron', ima_connector: 'legacy_ima' });
const LEGACY_SOURCE = Object.freeze({ inbox: 'inbox_token', integration: 'integration_token', cron: 'cron', ima_connector: 'ima_connector' });

const principal = (principal_type, kind, user_id, provenance) => Object.freeze({ principal_type, kind, user_id, provenance });

/** No credential resolved. */
export const NO_PRINCIPAL = principal(null, null, null, null);

export const sessionPrincipal = (userId) => principal('session', null, userId, 'native');
export const apiTokenPrincipal = (userId, kind) => principal('api_token', kind ?? null, userId, 'native');
export const servicePrincipal = (userId, kind) => principal('service_principal', kind, userId, 'native');
/** A shared environment credential (INBOX_TOKEN, INTEGRATION_TOKEN, CRON_SECRET, IMA_CONNECTOR_TOKEN) mapped to the owner. */
export function legacyPrincipal(userId, kind) {
  if (!LEGACY_PROVENANCE[kind]) throw new Error(`LEGACY_KIND_INVALID:${kind}`);
  return principal('legacy', kind, userId, LEGACY_PROVENANCE[kind]);
}
/** resolveUserIdOrOwner's transition fallback: nothing resolved, the owner is assumed (retired by P0-b2). */
export const ownerFallbackPrincipal = (userId) => principal('legacy', null, userId, 'owner_fallback');

/** The `source` string callers already consume, derived from the principal. */
export function principalSource(p) {
  switch (p?.principal_type) {
    case 'session': return 'session';
    case 'api_token': return 'api_token';
    case 'service_principal': return 'service_principal';
    case 'legacy': return p.provenance === 'owner_fallback' ? 'owner_fallback' : LEGACY_SOURCE[p.kind] ?? null;
    default: return null;
  }
}

/** The resolveUserId return value: `{userId, source}` exactly as before, plus the principal. */
export function resolution(p) {
  return { userId: p.user_id ?? null, source: principalSource(p), principal: p };
}
