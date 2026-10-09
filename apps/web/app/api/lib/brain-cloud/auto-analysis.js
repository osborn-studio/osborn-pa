import { createHash } from 'node:crypto';
import { currentBrainModel } from './model.js';
import { featureEnabled } from '../auth/feature-flag.js';

// Standing owner authorization (owner decision 2026-09-28): every article newly imported by the
// IMA connector is enqueued for cloud analysis without a Reader click. It is explicit and
// revocable configuration — BRAIN_AUTO_ANALYSIS=ima — and covers only the connector import path;
// historical articles and other channels still need the per-article Reader authorization.
// The budget ledger and max_jobs on the cloud worker remain the spending limits.
// Both switches are per-user feature flags (feature-flag.js): brain_machine and brain_auto_analysis.

export async function autoAnalysisEnabled(userId, env = process.env) {
  return (await featureEnabled('BRAIN_MACHINE_ENABLED', userId, env)) && (await featureEnabled('BRAIN_AUTO_ANALYSIS', userId, env));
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
