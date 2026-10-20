import { recordBridgeEvent, bridgeError } from '../lib/bridge/service.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { resolveAuthorizedUser } from '../lib/auth/resolve-user.js';
import { featureEnabled } from '../lib/auth/feature-flag.js';

export const KNOWLEDGE_STATUS_EVENTS = Object.freeze({
  read: 'knowledge.read', unread: 'knowledge.unread', archive: 'knowledge.archived',
  unarchive: 'knowledge.unarchived', star: 'knowledge.starred', unstar: 'knowledge.unstarred',
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (error, status) => Object.assign(new Error(error), { status, readerError: true });

async function readRequest(request) {
  if (Number(request.headers.get('content-length')) > 4096) throw failure('READER_REQUEST_TOO_LARGE', 413);
  const reader = request.body?.getReader();
  if (!reader) throw failure('INVALID_READER_REQUEST', 400);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) throw failure('READER_REQUEST_TOO_LARGE', 413);
      text += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(text + decoder.decode());
    if (!body || Array.isArray(body) || typeof body.id !== 'string' || !UUID.test(body.id)
      || typeof body.status !== 'string' || !Object.hasOwn(KNOWLEDGE_STATUS_EVENTS, body.status)) throw new Error();
    // Old external clients must upgrade; inventing a server UUID cannot make retries safe.
    if (body.event_id !== undefined) {
      if (body.event_uuid !== undefined || typeof body.event_id !== 'string' || !UUID.test(body.event_id)) throw new Error();
      return body;
    }
    if (body.event_uuid === undefined) throw failure('READER_CLIENT_UPGRADE_REQUIRED', 426);
    if (typeof body.event_uuid !== 'string' || !UUID.test(body.event_uuid)) throw new Error();
    return body;
  } catch (error) {
    if (error.readerError) throw error;
    throw failure('INVALID_READER_REQUEST', 400);
  } finally {
    try { await reader.cancel(); } catch { /* retain validation error */ }
    reader.releaseLock();
  }
}

export async function PATCH(request) {
  try {
    const { userId } = await resolveAuthorizedUser(request);
    if (!userId || !UUID.test(userId)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    // Second-user design §3.2: KNOWLEDGE_READER_V2 owner|allowlist (+ `knowledge_reader` grant).
    if (!(await featureEnabled('KNOWLEDGE_READER_V2', userId))) return Response.json({ error: 'Forbidden' }, { status: 403 });
    const body = await readRequest(request);
    const { id, status, event_uuid } = body;
    if (body.event_id !== undefined) {
      try {
        const result = await recordBridgeEvent(getServiceSupabase(), {
          userId, id, event_id: body.event_id, event_type: KNOWLEDGE_STATUS_EVENTS[status],
          expected_revision: body.expected_revision, occurred_at: body.occurred_at,
        });
        return Response.json({ ...result, receipt_status: result.status, id, status });
      } catch (error) {
        const response = bridgeError(error);
        return Response.json(response.body, { status: response.status });
      }
    }
    const { data, error } = await getServiceSupabase().rpc('knowledge_legacy_reader_status', {
      p_user: userId, p_saved: id, p_event: event_uuid, p_status: status,
    });
    if (error) {
      const known = { READER_NOT_FOUND: 404, CANONICAL_IMPORT_REQUIRED: 409,
        IDEMPOTENCY_CONFLICT: 409, LEGACY_READER_DRIFT: 409, READER_MAPPING_CONFLICT: 409, INVALID_READER_STATUS: 400 };
      if (Object.hasOwn(known, error.message)) throw failure(error.message, known[error.message]);
      throw failure(['55P03', '40P01', '40001', '57014'].includes(error.code) ? 'READER_RETRY_REQUIRED' : 'READER_UNAVAILABLE', 503);
    }
    if (!data?.ok) throw failure('READER_UNAVAILABLE', 503);
    return Response.json(data);
  } catch (error) {
    return Response.json({ error: error.readerError ? error.message : 'READER_UNAVAILABLE' }, { status: error.readerError ? error.status : 503 });
  }
}
