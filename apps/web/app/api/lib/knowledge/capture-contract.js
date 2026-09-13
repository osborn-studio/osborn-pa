import { createHash } from 'node:crypto';

export const CAPTURE_HASH_VERSION = 'capture-json-v2.1';
export const URL_NORMALIZATION_VERSION = 'url-conservative-v1';
export const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHORT_HOSTS = new Set(['xhslink.com', 'www.xhslink.com', 'xhslink.cn', 't.cn', 'url.cn']);
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { code: status === 413 ? 'CAPTURE_TOO_LARGE' : 'INVALID_CAPTURE', status }); };
const oneOf = (value, choices, field) => { if (!choices.includes(value)) fail(`Invalid ${field}`); return value; };
// PostgreSQL JSONB/text rejects NUL and unpaired UTF-16 surrogates. Reject
// before hashing so UTF-8 replacement cannot silently change captured content.
function validText(value) {
  if (typeof value === 'string' && (value.includes('\0') || !value.isWellFormed())) fail('Invalid capture text');
}
function timezone(value) {
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; } catch { return null; }
}
function utcTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) fail('Invalid captured_at: UTC timestamp required');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.getUTCFullYear()<1970 || parsed.toISOString().slice(0, 19) !== value.slice(0, 19)) fail('Invalid captured_at');
  return parsed;
}

/** Identity normalization only; network fetches must also enforce SSRF protection. */
export function normalizeCaptureUrl(value) {
  let url;
  try { url = new URL(value); } catch { fail('Invalid URL'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) fail('Unsupported URL');
  url.hash = '';
  // Re-serialization can change signed query strings. Preserve all query bytes
  // except explicitly named UTM marketing fields, without sorting or deduping.
  const parts = url.search.slice(1).split('&').filter(part => !/^utm_(source|medium|campaign|term|content|id)=/i.test(part));
  url.search = parts.join('&');
  return url.href;
}

/** Pure validation. The receipt transaction freezes derived dates on first insert. */
export function parseCapture(body, { now = new Date(), accountTimezone = 'UTC' } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Invalid request');
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_CAPTURE_BYTES) fail('Capture too large', 413);
  const capture = body.capture;
  if (!capture || typeof capture !== 'object' || Array.isArray(capture) || capture.contract_version !== 2) fail('Invalid contract_version');
  if (!UUID.test(capture.client_event_uuid || '')) fail('Invalid client_event_uuid');
  if (!Number.isSafeInteger(capture.capture_epoch) || capture.capture_epoch < 0) fail('Invalid capture_epoch');
  const type = oneOf(body.type, ['url', 'text'], 'type');
  if (typeof body.content !== 'string' || !body.content.trim()) fail('Invalid content');
  if (body.channel != null && (typeof body.channel !== 'string' || body.channel.length > 64)) fail('Invalid channel');
  if (capture.capture_timezone != null && (typeof capture.capture_timezone !== 'string' || capture.capture_timezone.length > 100)) fail('Invalid capture_timezone');
  for (const value of [body.content, body.channel, capture.capture_timezone]) validText(value);
  const originalTime = utcTimestamp(capture.captured_at);
  const intent = oneOf(capture.intent, ['manual', 'import', 'discovery_adoption'], 'intent');
  const processingMode = oneOf(capture.processing_mode ?? 'async', ['async', 'sync'], 'processing_mode');
  let supplied = null;
  if (capture.supplied_body != null) {
    const value = capture.supplied_body;
    if (typeof value !== 'object' || typeof value.text !== 'string' || !value.text.trim()) fail('Invalid supplied_body');
    validText(value.text);
    supplied = { format: oneOf(value.format, ['markdown', 'text', 'html'], 'body format'), text: value.text,
      coverage: oneOf(value.coverage, ['full_page', 'selection', 'unknown'], 'coverage') };
  }
  const bodyHash = supplied ? hash(supplied.text) : type === 'text' ? hash(body.content) : null;
  const semantic = { version: CAPTURE_HASH_VERSION, type, content: body.content, channel: body.channel ?? 'web',
    capture_epoch: capture.capture_epoch, captured_at: capture.captured_at, capture_timezone: capture.capture_timezone ?? null,
    intent, processing_mode: processingMode, supplied_body: supplied ? { format: supplied.format, coverage: supplied.coverage, body_hash: bodyHash } : null };
  const requestedTimezone = capture.capture_timezone ? timezone(capture.capture_timezone) : null;
  const effectiveTimezone = requestedTimezone || timezone(accountTimezone) || 'UTC';
  const timeCorrected = originalTime.getTime() > now.getTime() + 5 * 60000;
  const effectiveTime = timeCorrected ? now : originalTime;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', { timeZone: effectiveTimezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(effectiveTime).map(part => [part.type, part.value]));
  const urlNorm = type === 'url' ? normalizeCaptureUrl(body.content) : null;
  return { ...semantic, request_hash: hash(JSON.stringify(semantic)), hash_version: CAPTURE_HASH_VERSION,
    client_event_uuid: capture.client_event_uuid.toLowerCase(), body_hash: bodyHash, supplied_body: supplied,
    effective_captured_at: effectiveTime.toISOString(), effective_timezone: effectiveTimezone,
    timezone_source: requestedTimezone ? 'client' : 'account_fallback', time_corrected: timeCorrected,
    local_date: `${parts.year}-${parts.month}-${parts.day}`, url_norm: urlNorm, normalization_version: URL_NORMALIZATION_VERSION,
    identity_state: urlNorm && SHORT_HOSTS.has(new URL(urlNorm).hostname) ? 'pending_resolution' : 'resolved',
    extraction_state: supplied || type === 'text' ? 'pending' : 'link_only' };
}
