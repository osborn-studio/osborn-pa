// Calibration report over the owner's before/after reading labels (knowledge loop item 9).
// Descriptive only: it never adjusts thresholds or policies; changes are the owner's decision.
// Positive outcome = after reading "useful", or a changed view / an action taken. Reading alone,
// dwell time and silence are never evidence.
import { analysisVerdict } from "../brain-cloud/verdict.js";
import { DIMENSIONS } from "../brain-cloud/contract.js";

export const OUTCOME_TARGET = 20;
import { tooQuick } from "./outcome-rules.js";
export { MIN_READ_SECONDS, tooQuick } from "./outcome-rules.js";
export const BEFORE_LABELS = ["worth_reading", "skim", "skip"];
export const VERDICT_CLASSES = ["read", "skim", "verify", "skip", "none"];

export function isPositiveOutcome(row) {
  if (!row?.after_label) return null;
  return row.after_label === "useful" || (row.after_flags || []).some((f) => f === "changed_view" || f === "action_taken");
}

/** The Brain verdict as the Reader would label it; "none" when nothing was published. */
export function verdictClass(snapshot) {
  if (!snapshot || snapshot.state !== "published") return "none";
  return analysisVerdict({ conclusion: snapshot.conclusion, values: snapshot.values }).verdict ?? "none";
}

const rate = (n, positive) => ({ n, positive, rate: n ? positive / n : null });
// The verdict at the moment of decision: the before snapshot whenever a before label exists (even
// when it is empty), the after snapshot only for after-only records.
const verdictAtDecision = (row) => (row.before_label ? row.before_verdict ?? null : row.after_verdict ?? null);

export function buildOutcomeReport(rows = []) {
  const allPaired = rows.filter((r) => r.before_label && r.after_label);
  const paired = allPaired.filter((r) => !tooQuick(r));
  const pairedBlind = paired.filter((r) => r.before_blind === true).length;
  const progress = {
    before: rows.filter((r) => r.before_label).length,
    after: rows.filter((r) => r.after_label).length,
    paired: allPaired.length,
    too_quick: allPaired.length - paired.length,
    paired_blind: pairedBlind,
    target: OUTCOME_TARGET,
    sufficient: pairedBlind >= OUTCOME_TARGET,
  };

  // Agreement uses blind before labels only: a label given with the verdict visible says little.
  const cells = Object.fromEntries(BEFORE_LABELS.map((b) => [b, Object.fromEntries(VERDICT_CLASSES.map((v) => [v, 0]))]));
  let agreementN = 0;
  for (const r of rows) {
    if (!r.before_label || r.before_blind !== true || !cells[r.before_label]) continue;
    cells[r.before_label][verdictClass(r.before_verdict)] += 1;
    agreementN += 1;
  }

  const outcomes = rows.filter((r) => r.after_label && !tooQuick(r));
  const tally = (keyOf, keys) => Object.fromEntries(keys.map((k) => {
    const group = outcomes.filter((r) => keyOf(r) === k);
    return [k, rate(group.length, group.filter((r) => isPositiveOutcome(r)).length)];
  }));
  const byVerdict = tally((r) => verdictClass(verdictAtDecision(r)), VERDICT_CLASSES);
  const byBefore = tally((r) => r.before_label, BEFORE_LABELS);

  const dimensions = DIMENSIONS.map((id, i) => {
    const side = (positive) => {
      const values = outcomes
        .filter((r) => isPositiveOutcome(r) === positive)
        .map((r) => verdictAtDecision(r))
        .filter((v) => v?.state === "published" && Array.isArray(v.values))
        .map((v) => v.values[i])
        .filter((x) => Number.isInteger(x));
      return { n: values.length, mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null };
    };
    return { id, positive: side(true), other: side(false) };
  });

  return {
    progress,
    agreement: { rows: BEFORE_LABELS, columns: VERDICT_CLASSES, cells, n: agreementN },
    byVerdict,
    byBefore,
    dimensions,
    note: progress.sufficient
      ? "已达到 20 篇盲标成对样本；结论仍是描述性统计，调整由你决定。"
      : `样本不足（盲标成对 ${pairedBlind} / ${OUTCOME_TARGET}），不作结论。`,
  };
}
