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
// Scope: the synchronous save path only. Captures taking the canonical ingest (KNOWLEDGE_LEGACY_INGEST_V2,
// or a non-owner) get their verified body from background extraction later; they are reported as
// skipped (BODY_PENDING) and stay with the Reader authorization until that path gets its own trigger.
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
