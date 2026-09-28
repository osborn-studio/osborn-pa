// One overall score and a reading verdict from the machine analysis (Reader redesign 2026-09-28).
// Display only: the analysis itself is unchanged and each dimension stays 0–3 or unscored.

const LABELS = { read: '值得精读', skim: '可略读', skip: '可跳过', verify: '需核实' };
const CONCLUSIONS = { read: 'read', defer: 'skim', investigate: 'verify' };

/** Mean of the scored dimensions (integers 0–3) as 0–100; null when none is scored. */
export function overallScore(values) {
  if (!Array.isArray(values)) return null;
  if (values.some((v) => v !== null && !(Number.isInteger(v) && v >= 0 && v <= 3))) return null;
  const scored = values.filter((v) => v !== null);
  if (!scored.length) return null;
  return Math.round((scored.reduce((a, b) => a + b, 0) / scored.length / 3) * 100);
}

/** The analysis's own conclusion wins; otherwise ≥65 read closely, 40–64 skim, below 40 skip. */
export function analysisVerdict({ conclusion, values } = {}) {
  const score = overallScore(values);
  const verdict = CONCLUSIONS[conclusion] ?? (score === null ? null : score >= 65 ? 'read' : score >= 40 ? 'skim' : 'skip');
  return { score, verdict, label: verdict ? LABELS[verdict] : null };
}

/** A list item's badge from its latest job; nothing for revoked, stale or unknown states. */
export function machineBadge(status) {
  const state = status?.state;
  if (state === 'published') return { state, ...analysisVerdict(status) };
  if (state === 'pending' || state === 'claimed') return { state, score: null, verdict: 'pending', label: '分析中' };
  if (state === 'held' || state === 'failed') return { state, score: null, verdict: 'stopped', label: '分析已停止' };
  return null;
}
