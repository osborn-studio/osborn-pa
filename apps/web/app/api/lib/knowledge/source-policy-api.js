import { resolveAuthorizedUser } from '../auth/resolve-user.js';
import { getServiceSupabase } from './supabase.js';
import { readerResponse, readerError, readBoundedJson } from './reader-api.js';
import { knowledgeSourceSettingsEnabled, configuredSourceProviders, SOURCE_IDS, MAX_SOURCE_CAP_FEN, validProvider, validPrincipal } from './source-policy-rollout.js';

export const resolveSourceSession = request => resolveAuthorizedUser(request, { integrationToken: null });
export function validateSourcePolicy(body, providers) {
  const fields = ['source', 'expected_version', 'enabled', 'ocr_allowed', 'asr_allowed', 'provider', 'monthly_cap_fen'];
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).length !== fields.length || Object.keys(body).some(k => !fields.includes(k))
    || !SOURCE_IDS.includes(body.source)
    || !Number.isInteger(body.expected_version) || body.expected_version < 0 || body.expected_version > 2147483646
    || ['enabled', 'ocr_allowed', 'asr_allowed'].some(k => typeof body[k] !== 'boolean')
    || (body.provider !== null && (!validProvider(body.provider) || !providers[body.source]?.includes(body.provider)))
    || (body.monthly_cap_fen !== null && (!Number.isInteger(body.monthly_cap_fen) || body.monthly_cap_fen < 0 || body.monthly_cap_fen > MAX_SOURCE_CAP_FEN))
    || (body.enabled && (!body.provider || !Number.isInteger(body.monthly_cap_fen) || body.monthly_cap_fen < 1 || !(body.ocr_allowed || body.asr_allowed)))) {
    throw new Error('INVALID_POLICY');
  }
  return body;
}

export function createSourcePolicyHandler(method, {
  enabled = knowledgeSourceSettingsEnabled, resolveUser = resolveSourceSession,
  getDatabase = getServiceSupabase, providers = configuredSourceProviders,
} = {}) {
  return async request => {
    if (!enabled()) return readerError('NOT_FOUND', 404);
    try {
      const identity = await resolveUser(request);
      if (identity?.source !== 'session' || !validPrincipal(identity.userId)) return readerError('UNAUTHORIZED', 401);
      const user = identity.userId.toLowerCase();
      if (!enabled(user)) return readerError('NOT_FOUND', 404);
      let result;
      if (method === 'GET') {
        result = await getDatabase().rpc('knowledge_source_policies_current', { p_user: user });
      } else if (method === 'PUT') {
        if (request.headers.get('origin') !== new URL(request.url).origin) return readerError('ORIGIN_REJECTED', 403);
        const expected = request.headers.get('X-PA-Expected-Principal');
        if (!validPrincipal(expected) || expected.toLowerCase() !== user) return readerError('PRINCIPAL_MISMATCH', 403);
        let body;
        try { body = validateSourcePolicy(await readBoundedJson(request, 4096), providers()); }
        catch (error) { return readerError(error.status === 413 ? 'BODY_TOO_LARGE' : 'INVALID_POLICY', error.status === 413 ? 413 : 400); }
        result = await getDatabase().rpc('knowledge_source_policy_update', {
          p_user: user, p_source: body.source, p_expected_version: body.expected_version,
          p_enabled: body.enabled, p_ocr: body.ocr_allowed, p_asr: body.asr_allowed,
          p_provider: body.provider, p_cap: body.monthly_cap_fen,
        });
      } else return readerError('METHOD_NOT_ALLOWED', 405);
      if (result.error) {
        if (result.error.message === 'VERSION_CONFLICT') return readerError('VERSION_CONFLICT', 409);
        if (['22023', '22P02'].includes(result.error.code)) return readerError('INVALID_POLICY', 400);
        return readerError('TEMPORARILY_UNAVAILABLE', 503);
      }
      if (!result.data) return readerError('TEMPORARILY_UNAVAILABLE', 503);
      return readerResponse({ ...result.data, principal: user, providers: providers(), connectors_active: false, max_cap_fen: MAX_SOURCE_CAP_FEN });
    } catch { return readerError('TEMPORARILY_UNAVAILABLE', 503); }
  };
}
