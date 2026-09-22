import { createHash } from 'node:crypto';
import { parseCapture, MAX_CAPTURE_BYTES } from '../app/api/lib/knowledge/capture-contract.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const invalid = () => { throw new Error('INVALID_DELIVERY'); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.includes(key));
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
const codes = new Set(['UNAUTHORIZED', 'CAPTURE_FORBIDDEN', 'CAPTURE_DISABLED', 'CAPTURE_EPOCH_CHANGED',
  'PRINCIPAL_MISMATCH', 'INVALID_CAPTURE', 'CAPTURE_TOO_LARGE', 'IDEMPOTENCY_CONFLICT',
  'LEGACY_CAPTURE_DISABLED', 'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED',
  'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED']);

/** Requires caller-assigned stable event IDs. No source IDs, timestamps or epochs are regenerated. */
export function freezeDelivery({ endpoint, principal, capture_epoch, entries }) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.href !== endpoint || url.username || url.password || url.search || url.hash ||
        url.pathname !== '/api/knowledge-save' || !UUID.test(principal || '') ||
        !Number.isSafeInteger(capture_epoch) || capture_epoch < 0 || !Array.isArray(entries) || entries.length < 1 || entries.length > 100 ||
        Buffer.byteLength(JSON.stringify(entries)) > 8 * 1024 * 1024) invalid();
    const events = new Set(), sources = new Set();
    for (const entry of entries) {
      if (!keys(entry, ['source_id', 'request']) || typeof entry.source_id !== 'string' || !entry.source_id.trim() ||
          entry.source_id.length > 1024 || !entry.source_id.isWellFormed() || entry.source_id.includes('\0') || sources.has(entry.source_id)) invalid();
      sources.add(entry.source_id);
      const input = entry.request;
      if (!keys(input, ['type', 'content', 'channel', 'capture']) || !keys(input.capture,
        ['contract_version', 'client_event_uuid', 'capture_epoch', 'captured_at', 'capture_timezone', 'intent', 'processing_mode', 'supplied_body']) ||
        (input.capture.supplied_body != null && !keys(input.capture.supplied_body, ['format', 'text', 'coverage']))) invalid();
      const parsed = parseCapture(input);
      if (parsed.intent !== 'import' || parsed.processing_mode !== 'async' || parsed.capture_epoch !== capture_epoch ||
          !UUID.test(input.capture.client_event_uuid) || events.has(parsed.client_event_uuid)) invalid();
      events.add(parsed.client_event_uuid);
    }
    const body = copy({ version: 'capture-delivery-v1', endpoint, principal, capture_epoch, entries });
    return { ...body, digest: sha(body) };
  } catch { invalid(); }
}

function receipt(body) {
  if (body?.ok !== true || !['queued', 'duplicate'].includes(body.status) || body.capture?.durable !== true ||
      !(body.capture.first_manual_collection === false ||
        (body.capture.first_manual_collection === null && body.processing?.identity_state === 'pending_resolution'))) return null;
  const result = { status: body.status, receipt_id: body.capture.receipt_id, item_id: body.canonical?.content_item_id,
    canonical_id: body.canonical?.canonical_id, saved_id: body.canonical?.id, queue_id: body.materialization?.pending_queue_id };
  return Object.entries(result).every(([key, value]) => key === 'status' || UUID.test(value || '')) ? result : null;
}
function validStoredReceipt(value, event) {
  return keys(value, ['status', 'receipt_id', 'item_id', 'canonical_id', 'saved_id', 'queue_id', 'client_event_uuid']) &&
    value.client_event_uuid === event &&
    ['queued', 'duplicate'].includes(value.status) && ['receipt_id', 'item_id', 'canonical_id', 'saved_id', 'queue_id'].every(key => UUID.test(value[key] || ''));
}
async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('INVALID_RESPONSE');
  const chunks = []; let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65536) { void reader.cancel().catch(() => {}); throw Error('INVALID_RESPONSE'); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { reader.releaseLock(); }
}

/** At-least-once delivery; accepted means a capture receipt, never scored or materialized. */
export async function deliverCaptureBatch({ manifest, endpoint, principal, token, state, checkpoint,
  fetchImpl = fetch, maxItems = 5, timeoutMs = 15000 }) {
  if (!keys(manifest, ['version', 'endpoint', 'principal', 'capture_epoch', 'entries', 'digest']) || manifest.version !== 'capture-delivery-v1') invalid();
  const frozen = freezeDelivery(manifest);
  if (frozen.digest !== manifest.digest || endpoint !== frozen.endpoint || principal !== frozen.principal ||
      typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token) || typeof checkpoint !== 'function' ||
      !Number.isInteger(maxItems) || maxItems < 1 || maxItems > 5 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) invalid();
  const progress = state === undefined ? { manifest_digest: frozen.digest, receipts: {} } : copy(state);
  const eventIds = new Set(frozen.entries.map(entry => entry.request.capture.client_event_uuid));
  if (!keys(progress, ['manifest_digest', 'receipts']) || progress.manifest_digest !== frozen.digest || !plain(progress.receipts) ||
      Object.entries(progress.receipts).some(([event, value]) => !eventIds.has(event) || !validStoredReceipt(value, event))) invalid();
  const receiptIds = new Set(Object.values(progress.receipts).map(value => value.receipt_id));
  if (receiptIds.size !== Object.keys(progress.receipts).length) invalid();
  const summary = stop_code => ({ scope: 'capture_receipts_only', accepted: Object.keys(progress.receipts).length,
    remaining: frozen.entries.length - Object.keys(progress.receipts).length, stop_code, state: copy(progress) });
  if (Object.keys(progress.receipts).length === frozen.entries.length) return summary(null);
  const request = async payload => {
    const result = await fetchImpl(endpoint, { method: payload === undefined ? 'GET' : 'POST', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
        'X-PA-Capture-Protocol': 'capture-v2', 'X-PA-Expected-Principal': principal },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    return { status: result.status, principal: result.headers.get('X-PA-Principal'), body: await boundedJson(result) };
  };
  const rejected = result => result.body?.ok === false && result.body.status === result.status &&
    result.status >= 400 && result.status < 600 && codes.has(result.body.code) ? result.body.code : null;
  let meta;
  try { meta = await request(); } catch { return summary('METADATA_UNAVAILABLE'); }
  if (rejected(meta)) return summary(rejected(meta));
  if (meta.status !== 200) return summary('METADATA_UNAVAILABLE');
  if (meta.principal !== principal) return summary('PRINCIPAL_MISMATCH');
  if (meta.status !== 200 || meta.body?.protocol !== 'capture-v2' || meta.body.contract_version !== 2 ||
      meta.body.expected_principal_required !== true || meta.body.max_capture_bytes !== MAX_CAPTURE_BYTES ||
      !Array.isArray(meta.body.accepted_intents) || !meta.body.accepted_intents.includes('import')) return summary('INVALID_METADATA');
  if (meta.body.capture_epoch !== frozen.capture_epoch) return summary('CAPTURE_EPOCH_CHANGED');
  let attempted = 0;
  for (const entry of frozen.entries) {
    const event = entry.request.capture.client_event_uuid;
    if (progress.receipts[event]) continue;
    if (attempted++ >= maxItems) break;
    let result;
    try { result = await request(entry.request); } catch { return summary('DELIVERY_UNCERTAIN'); }
    if (rejected(result)) return summary(rejected(result));
    const accepted = receipt(result.body);
    if (result.status !== 200) return summary('DELIVERY_UNCERTAIN');
    if (result.principal !== principal) return summary('RECEIPT_PRINCIPAL_MISMATCH');
    if (!accepted) return summary('RECEIPT_UNRECOGNIZED');
    if (result.body.capture.client_event_uuid !== event) return summary('RECEIPT_EVENT_MISMATCH');
    if (receiptIds.has(accepted.receipt_id)) return summary('RECEIPT_REUSED');
    accepted.client_event_uuid = event;
    progress.receipts[event] = accepted;
    try { await checkpoint(copy(progress)); } catch { throw Error('CHECKPOINT_FAILED'); }
    receiptIds.add(accepted.receipt_id);
  }
  return summary(null);
}
