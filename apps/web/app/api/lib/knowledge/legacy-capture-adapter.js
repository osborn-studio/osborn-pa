import { randomUUID } from 'node:crypto';
import { parseCapture } from './capture-contract.js';
import { readCaptureEpoch } from './capture-store.js';
import { knowledgeCaptureEnabled } from './capture-rollout.js';
import { isInternalUrl } from './extract.js';
import { tagResult } from './save-receipt.js';

export function legacyCanonicalIngestEnabled(userId, env = process.env) {
  if (!userId) return false;
  return knowledgeCaptureEnabled(userId, { ...env, KNOWLEDGE_CAPTURE_V2: env.KNOWLEDGE_LEGACY_INGEST_V2 });
}

const CONFLICTS = new Set(['CAPTURE_EPOCH_CHANGED', 'LEGACY_CAPTURE_DISABLED', 'IDEMPOTENCY_CONFLICT',
  'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED', 'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED']);
const STATUSES = new Set(['queued', 'duplicate', 'duplicate_skipped', 'duplicate_needs_decision']);

/**
 * The pure-ish half of a legacy capture: validate the payload, read the account's capture epoch, build the v2 envelope
 * and the canonical RPC options. Shared by saveLegacyCapture and the agent gateway (whose agent_capture RPC wraps the same
 * knowledge_capture_legacy call), so both write the same envelope.
 * Returns `{ failure }` (a ready-made saveLegacyCapture error result) or `{ capture, options }`. Programming errors from
 * parseCapture / the epoch read are thrown, exactly as before; callers own the try/catch.
 */
export async function buildLegacyCaptureInput(payload, { db, userId, now = () => new Date(), eventId = randomUUID, captureEpoch } = {}) {
  if (!payload || !['url', 'text'].includes(payload.type) || typeof payload.content !== 'string' || !payload.content.trim()) {
    return { failure: { error: 'INVALID_CAPTURE', code: 'INVALID_CAPTURE', statusCode: 400 } };
  }
  if (payload.extracted?.content != null && typeof payload.extracted.content !== 'string') {
    return { failure: { error: 'INVALID_CAPTURE', code: 'INVALID_CAPTURE', statusCode: 400 } };
  }
  const options = { strategy: payload.strategy || 'auto', title: payload.extracted?.title ?? null, external: payload.external ?? null };
  const text = (value, limit) => typeof value === 'string' && value.length <= limit && value.isWellFormed() && !value.includes('\0');
  const ext = options.external;
  const date = ext?.imported_at;
  const validDate = date == null || (text(date, 100) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10) === date.slice(0,10));
  if ((options.title !== null && !text(options.title, 1024)) || (ext !== null && (typeof ext !== 'object' || Array.isArray(ext)
    || !text(ext.id, 1024) || !ext.id.trim() || ['source_path','source_name'].some(k => ext[k] != null && !text(ext[k], 4096))))
    || !validDate || Buffer.byteLength(JSON.stringify(options)) > 16384) {
    return { failure: { error: 'INVALID_LEGACY_OPTIONS', code: 'INVALID_LEGACY_OPTIONS', statusCode: 400 } };
  }
  if (payload.type === 'url' && isInternalUrl(payload.content)) {
    return { failure: { error: 'Invalid URL (internal address)', statusCode: 400 } };
  }
  const strategy = payload.strategy || 'auto';
  if (!['auto', 'skip', 'ask', 'overwrite'].includes(strategy)) return { failure: { error: 'INVALID_CAPTURE', statusCode: 400 } };
  const epoch = captureEpoch ?? await readCaptureEpoch(db, userId);
  const instant = now();
  const input = { type: payload.type, content: payload.content, channel: payload.channel || 'web', capture: {
    contract_version: 2, client_event_uuid: eventId(), capture_epoch: epoch,
    captured_at: instant.toISOString(), capture_timezone: 'UTC', intent: 'import', processing_mode: 'async',
    ...(payload.type === 'url' && payload.extracted?.content?.trim() ? {
      supplied_body: { format: 'text', text: payload.extracted.content, coverage: 'unknown' },
    } : {}),
  } };
  return { capture: parseCapture(input, { now: instant }), options };
}

/** The caller authenticates userId; this function never accepts request provenance.
 * Old clients have no frozen operation ID: each delivery gets a receipt, while
 * identity/strategy/external-ID dedupe is serialized inside the canonical DB.
 * Never rebase an epoch conflict or fall back to a second writer after dispatch.
 */
export async function saveLegacyCapture(payload, { db, userId, now = () => new Date(), eventId = randomUUID } = {}) {
  try {
    const built = await buildLegacyCaptureInput(payload, { db, userId, now, eventId });
    if (built.failure) return built.failure;
    const { capture, options } = built;
    const { data, error } = await db.rpc('knowledge_capture_legacy', { p_user: userId, p_capture: capture, p_options: options });
    if (['22023', '22007', '22008'].includes(error?.code)) return { error: 'INVALID_LEGACY_OPTIONS', code: 'INVALID_LEGACY_OPTIONS', statusCode: 400 };
    if (error) return { error: 'CAPTURE_UNAVAILABLE', code: 'CAPTURE_UNAVAILABLE', statusCode: 503 };
    if (data?.ok === false && CONFLICTS.has(data.code)) {
      return { error: data.code, code: data.code, statusCode: 409 };
    }
    if (data?.ok !== true || !STATUSES.has(data.status) || !data.canonical?.content_item_id || !data.canonical?.id) {
      return { error: 'CAPTURE_UNAVAILABLE', code: 'CAPTURE_UNAVAILABLE', statusCode: 503 };
    }
    return { result: tagResult(data, 'legacy_capture') };
  } catch (error) {
    if (['INVALID_CAPTURE', 'CAPTURE_TOO_LARGE'].includes(error?.code)) {
      return { error: error.code, code: error.code, statusCode: error.status || 400 };
    }
    return { error: 'CAPTURE_UNAVAILABLE', code: 'CAPTURE_UNAVAILABLE', statusCode: 503 };
  }
}
