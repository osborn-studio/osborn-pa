import { randomUUID } from 'node:crypto';
import { parseCapture } from './capture-contract.js';
import { readCaptureEpoch } from './capture-store.js';
import { knowledgeCaptureEnabled } from './capture-rollout.js';
import { isInternalUrl } from './extract.js';

export function legacyCanonicalIngestEnabled(userId, env = process.env) {
  return knowledgeCaptureEnabled(userId, { ...env, KNOWLEDGE_CAPTURE_V2: env.KNOWLEDGE_LEGACY_INGEST_V2 });
}

const CONFLICTS = new Set(['CAPTURE_EPOCH_CHANGED', 'LEGACY_CAPTURE_DISABLED', 'IDEMPOTENCY_CONFLICT',
  'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED', 'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED']);
const STATUSES = new Set(['queued', 'duplicate', 'duplicate_skipped', 'duplicate_needs_decision']);

/** The caller authenticates userId; this function never accepts request provenance.
 * Old clients have no frozen operation ID: each delivery gets a receipt, while
 * identity/strategy/external-ID dedupe is serialized inside the canonical DB.
 * Never rebase an epoch conflict or fall back to a second writer after dispatch.
 */
export async function saveLegacyCapture(payload, { db, userId, now = () => new Date(), eventId = randomUUID } = {}) {
  try {
    if (payload.type === 'url' && isInternalUrl(payload.content)) {
      return { error: 'Invalid URL (internal address)', statusCode: 400 };
    }
    const strategy = payload.strategy || 'auto';
    if (!['auto', 'skip', 'ask', 'overwrite'].includes(strategy)) return { error: 'INVALID_CAPTURE', statusCode: 400 };
    const epoch = await readCaptureEpoch(db, userId);
    const instant = now();
    const input = { type: payload.type, content: payload.content, channel: payload.channel || 'web', capture: {
      contract_version: 2, client_event_uuid: eventId(), capture_epoch: epoch,
      captured_at: instant.toISOString(), capture_timezone: 'UTC', intent: 'import', processing_mode: 'async',
      ...(payload.type === 'url' && payload.extracted?.content?.trim() ? {
        supplied_body: { format: 'text', text: payload.extracted.content, coverage: 'unknown' },
      } : {}),
    } };
    const capture = parseCapture(input, { now: instant });
    const options = { strategy, title: payload.extracted?.title || null, external: payload.external || null };
    if (Buffer.byteLength(JSON.stringify(options)) > 16384) return { error: 'INVALID_LEGACY_OPTIONS', statusCode: 400 };
    const { data, error } = await db.rpc('knowledge_capture_legacy', { p_user: userId, p_capture: capture, p_options: options });
    if (error) return { error: 'CAPTURE_UNAVAILABLE', code: 'CAPTURE_UNAVAILABLE', statusCode: 503 };
    if (data?.ok === false && CONFLICTS.has(data.code)) {
      return { error: data.code, code: data.code, statusCode: 409 };
    }
    if (data?.ok !== true || !STATUSES.has(data.status) || !data.canonical?.content_item_id || !data.canonical?.id) {
      return { error: 'CAPTURE_UNAVAILABLE', code: 'CAPTURE_UNAVAILABLE', statusCode: 503 };
    }
    return { result: data };
  } catch (error) {
    if (['INVALID_CAPTURE', 'CAPTURE_TOO_LARGE'].includes(error?.code)) {
      return { error: error.code, code: error.code, statusCode: error.status || 400 };
    }
    return { error: 'CAPTURE_UNAVAILABLE', code: 'CAPTURE_UNAVAILABLE', statusCode: 503 };
  }
}
