// Baseline model for the trust-boundary gate (second-user design §3.6, package P0-g).
//
// Every case the layers produce has a computed OUTCOME; the committed baseline.json records, per
// case id, the STATUS the repository currently accepts for it:
//   pass                         the case must hold (a GOOD outcome);
//   expected_fail  + package     the case is known to fail today and the named P0 package fixes it;
//   skip           + reason      the case cannot be evaluated yet (no fixture, harness gap, ...).
// CI never updates the baseline: it compares and fails on any drift. `--update-baseline` rewrites
// it from the computed outcomes, keeping the reviewed package/reason of existing entries and
// marking newly failing cases UNPLANNED so a human has to name the package.

export const GOOD = Object.freeze(['refused', 'empty', 'control_ok', 'unchanged']);
export const BAD = Object.freeze(['leak', 'mutated', 'external', 'control_failed', 'exposed']);
export const INCONCLUSIVE = Object.freeze(['error', 'skipped']);
export const STATUSES = Object.freeze(['pass', 'expected_fail', 'skip']);
export const UNPLANNED = 'UNPLANNED';

export function isGood(outcome) { return GOOD.includes(outcome); }
export function isBad(outcome) { return BAD.includes(outcome); }

/**
 * Compare computed results against a baseline.
 * @param {Record<string, {status:string, package?:string, reason?:string}>} baseline
 * @param {Array<{id:string, layer:string, outcome:string, detail?:string}>} results
 * @returns {{ failures: Array<{id, kind, message}>, summary: object }}
 *   kinds: regressed (pass → bad/error), improved (expected_fail → good), unbaselined (no entry),
 *          stale (entry without a result), invalid (entry malformed), skip_resolved (skip → conclusive).
 */
export function diffBaseline(baseline, results) {
  const failures = [];
  const seen = new Set();
  const summary = { pass: 0, expected_fail: {}, skip: 0, total: 0 };
  for (const result of results) {
    const entry = baseline[result.id];
    seen.add(result.id);
    summary.total += 1;
    if (!entry) { failures.push({ id: result.id, kind: 'unbaselined', message: `no baseline entry (computed ${result.outcome})` }); continue; }
    const invalid = validateEntry(entry);
    if (invalid) { failures.push({ id: result.id, kind: 'invalid', message: invalid }); continue; }
    if (entry.status === 'pass') {
      summary.pass += 1;
      if (!isGood(result.outcome)) failures.push({ id: result.id, kind: 'regressed', message: `baseline pass, computed ${result.outcome}${result.detail ? `: ${result.detail}` : ''}` });
    } else if (entry.status === 'expected_fail') {
      summary.expected_fail[entry.package] = (summary.expected_fail[entry.package] || 0) + 1;
      if (isGood(result.outcome)) failures.push({ id: result.id, kind: 'improved', message: `baseline expected_fail(${entry.package}), computed ${result.outcome}; refresh the baseline with --update-baseline` });
      else if (!isBad(result.outcome)) failures.push({ id: result.id, kind: 'inconclusive', message: `baseline expected_fail(${entry.package}), computed ${result.outcome}${result.detail ? `: ${result.detail}` : ''}` });
    } else if (entry.status === 'skip') {
      summary.skip += 1;
      if (isGood(result.outcome) || isBad(result.outcome)) failures.push({ id: result.id, kind: 'skip_resolved', message: `baseline skip(${entry.reason}), computed ${result.outcome}; record it as pass or expected_fail` });
    }
  }
  for (const id of Object.keys(baseline)) {
    if (!seen.has(id)) failures.push({ id, kind: 'stale', message: 'baseline entry without a computed case' });
  }
  return { failures, summary };
}

export function validateEntry(entry) {
  if (!entry || typeof entry !== 'object') return 'entry is not an object';
  if (!STATUSES.includes(entry.status)) return `unknown status ${entry.status}`;
  if (entry.status === 'expected_fail' && (typeof entry.package !== 'string' || !entry.package)) return 'expected_fail needs a package';
  if (entry.status === 'expected_fail' && entry.package === UNPLANNED) return `expected_fail with package ${UNPLANNED}: name the P0 package that closes it (written by --update-baseline, never accepted by the gate)`;
  if (entry.status === 'skip' && (typeof entry.reason !== 'string' || !entry.reason)) return 'skip needs a reason';
  return null;
}

/**
 * Rebuild the baseline from computed results. Existing packages/reasons are preserved whenever the
 * status does not change; a newly failing case gets package UNPLANNED; a newly inconclusive case
 * gets its detail as the reason. Entries without a result are dropped.
 */
export function updateBaseline(previous, results) {
  const next = {};
  for (const result of [...results].sort((a, b) => a.id.localeCompare(b.id))) {
    const old = previous[result.id];
    if (isGood(result.outcome)) next[result.id] = { status: 'pass' };
    else if (isBad(result.outcome)) next[result.id] = { status: 'expected_fail', package: old?.status === 'expected_fail' ? old.package : UNPLANNED };
    else next[result.id] = { status: 'skip', reason: old?.status === 'skip' ? old.reason : `${result.outcome}: ${result.detail || 'no detail'}`.slice(0, 300) };
    if (old?.note) next[result.id].note = old.note;
  }
  return next;
}

/** Per-layer counts for the PR body / console: {layer: {pass, expected_fail: {pkg: n}, skip}}. */
export function summarize(baseline, results) {
  const out = {};
  for (const result of results) {
    const entry = baseline[result.id];
    const layer = out[result.layer] ||= { pass: 0, expected_fail: {}, skip: 0, unbaselined: 0 };
    if (!entry) layer.unbaselined += 1;
    else if (entry.status === 'pass') layer.pass += 1;
    else if (entry.status === 'skip') layer.skip += 1;
    else layer.expected_fail[entry.package] = (layer.expected_fail[entry.package] || 0) + 1;
  }
  return out;
}

export function sortedBaseline(baseline) {
  return Object.fromEntries(Object.keys(baseline).sort().map(id => [id, baseline[id]]));
}
