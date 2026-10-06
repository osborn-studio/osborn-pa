import { normalizeCaptureUrl } from './capture-contract.js';
import { extractContent, isInternalUrl } from './extract.js';

// Legacy-channel canonical import (knowledge loop item 1, 2026-10-06). Telegram, clipper and
// other legacy-channel saves that carry a body land through the service-only
// knowledge_channel_import RPC: one transaction creates the legacy row and the canonical import
// (identity + unverified revision + receipt), the IMA connector's shape that Brain accepts.
// Saves without a body (bookmarks), explicit overwrite/ask strategies, and a database without
// the migration keep the legacy save path. No LLM classification or paid enrichment runs here.

const CHANNELS = new Set(['telegram', 'wechat', 'discord', 'chrome_clipper', 'safari_clipper', 'mobile_clip', 'webhook', 'manual', 'feishu']);
const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
const MISSING_FUNCTION = new Set(['42883', 'PGRST202']);
const REFUSALS = {
  LEGACY_IDENTITY_REVIEW_REQUIRED: ['IDENTITY_REVIEW_REQUIRED', 409],
  ITEM_REMOVED: ['ITEM_REMOVED', 409],
  LEGACY_BODY_TOO_LARGE: ['CAPTURE_TOO_LARGE', 413],
};
const refusal = (code, statusCode) => ({ error: code, code, statusCode });
const text = (value) => (typeof value === 'string' ? value : null);

export function channelImportEligible(payload) {
  return CHANNELS.has(payload?.channel) && (payload.strategy === undefined || payload.strategy === 'auto' || payload.strategy === 'skip');
}

/** payload is SDK-normalized; returns { result } | { error, code, statusCode } | { fallback: true }. */
export async function importChannelArticle(payload, { db, userId, extract = extractContent }) {
  const isUrl = payload.type === 'url';
  let url = null;
  let urlNorm = null;
  let title = text(payload.extracted?.title);
  let body = text(payload.extracted?.content);
  if (isUrl) {
    url = payload.content.trim();
    try {
      urlNorm = normalizeCaptureUrl(url);
    } catch {
      return { fallback: true };
    }
    if (isInternalUrl(url)) return { fallback: true };
    if (!body?.trim()) {
      try {
        const extracted = await extract(url);
        body = text(extracted?.content);
        title = title ?? text(extracted?.title);
      } catch {
        return { fallback: true };
      }
    }
  } else {
    body = body ?? text(payload.content);
  }
  if (!body?.trim()) return { fallback: true };
  const external = payload.external ?? {};
  const article = {
    external_id: EXTERNAL_ID.test(external.id ?? '') ? external.id : null,
    url,
    url_norm: urlNorm,
    title: title && title.length <= 1024 ? title : null,
    body,
    source_path: text(external.source_path),
    source_name: text(external.source_name),
    imported_at: text(external.imported_at),
  };

  let data;
  let error;
  try {
    ({ data, error } = await db.rpc('knowledge_channel_import', { p_user: userId, p_channel: payload.channel, p_article: article }));
  } catch {
    return refusal('CAPTURE_UNAVAILABLE', 503);
  }
  // Deploy order safety: until the migration is applied, keep today's legacy path.
  if (MISSING_FUNCTION.has(error?.code)) return { fallback: true };
  if (error?.code === '22023') return refusal('INVALID_CAPTURE', 400);
  if (error || !data) return refusal('CAPTURE_UNAVAILABLE', 503);
  if (data.ok === false) {
    const [code, status] = REFUSALS[data.code] ?? ['IDENTITY_REVIEW_REQUIRED', 409];
    return refusal(code, status);
  }
  const base = { ok: true, id: data.saved_id, title: article.title, channel: payload.channel };
  if (data.status === 'queued') {
    return { result: { ...base, status: 'queued', canonical: { id: data.canonical_id, item_id: data.item_id, revision_id: data.revision_id }, materialization_state: 'pending' } };
  }
  if (data.status === 'duplicate') {
    return { result: { ...base, status: 'duplicate', duplicate_reason: data.reason, canonical: { id: data.canonical_id ?? null, item_id: data.item_id ?? null } } };
  }
  return refusal('CAPTURE_UNAVAILABLE', 503);
}
