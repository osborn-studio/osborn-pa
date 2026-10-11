import { createHash } from 'node:crypto';
import { currentBrainModel } from './model.js';
import { featureEnabled as hasFeatureGrant } from '../auth/feature-grant.js';

// Standing owner authorization (owner decision 2026-09-28): every article newly imported by the
// IMA connector is enqueued for cloud analysis without a Reader click. It is explicit and
// revocable configuration — BRAIN_AUTO_ANALYSIS=ima — and covers only the connector import path;
// historical articles and other channels still need the per-article Reader authorization.
// The budget ledger and max_jobs on the cloud worker remain the spending limits.
//
// Second-user design §3.3 (P0-c): the switch is per user — BRAIN_AUTO_ANALYSIS=ima AND the user's
// `brain_auto_analysis` feature grant (public.has_feature, feature-grant.js). The owner holds the
// grant (P0-a bootstrap), so nothing changes for him; everyone else is off until granted.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function defaultHasFeature(userId, feature) {
  const db = (await import('../knowledge/supabase.js')).getServiceSupabase();
  return hasFeatureGrant(db, userId, feature);
}

/**
 * @param {string} userId the user whose article was imported
 * @param {object} [env]
 * @param {{ hasFeature?: (userId: string, feature: string) => Promise<boolean> }} [deps]
 */
export async function autoAnalysisEnabled(userId, env = process.env, deps = {}) {
  if (env?.BRAIN_AUTO_ANALYSIS !== 'ima') return false;
  if (typeof userId !== 'string' || !UUID.test(userId.trim())) return false;
  try {
    const granted = await (deps.hasFeature ?? defaultHasFeature)(userId.trim().toLowerCase(), 'brain_auto_analysis');
    return granted === true;
  } catch {
    return false;
  }
}

// Owner decision 2026-10-11: the owner's deliberate captures — Telegram, the bookmarklet and the
// Chrome/Safari clippers — are analyzed like IMA imports, without a Reader click. Separate explicit and
// revocable switch (BRAIN_AUTO_ANALYSIS_CAPTURES=on) plus the same per-user brain_auto_analysis grant;
// other channels keep the per-article Reader authorization. Budget ledger and max_jobs still bound spend.
/** An extraction job created later than this after the article's first save belongs to a duplicate capture. */
export const NEW_CAPTURE_WINDOW_MS = 60 * 60 * 1000;

export const CAPTURE_AUTO_ANALYSIS_CHANNELS = Object.freeze(['telegram', 'mobile_clip', 'chrome_clipper', 'safari_clipper']);

/**
 * @param {string} userId the user who saved the capture
 * @param {string} channel the knowledge channel of the save
 */
export async function captureAutoAnalysisEnabled(userId, channel, env = process.env, deps = {}) {
  if (env?.BRAIN_AUTO_ANALYSIS_CAPTURES !== 'on') return false;
  if (!CAPTURE_AUTO_ANALYSIS_CHANNELS.includes(channel)) return false;
  if (typeof userId !== 'string' || !UUID.test(userId.trim())) return false;
  try {
    const granted = await (deps.hasFeature ?? defaultHasFeature)(userId.trim().toLowerCase(), 'brain_auto_analysis');
    return granted === true;
  } catch {
    return false;
  }
}

/** A stable RFC 9562 v8 UUID per content revision: a retried delivery replays one authorization. */
export function autoAnalysisAuthorizationId(revisionId) {
  const hex = createHash('sha256').update(`pa-ima-auto-analysis:${revisionId}`).digest('hex').slice(0, 32).split('');
  hex[12] = '8';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Never throws: the import has already committed, so the outcome is reported, not raised. */
export async function autoAnalyzeSaved({ db, userId, savedId }) {
  const call = async (action, input) => {
    const { data, error } = await db.rpc('brain_machine_access', { p_user: userId, p_action: action, p_input: input });
    if (error || !data || typeof data.ok !== 'boolean') return { ok: false, unavailable: true };
    return data;
  };
  try {
    const source = await call('source', { saved_id: savedId });
    if (source.unavailable) return { state: 'error', code: 'machine_unavailable' };
    if (!source.ok) return { state: 'skipped', code: source.code ?? 'source_unavailable' };
    const enqueued = await call('enqueue', {
      saved_id: savedId,
      pins: source.pins,
      model: await currentBrainModel(db, userId, autoAnalysisAuthorizationId(source.pins.revision_id)),
      authorize_external_processing: true,
      authorization_id: autoAnalysisAuthorizationId(source.pins.revision_id),
    });
    if (enqueued.unavailable) return { state: 'error', code: 'machine_unavailable' };
    if (!enqueued.ok) return { state: 'skipped', code: enqueued.code ?? 'source_unavailable' };
    return { state: 'queued', job_id: enqueued.job?.id ?? null };
  } catch {
    return { state: 'error', code: 'machine_unavailable' };
  }
}

/**
 * The asynchronous half of capture auto-analysis: when a capture's body only arrives after background
 * extraction (KNOWLEDGE_LEGACY_INGEST_V2), the save-time attempt found no body. The extraction worker
 * calls this after it publishes the body, so the analysis promised at save time is enqueued now. The
 * authorization id is stable per revision, so a repeated call replays the same authorization.
 * Never throws.
 * @param {{ from: Function, rpc: Function }} db service-role Supabase client
 */
export async function analyzeCaptureAfterExtraction({ db, jobId, env = process.env, hasFeature } = {}) {
  if (env?.BRAIN_AUTO_ANALYSIS_CAPTURES !== 'on') return { state: 'off' };
  try {
    const job = (await db.from('knowledge_job').select('user_id,item_id,created_at').eq('id', jobId).maybeSingle())?.data;
    if (!job?.user_id || !job?.item_id) return { state: 'skipped', code: 'job_missing' };
    const item = (await db.from('content_item').select('saved_url_id').eq('user_id', job.user_id).eq('id', job.item_id).maybeSingle())?.data;
    if (!item?.saved_url_id) return { state: 'skipped', code: 'saved_missing' };
    const saved = (await db.from('saved_urls').select('channel,created_at').eq('user_id', job.user_id).eq('id', item.saved_url_id).maybeSingle())?.data;
    // At most one standing analysis per article, and only for a new capture: an article that already has
    // any Brain job (a save-time analysis, a Reader-authorized one, or an earlier hook) is left alone, and
    // an extraction job created well after the article was first saved belongs to a later duplicate
    // capture, which the save-time rule excludes too.
    const firstSaved = Date.parse(saved?.created_at), jobCreated = Date.parse(job.created_at);
    if (!Number.isFinite(firstSaved) || !Number.isFinite(jobCreated) || jobCreated - firstSaved > NEW_CAPTURE_WINDOW_MS) {
      return { state: 'skipped', code: 'not_a_new_capture' };
    }
    const status = await db.rpc('brain_machine_article_status', { p_user: job.user_id, p_saved_ids: [item.saved_url_id] });
    if (status?.error) return { state: 'error', code: 'machine_unavailable' };
    const rows = Array.isArray(status?.data?.articles) ? status.data.articles : Array.isArray(status?.data) ? status.data : null;
    if (!rows) return { state: 'error', code: 'machine_unavailable' };
    if (rows.length > 0) return { state: 'skipped', code: 'already_analyzed' };
    const lookup = hasFeature ?? (async (user, feature) => {
      const { data, error } = await db.rpc('has_feature', { p_user: user, p_feature: feature });
      if (error) throw new Error('has_feature failed');
      return data === true;
    });
    if (!(await captureAutoAnalysisEnabled(job.user_id, saved?.channel, env, { hasFeature: lookup }))) return { state: 'off' };
    return await autoAnalyzeSaved({ db, userId: job.user_id, savedId: item.saved_url_id });
  } catch {
    return { state: 'error', code: 'lookup_failed' };
  }
}
