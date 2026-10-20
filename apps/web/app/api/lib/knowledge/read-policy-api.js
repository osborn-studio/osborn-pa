import { resolveAuthorizedUser } from '../auth/resolve-user.js';
import { getServiceSupabase } from './supabase.js';
import { knowledgeReaderEnabled, isUUID, readerResponse, readerError, readBoundedJson } from './reader-api.js';

export async function loadReadPolicy(database, userId) {
  const { data, error } = await database.rpc('knowledge_read_policy_current', { p_user: userId });
  if (error || !data) throw new Error('KNOWLEDGE_POLICY_QUERY_FAILED');
  return data;
}

function activation(body) {
  const fields = ['activate', 'event_uuid', 'expected_version', 'rule_min', 'value_min', 'allow_personal_override'];
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !fields.includes(key)) || body.activate !== true
    || !isUUID(body.event_uuid) || !Number.isSafeInteger(body.expected_version) || body.expected_version < 1
    || !Number.isInteger(body.rule_min) || body.rule_min < 0 || body.rule_min > 110
    || !Number.isInteger(body.value_min) || body.value_min < 0 || body.value_min > 100
    || typeof body.allow_personal_override !== 'boolean') throw new Error('INVALID_POLICY');
  return { activate: true, rule_min: body.rule_min, value_min: body.value_min, allow_personal_override: body.allow_personal_override };
}

export function createReadPolicyHandler(method, {
  enabled = knowledgeReaderEnabled, resolveUser = resolveAuthorizedUser, getDatabase = getServiceSupabase,
} = {}) {
  return async request => {
    if (!(await enabled())) return readerError('NOT_FOUND', 404);
    try {
      const identity = await resolveUser(request);
      if (!identity.userId) return readerError('UNAUTHORIZED', 401);
      if (!(await enabled(identity.userId))) return readerError('NOT_FOUND', 404);
      if (method === 'GET') return readerResponse(await loadReadPolicy(getDatabase(), identity.userId));
      if (method !== 'PUT') return readerError('METHOD_NOT_ALLOWED', 405);
      if (identity.source === 'session' && request.headers.get('origin') !== new URL(request.url).origin) return readerError('ORIGIN_REJECTED', 403);
      let body, payload;
      try { body = await readBoundedJson(request); payload = activation(body); }
      catch (error) { return readerError(error.status === 413 ? 'BODY_TOO_LARGE' : 'INVALID_POLICY', error.status === 413 ? 413 : 400); }
      const { data, error } = await getDatabase().rpc('knowledge_read_policy_activate', {
        p_user: identity.userId, p_event: body.event_uuid, p_expected_version: body.expected_version, p_payload: payload,
      });
      if (error) {
        if (['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(error.message)) {
          let extra = {};
          try {
            const version = JSON.parse(error.details).current_version;
            if (Number.isSafeInteger(version) && version >= 1) extra = { current_version: version };
          } catch {}
          return readerError(error.message, 409, extra);
        }
        if (['22023', '22P02'].includes(error.code)) return readerError('INVALID_POLICY', 400);
        return readerError('TEMPORARILY_UNAVAILABLE', 503);
      }
      return readerResponse(data);
    } catch { return readerError('TEMPORARILY_UNAVAILABLE', 503); }
  };
}
