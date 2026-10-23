import { createHash } from 'node:crypto';
import { normalizeCaptureUrl, URL_NORMALIZATION_VERSION } from './capture-contract.js';
import { extractContent, isInternalUrl } from './extract.js';
import { tagResult } from './save-receipt.js';

// Legacy-channel canonical import (knowledge loop item 1, 2026-10-06). Telegram, clipper and
// other legacy-channel saves that carry a body land through the service-only
// knowledge_channel_import RPC: one transaction creates the legacy row and the canonical import
// (identity + unverified revision + receipt), the IMA connector's shape that Brain accepts.
// Saves without a body (bookmarks), explicit overwrite/ask strategies (skip, overwrite, ask), and a database without
// the migration keep the legacy save path. No LLM classification or paid enrichment runs here.

const CHANNELS = new Set(['telegram', 'wechat', 'discord', 'chrome_clipper', 'safari_clipper', 'mobile_clip', 'webhook', 'manual', 'feishu']);
const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
// PostgreSQL cannot store NUL or unpaired surrogates (22P05 / 22021): an invalid capture, not an outage.
const INVALID_TEXT = new Set(['22023', '22P05', '22021']);
const REFUSALS = {
  LEGACY_IDENTITY_REVIEW_REQUIRED: ['IDENTITY_REVIEW_REQUIRED', 409],
  ITEM_REMOVED: ['ITEM_REMOVED', 409],
  LEGACY_BODY_TOO_LARGE: ['CAPTURE_TOO_LARGE', 413],
};
const refusal = (code, statusCode) => ({ error: code, code, statusCode });
const text = (value) => (typeof value === 'string' ? value : null);
const storable = (value) => value == null || (typeof value === 'string' && !value.includes('\0') && value.isWellFormed());
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const ITEM_FIELDS = 'id,canonical_id,canonical_path,removed_at,saved_url_id,current_revision_id';

// Deploy order safety: only the entry function itself being absent means "migration not applied";
// a dependency missing inside it is a broken deployment and must not reopen the legacy path.
function missingEntryFunction(error) {
  return error?.code === 'PGRST202'
    || (error?.code === '42883' && /knowledge_channel_import\s*\(/.test(error.message ?? ''));
}

// One owned row by exact filters; a read error throws (callers decide whether to fail closed).
async function readOne(db, table, columns, filters) {
  let query = db.from(table).select(columns);
  for (const [column, value] of filters) query = query.eq(column, value);
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) throw Object.assign(new Error('CANONICAL_READ_FAILED'), { cause: error });
  return data ?? null;
}
const itemBy = (db, userId, column, value) => readOne(db, 'content_item', ITEM_FIELDS, [['user_id', userId], [column, value]]);
async function itemByAlias(db, userId, kind, version, hash) {
  const alias = await readOne(db, 'knowledge_identity_alias', 'item_id',
    [['user_id', userId], ['kind', kind], ['normalization_version', version], ['alias_hash', hash]]);
  return alias?.item_id ? itemBy(db, userId, 'id', alias.item_id) : null;
}

export function channelImportEligible(payload) {
  // skip/overwrite/ask keep their legacy duplicate contract (duplicate_skipped etc.) on the legacy path.
  return CHANNELS.has(payload?.channel) && (payload.strategy === undefined || payload.strategy === 'auto');
}

// External id (same channel) or canonical URL already known → the duplicate (or removed) result,
// without fetching the page. Any lookup failure continues to extraction and the transactional
// import, which re-checks identity under the account lock.
async function probeKnown(db, userId, payload, urlNorm) {
  try {
    let savedId = null;
    let reason = null;
    let item = null;
    const externalId = payload.external?.id;
    if (externalId != null && EXTERNAL_ID.test(String(externalId))) {
      const row = await readOne(db, 'saved_urls', 'id', [['user_id', userId], ['channel', payload.channel], ['external_id', externalId]]);
      if (row?.id) {
        savedId = row.id; reason = 'external_id';
        item = await itemBy(db, userId, 'saved_url_id', savedId);
      }
    }
    if (!reason) {
      item = await itemBy(db, userId, 'url_norm', urlNorm);
      if (item) { savedId = item.saved_url_id ?? null; reason = 'url'; }
    }
    if (!reason) return null;
    if (item?.removed_at) return refusal('ITEM_REMOVED', 409);
    const article = { title: null, url: payload.content.trim(), external_id: externalId ?? null };
    return finish(db, userId, { ok: true, status: 'duplicate', reason, saved_id: savedId, item_id: item?.id ?? null,
      canonical_id: item?.canonical_id ?? null, canonical_path: item?.canonical_path ?? null,
      imported: Boolean(item?.current_revision_id) }, article, payload);
  } catch {
    return null;
  }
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
  if (![body, title, external.source_path, external.source_name].every(storable)) return refusal('INVALID_CAPTURE', 400);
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
  if (missingEntryFunction(error)) return { fallback: true };
  if (INVALID_TEXT.has(error?.code)) return refusal('INVALID_CAPTURE', 400);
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
  if (data.status !== 'queued' && data.saved_id) {
    try {
      const read = await db.from('saved_urls').select('id,title,url,obsidian_path,tags,created_at,external_id,corpus_state,action_state')
        .eq('id', data.saved_id).eq('user_id', userId).maybeSingle();
      existing = read.error ? null : read.data;
    } catch {
      existing = null;
    }
  }
  // When the duplicate row could not be read, legacyResult fills source_url/external_id from the request.
  const fallback = data.status !== 'queued' && !existing;
  return { result: tagResult(legacyResult(data, article, payload, existing), 'channel_import',
    fallback ? { source_url_fallback: true, external_id_fallback: true } : {}) };
}

// The existing /api/knowledge-save response contract (services/knowledge-save.js), so current
// clients (clippers, Discord, Feishu, knowledge-mcp) keep working: canonical.id is the saved row,
// canonical.canonical_id / content_item_id carry canonical identity. PA owns the canonical path.
function legacyResult(data, article, payload, existing = null) {
  const isDuplicate = data.status !== 'queued';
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
      // Only an item carrying a canonical body (revision) is imported; a legacy row is not.
      bridge_state: data.status === 'queued' || data.imported !== false ? 'imported' : 'snapshot_required',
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
    materialization: isDuplicate
      ? { status: data.status, sync_status: 'already_exists', queue_id: null }
      : { status: 'queued', sync_status: 'pending_sync', queue_id: null },
    materialization_state: 'pending',
    duplicate: isDuplicate
      ? { behavior: data.behavior ?? 'reuse_existing', existing_id: data.saved_id ?? null, existing_obsidian_path: obsidianPath, saved_at: existing?.created_at ?? null, reason: data.reason ?? null,
        ...(data.status === 'duplicate_needs_decision' ? { suggested_actions: ['skip'] } : {}) }
      : null,
    ...(isDuplicate ? { duplicate_reason: data.reason ?? null } : {}),
  };
}

// Legacy-path guard (2026-10-06 audit P1). The legacy save may rewrite saved_urls.content
// (overwrite) or insert a URL variant whose canonical persistence re-points the item. Neither may
// touch an item that already carries a canonical body (a revision): such saves get the duplicate
// answer for their strategy, or 409 for overwrite. Unknown links and bodyless legacy items keep
// today's behaviour. Returns null to proceed, or a response; fails closed when identity is unknown.
const GUARD_STATUS = { skip: ['duplicate_skipped', 'skipped'], ask: ['duplicate_needs_decision', 'needs_decision'] };
export async function guardLegacySave(payload, { db, userId }) {
  const strategy = payload?.strategy ?? 'auto';
  const content = typeof payload?.content === 'string' ? payload.content : '';
  try {
    // The legacy service resolves owner/channel/external id first and answers with that record
    // without writing; keep that precedence (and its stable identity) for retries.
    const externalId = payload.external?.id;
    if (externalId != null && await readOne(db, 'saved_urls', 'id', [['user_id', userId], ['channel', payload.channel], ['external_id', externalId]])) {
      return null;
    }
    const found = [];
    if (payload.type === 'url') {
      const raw = content.trim();
      let urlNorm = null;
      try { urlNorm = normalizeCaptureUrl(raw); } catch { urlNorm = null; }
      if (urlNorm) {
        found.push(['url', await itemBy(db, userId, 'url_norm', urlNorm)]);
        found.push(['url', await itemByAlias(db, userId, 'url', URL_NORMALIZATION_VERSION, sha256(urlNorm))]);
      }
      const row = raw ? await readOne(db, 'saved_urls', 'id', [['user_id', userId], ['url', raw]]) : null;
      if (row?.id) found.push(['url', await itemBy(db, userId, 'saved_url_id', row.id)]);
    } else if (content.trim()) {
      found.push(['body', await itemByAlias(db, userId, 'body', 'body-exact-v1', sha256(content))]);
    }
    const hits = found.filter(([, item]) => item);
    if (hits.some(([, item]) => item.removed_at)) return refusal('ITEM_REMOVED', 409);
    const hit = hits.find(([, item]) => item.current_revision_id);
    if (!hit) return null;
    if (strategy === 'overwrite') return refusal('CANONICAL_OVERWRITE_UNSUPPORTED', 409);
    const [reason, item] = hit;
    const [status, behavior] = GUARD_STATUS[strategy] ?? ['duplicate', 'reuse_existing'];
    const article = { title: null, url: payload.type === 'url' ? content.trim() : null, external_id: payload.external?.id ?? null };
    return finish(db, userId, { ok: true, status, behavior, reason, saved_id: item.saved_url_id ?? null, item_id: item.id,
      canonical_id: item.canonical_id ?? null, canonical_path: item.canonical_path ?? null, imported: true }, article, payload);
  } catch {
    return refusal('CAPTURE_UNAVAILABLE', 503);
  }
}
