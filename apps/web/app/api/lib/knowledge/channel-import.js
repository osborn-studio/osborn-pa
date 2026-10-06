import { normalizeCaptureUrl } from './capture-contract.js';
import { extractContent, isInternalUrl } from './extract.js';

// Legacy-channel canonical import (knowledge loop item 1, 2026-10-06). Telegram, clipper and
// other legacy-channel saves that carry a body land through the service-only
// knowledge_channel_import RPC: one transaction creates the legacy row and the canonical import
// (identity + unverified revision + receipt), the IMA connector's shape that Brain accepts.
// Saves without a body (bookmarks), explicit overwrite/ask strategies (skip, overwrite, ask), and a database without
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
  // skip/overwrite/ask keep their legacy duplicate contract (duplicate_skipped etc.) on the legacy path.
  return CHANNELS.has(payload?.channel) && (payload.strategy === undefined || payload.strategy === 'auto');
}

/** payload is SDK-normalized; returns { result } | { error, code, statusCode } | { fallback: true }. */
// External id (same channel) or canonical URL already known → the duplicate (or removed) result,
// without fetching the page. Any lookup failure simply continues to extraction.
async function probeKnown(db, userId, payload, urlNorm) {
  try {
    let savedId = null;
    let reason = null;
    const externalId = payload.external?.id;
    if (externalId != null && EXTERNAL_ID.test(String(externalId))) {
      const row = await db.from('saved_urls').select('id').eq('user_id', userId).eq('channel', payload.channel)
        .eq('external_id', externalId).maybeSingle();
      if (row.data?.id) { savedId = row.data.id; reason = 'external_id'; }
    }
    let item = null;
    if (savedId) {
      const read = await db.from('content_item').select('id,canonical_id,canonical_path,removed_at').eq('user_id', userId)
        .eq('saved_url_id', savedId).limit(1).maybeSingle();
      item = read.data ?? null;
    } else {
      const read = await db.from('content_item').select('id,canonical_id,canonical_path,removed_at,saved_url_id').eq('user_id', userId)
        .eq('url_norm', urlNorm).limit(1).maybeSingle();
      item = read.data ?? null;
      if (item) { savedId = item.saved_url_id ?? null; reason = 'url'; }
    }
    if (!reason) return null;
    if (item?.removed_at) return refusal('ITEM_REMOVED', 409);
    const article = { title: null, url: payload.content.trim(), external_id: externalId ?? null };
    return finish(db, userId, { ok: true, status: 'duplicate', reason, saved_id: savedId, item_id: item?.id ?? null,
      canonical_id: item?.canonical_id ?? null, canonical_path: item?.canonical_path ?? null }, article, payload);
  } catch {
    return null;
  }
}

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
      // Cheap identity probe before any network fetch, so a retried or already-saved link
      // returns at once (the RPC still re-checks transactionally for concurrent saves).
      const known = await probeKnown(db, userId, payload, urlNorm);
      if (known) return known;
      let extracted;
      try {
        extracted = await extract(url);
      } catch {
        return { fallback: true };
      }
      body = text(extracted?.content);
      title = title ?? text(extracted?.title);
      // Hand the finished extraction to the legacy path so a bookmark is not fetched twice.
      if (!body?.trim()) return { fallback: true, extracted };
    }
  } else {
    body = body ?? text(payload.content);
  }
  if (!body?.trim()) return { fallback: true };
  const external = payload.external ?? {};
  // An external id the RPC cannot represent keeps the legacy path, which dedupes it as before.
  if (external.id != null && !EXTERNAL_ID.test(String(external.id))) return { fallback: true };
  const article = {
    external_id: external.id ?? null,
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
  if (data.status !== 'queued' && data.status !== 'duplicate') return refusal('CAPTURE_UNAVAILABLE', 503);
  return finish(db, userId, data, article, payload);
}

async function finish(db, userId, data, article, payload) {
  // A duplicate describes the record actually reused, as the legacy buildDuplicateResult did.
  let existing = null;
  if (data.status === 'duplicate' && data.saved_id) {
    try {
      const read = await db.from('saved_urls').select('id,title,url,obsidian_path,tags,created_at,external_id,corpus_state,action_state')
        .eq('id', data.saved_id).eq('user_id', userId).maybeSingle();
      existing = read.error ? null : read.data;
    } catch {
      existing = null;
    }
  }
  return { result: legacyResult(data, article, payload, existing) };
}

// The existing /api/knowledge-save response contract (services/knowledge-save.js), so current
// clients (clippers, Discord, Feishu, knowledge-mcp) keep working: canonical.id is the saved row,
// canonical.canonical_id / content_item_id carry canonical identity. PA owns the canonical path.
function legacyResult(data, article, payload, existing = null) {
  const sourceUrl = existing ? (existing.url?.startsWith('note://') ? null : existing.url ?? null) : article.url;
  const obsidianPath = existing?.obsidian_path ?? null;
  return {
    ok: true,
    id: data.saved_id ?? null,
    title: (existing ? existing.title : article.title) || sourceUrl || 'Untitled',
    folder: existing ? '' : '00-inbox',
    tags: existing ? (existing.tags ?? []) : [`source/${payload.channel}`],
    status: data.status,
    obsidian_path: obsidianPath,
    canonical: {
      id: data.saved_id ?? null,
      canonical_id: data.canonical_id ?? null,
      canonical_key: null,
      identity_signal: data.reason ?? (article.url ? 'url' : 'body'),
      content_item_id: data.item_id ?? null,
      source_asset_id: null,
      version_id: null,
      revision_id: data.revision_id ?? null,
      bridge_state: 'imported',
      source_url: sourceUrl,
      obsidian_path: obsidianPath,
      // PA's canonical path, separate from any local Obsidian materialization.
      canonical_path: data.canonical_path ?? null,
      saved_at: existing?.created_at ?? data.saved_at ?? null,
      external_id: existing ? (existing.external_id ?? null) : article.external_id,
      // Same shape as the legacy builder; the Reader opens the saved row (no vault needed).
      deep_link_candidates: { web_reader: data.saved_id ? `/knowledge?open=${data.saved_id}` : null, source_url: sourceUrl, obsidian_path: obsidianPath },
    },
    lifecycle: {
      corpus_state: existing?.corpus_state || 'pending',
      action_state: existing?.action_state || 'pending',
      review_status: 'pending',
    },
    // Same fields as the legacy builder: a new import awaits local materialization; no vault queue row.
    materialization: data.status === 'duplicate'
      ? { status: 'duplicate', sync_status: 'already_exists', queue_id: null }
      : { status: 'queued', sync_status: 'pending_sync', queue_id: null },
    materialization_state: 'pending',
    duplicate: data.status === 'duplicate'
      ? { behavior: 'reuse_existing', existing_id: data.saved_id ?? null, existing_obsidian_path: obsidianPath, saved_at: existing?.created_at ?? null, reason: data.reason ?? null }
      : null,
    ...(data.status === 'duplicate' ? { duplicate_reason: data.reason ?? null } : {}),
  };
}
