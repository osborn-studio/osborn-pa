import { isCurrentValidScore, isCurrentValidScoreMetadata, SCORING_IDENTITY } from './article-quality/index.js';

const DEFAULT_POLICY = Object.freeze({ version: 1, rule_min: 80, value_min: 75, allow_personal_override: false });

/** A missing personal value is distinct from the valid integer zero. */
export function personalValue(value) {
  if (value === undefined || value === null) return { state: 'absent', value: null };
  if (!Number.isInteger(value) || value < 0 || value > 100) return { state: 'invalid', value: null };
  return { state: 'rated', value };
}

function resolvePolicy(policy) {
  const resolved = { ...DEFAULT_POLICY, ...policy };
  if (!Number.isInteger(resolved.rule_min) || resolved.rule_min < 0 || resolved.rule_min > 110
    || !Number.isInteger(resolved.value_min) || resolved.value_min < 0 || resolved.value_min > 100
    || !Number.isInteger(resolved.version) || resolved.version < 1) throw new Error('INVALID_READING_POLICY');
  resolved.allow_personal_override = resolved.allow_personal_override === true;
  return resolved;
}

function afterReadValue(values) {
  if (values === undefined || values === null) return personalValue(undefined);
  if (!Array.isArray(values)) return { state: 'invalid', value: null };
  const feedback = values.filter(value => value?.phase === 'after_read');
  // The persistence contract has one current value per phase. Ambiguity must
  // not pick whichever rating happens to qualify the item.
  if (feedback.length > 1) return { state: 'invalid', value: null };
  return personalValue(feedback[0]?.value);
}

function evaluate(entry, policy, validateScore = isCurrentValidScore) {
  const decision = (bucket, reason_code) => ({ bucket, reason_code, policy_version: policy.version,
    score_version: bucket === 'automatic' || reason_code === 'personal_override' ? { ...SCORING_IDENTITY } : null });
  const exclude = reason => decision('excluded', reason);
  if (!entry?.item || entry.item.removed_at != null) return exclude('removed');
  if (entry.accessible !== true) return exclude('inaccessible');
  if (entry.reader?.completed_at != null || entry.reader?.state === 'completed_by_user') return exclude('completed');
  if (entry.explicit_priority === true) return decision('priority', 'explicit_priority');
  if (!entry.item.current_revision_id || entry.item.current_revision_id !== entry.revision?.id
    || !validateScore(entry.score, entry.revision)) return exclude('current_valid_score_required');

  const value = afterReadValue(entry.values);
  if (value.state === 'invalid') return exclude('invalid_after_read_value');
  const highPersonalValue = value.state === 'rated' && value.value >= policy.value_min;
  if (value.state === 'rated' && !highPersonalValue) return exclude('after_read_below_threshold');
  if (entry.score.score >= policy.rule_min) return decision('automatic', 'thresholds_met');
  if (policy.allow_personal_override && highPersonalValue) return decision('priority', 'personal_override');
  return exclude('rule_below_threshold');
}

/**
 * Pure decision over {item, revision, score, reader, values, accessible,
 * explicit_priority}. Caller supplies verified access/priority and current rows.
 * Legacy read_at/progress and expectation never imply completion or after_read.
 */
export function evaluateReadingCandidate(entry, policy = {}) {
  return evaluate(entry, resolvePolicy(policy));
}

/** Same policy over server-owned immutable metadata, without fetching bodies. */
export function evaluateReadingMetadataCandidate(entry, policy = {}) {
  return evaluate(entry, resolvePolicy(policy), isCurrentValidScoreMetadata);
}

/** Preserve caller's chosen time/source/topic ordering within each bucket. */
export function buildReadingQueue(entries, policy = {}) {
  const resolved = resolvePolicy(policy);
  const queue = { policy: resolved, automatic: [], priority: [], excluded: [] };
  for (const entry of entries) {
    const reading_decision = evaluate(entry, resolved);
    queue[reading_decision.bucket].push({ ...entry, reading_decision });
  }
  // No backfill and no threshold relaxation when automatic is empty.
  return queue;
}
