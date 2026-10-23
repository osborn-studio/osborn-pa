import { normalizeCaptureUrl } from './capture-contract.js';
import { isInternalUrl } from './extract.js';
import { tagResult } from './save-receipt.js';
import { autoAnalysisEnabled, autoAnalyzeSaved } from '../brain-cloud/auto-analysis.js';

// IMA connector import (Brain cloud migration M6). The scoped IMA connector token lands each
// article through the service-only knowledge_ima_import RPC: one transaction creates the legacy
// row and the canonical import (identity + unverified revision + receipt), the shape of the
// 2026-09-21 historical import that Brain can process after the owner authorizes it.
// No LLM classification or other paid enrichment runs here.

const REVIEW = { LEGACY_IDENTITY_REVIEW_REQUIRED: 'IDENTITY_REVIEW_REQUIRED' };
const refusal = (code, statusCode) => ({ error: code, code, statusCode });

/** payload is SDK-normalized and already passed imaConnectorScopeError; userId is the owner. */
export async function importImaArticle(payload, { db, userId }) {
  const isUrl = payload.type === 'url';
  let url = null;
  let urlNorm = null;
  if (isUrl) {
    url = payload.content.trim();
    try {
      urlNorm = normalizeCaptureUrl(url);
    } catch {
      return refusal('INVALID_IMA_URL', 400);
    }
    if (isInternalUrl(url)) return refusal('INVALID_IMA_URL', 400);
  }
  const body = isUrl ? payload.extracted?.content : (payload.extracted?.content ?? payload.content);
  if (typeof body !== 'string' || !body.trim()) return refusal('IMA_BODY_REQUIRED', 422);
  const external = payload.external;
  const article = {
    external_id: external.id,
    url,
    url_norm: urlNorm,
    title: payload.extracted?.title ?? null,
    body,
    source_path: external.source_path ?? null,
    source_name: external.source_name ?? null,
    imported_at: external.imported_at ?? null,
  };

  let data;
  let error;
  try {
    ({ data, error } = await db.rpc('knowledge_ima_import', { p_user: userId, p_article: article }));
  } catch {
    return refusal('CAPTURE_UNAVAILABLE', 503);
  }
  if (error?.code === '22023') return refusal('INVALID_IMA_IMPORT', 400);
  if (error) return refusal('CAPTURE_UNAVAILABLE', 503);
  if (data?.ok === false) {
    if (data.code === 'LEGACY_BODY_TOO_LARGE') return refusal('CAPTURE_TOO_LARGE', 413);
    return refusal(REVIEW[data.code] ?? data.code ?? 'IDENTITY_REVIEW_REQUIRED', 409);
  }
  const base = { ok: true, id: data?.saved_id, channel: 'ima', external_id: external.id };
  if (data?.ok === true && data.status === 'queued') {
    return { result: tagResult({ ...base, status: 'queued', canonical: { id: data.canonical_id, item_id: data.item_id, revision_id: data.revision_id },
      materialization_state: 'pending' }, 'ima_import') };
  }
  if (data?.ok === true && data.status === 'duplicate') {
    return { result: tagResult({ ...base, status: 'duplicate', duplicate_reason: data.reason, canonical: { id: data.canonical_id ?? null, item_id: data.item_id ?? null } }, 'ima_import') };
  }
  return refusal('CAPTURE_UNAVAILABLE', 503);
}

/**
 * Standing authorization: a newly imported (queued, not duplicate) IMA article is analyzed without a
 * Reader click when autoAnalysisEnabled(userId) — BRAIN_AUTO_ANALYSIS=ima and the user's
 * `brain_auto_analysis` grant. The import has committed; the outcome is additive (`result.analysis`)
 * and never changes it. Shared by the env connector token and personal `ima_connector` tokens.
 */
export async function afterImaImport(result, { db, userId }) {
  if (result?.status === 'queued' && (await autoAnalysisEnabled(userId))) {
    result.analysis = await autoAnalyzeSaved({ db, userId, savedId: result.id });
  }
  return result;
}
