// app/api/lib/strategic-radar/schema.js — Strategic Blindspot Radar canonical
// domain validation (design doc §2 data contracts + enums, §3 dedup/merge &
// snapshot immutability, §4 privacy). Pure functions with NO database
// dependency: every validator returns { ok: boolean, errors: string[] } so
// callers (ingest.js) can validate the entire payload before any write.

// ── Enum surfaces (design doc §2) ────────────────────────────────────────
export const SOURCE_TYPES = [
  "chatgpt_export",
  "codex_session",
  "codex_archived_session",
  "codex_memory",
  "claude_session",
  "claude_archived_session",
  "claude_memory",
  "github_repo",
  "codex_github_radar",
  "claude_github_radar",
  "project_file",
  "manual_fact",
  "user_decision",
];

export const QUADRANTS = ["known_known", "known_unknown", "unknown_known", "unknown_unknown"];

export const EPISTEMIC_STATUSES = ["fact", "user_confirmed", "inference", "hypothesis", "open_question"];

export const CLASSIFICATIONS = ["add", "maintain", "observe", "close", "drop"];

export const DECISION_ACTIONS = ["accept", "observe", "reject", "archive"];

export const RUN_STATUSES = ["queued", "running", "succeeded", "failed"];

// design doc §4 — evidence excerpt hard cap, measured in unicode code points.
export const EVIDENCE_EXCERPT_MAX = 500;

// ── Baseline corpus (requirement §11) ────────────────────────────────────
// Versioned, immutable source documents behind the structured signal/insight
// layers. doc_type/ref_type enums + a hard byte cap on stored content.
export const CORPUS_DOC_TYPES = ["baseline", "overview", "correction", "strategy-doc"];
export const CORPUS_REF_TYPES = ["signal", "insight"];
// 512KB byte cap on stored content (measured in UTF-8 bytes). The importer
// falls back to a direct service-role ingest when the HTTP body is too large.
export const CORPUS_CONTENT_MAX_BYTES = 512 * 1024;

// ── helpers ──────────────────────────────────────────────────────────────
function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isConfidence(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

/** Count unicode code points (astral chars = 1), not UTF-16 units. */
function codePointLength(s) {
  return [...s].length;
}

function result(errors) {
  return { ok: errors.length === 0, errors };
}

// ── Signal (design doc §2) ───────────────────────────────────────────────
export function validateSignal(signal) {
  const errors = [];
  const s = signal || {};
  if (!isNonEmptyString(s.signal_id)) errors.push("signal.signal_id is required");
  if (!isNonEmptyString(s.fingerprint)) errors.push("signal.fingerprint is required");
  if (!SOURCE_TYPES.includes(s.source_type)) {
    errors.push(`signal.source_type must be one of: ${SOURCE_TYPES.join(", ")}`);
  }
  if (!isNonEmptyString(s.source_ref)) errors.push("signal.source_ref is required");
  if (!isNonEmptyString(s.observed_at)) errors.push("signal.observed_at is required");
  if (!isNonEmptyString(s.title)) errors.push("signal.title is required");
  if (!isNonEmptyString(s.summary)) errors.push("signal.summary is required");
  if (!isConfidence(s.confidence)) errors.push("signal.confidence must be a number in [0,1]");
  if (s.themes != null && !Array.isArray(s.themes)) errors.push("signal.themes must be an array");
  if (s.business_lines != null && !Array.isArray(s.business_lines)) {
    errors.push("signal.business_lines must be an array");
  }
  if (s.evidence_excerpt != null) {
    if (typeof s.evidence_excerpt !== "string") {
      errors.push("signal.evidence_excerpt must be a string");
    } else if (codePointLength(s.evidence_excerpt) > EVIDENCE_EXCERPT_MAX) {
      errors.push(`signal.evidence_excerpt exceeds ${EVIDENCE_EXCERPT_MAX} unicode characters`);
    }
  }
  return result(errors);
}

// ── Insight (design doc §2) ──────────────────────────────────────────────
export function validateInsight(insight) {
  const errors = [];
  const i = insight || {};
  if (!isNonEmptyString(i.insight_id)) errors.push("insight.insight_id is required");
  if (!isNonEmptyString(i.snapshot_id)) errors.push("insight.snapshot_id is required");
  if (!isNonEmptyString(i.title)) errors.push("insight.title is required");
  if (!QUADRANTS.includes(i.quadrant)) errors.push(`insight.quadrant must be one of: ${QUADRANTS.join(", ")}`);
  if (!EPISTEMIC_STATUSES.includes(i.epistemic_status)) {
    errors.push(`insight.epistemic_status must be one of: ${EPISTEMIC_STATUSES.join(", ")}`);
  }
  if (!CLASSIFICATIONS.includes(i.classification)) {
    errors.push(`insight.classification must be one of: ${CLASSIFICATIONS.join(", ")}`);
  }
  if (!isNonEmptyString(i.rationale)) errors.push("insight.rationale is required");
  if (!Array.isArray(i.signal_ids)) errors.push("insight.signal_ids must be an array");
  if (!isConfidence(i.confidence)) errors.push("insight.confidence must be a number in [0,1]");

  // design doc §2 — Unknown Unknown discipline: it must be voiced as a
  // falsifiable hypothesis backed by evidence, with a probe and a kill switch.
  if (i.quadrant === "unknown_unknown") {
    if (i.epistemic_status !== "hypothesis") {
      errors.push("unknown_unknown insight requires epistemic_status=hypothesis");
    }
    if (!Array.isArray(i.signal_ids) || i.signal_ids.length < 1) {
      errors.push("unknown_unknown insight requires at least one signal_id");
    }
    if (!isNonEmptyString(i.validation_probe)) {
      errors.push("unknown_unknown insight requires a non-empty validation_probe");
    }
    if (!isNonEmptyString(i.kill_condition)) {
      errors.push("unknown_unknown insight requires a non-empty kill_condition");
    }
  }
  return result(errors);
}

// ── Decision (design doc §2 / §7) ────────────────────────────────────────
export function validateDecision(decision) {
  const errors = [];
  const d = decision || {};
  if (!isNonEmptyString(d.insight_id)) errors.push("decision.insight_id is required");
  if (!DECISION_ACTIONS.includes(d.action)) {
    errors.push(`decision.action must be one of: ${DECISION_ACTIONS.join(", ")}`);
  }
  if (d.action === "reject" && !isNonEmptyString(d.reason)) {
    errors.push("reject decision requires a non-empty reason");
  }
  if (d.action === "observe" && !isNonEmptyString(d.review_at)) {
    errors.push("observe decision requires a review_at");
  }
  return result(errors);
}

// ── Snapshot (design doc §2) ─────────────────────────────────────────────
export function validateSnapshot(snapshot) {
  const errors = [];
  const s = snapshot || {};
  if (!isNonEmptyString(s.snapshot_id)) errors.push("snapshot.snapshot_id is required");
  if (!isNonEmptyString(s.cadence)) errors.push("snapshot.cadence is required");
  if (!isNonEmptyString(s.period_start)) errors.push("snapshot.period_start is required");
  if (!isNonEmptyString(s.period_end)) errors.push("snapshot.period_end is required");
  if (!isNonEmptyString(s.generated_at)) errors.push("snapshot.generated_at is required");
  return result(errors);
}

// ── Snapshot immutability (design doc §3) ────────────────────────────────
// Snapshots are append-only. Re-sending the same snapshot_id is allowed only
// when the payload is byte-identical (an idempotent retry). Any change to the
// payload of an already-persisted snapshot_id is refused — history is frozen.
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

export function validateSnapshotImmutable(existing, incoming) {
  const errors = [];
  const inc = incoming || {};
  // No prior snapshot with this id → free to write.
  if (!existing) return result(errors);
  if (existing.snapshot_id !== inc.snapshot_id) return result(errors);
  const before = stableStringify(existing.payload ?? null);
  const after = stableStringify(inc.payload ?? null);
  if (before !== after) {
    errors.push(`snapshot ${inc.snapshot_id} is immutable; payload may not be mutated`);
  }
  return result(errors);
}

// ── Corpus document / link (requirement §11) ─────────────────────────────
// Content immutability is enforced in the service layer (like snapshots), not
// SQL: a corpus row's content/content_hash is never updated; corrections are
// NEW documents whose supersedes_corpus_id points at the old one. These
// validators only guard the incoming shape (enums, required fields). The
// byte-size cap is checked in corpus.js so it can raise a distinct 413.
function isPositiveInt(v) {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

export function validateCorpusDocument(document) {
  const errors = [];
  const d = document || {};
  if (!isNonEmptyString(d.title)) errors.push("document.title is required");
  if (!CORPUS_DOC_TYPES.includes(d.doc_type)) {
    errors.push(`document.doc_type must be one of: ${CORPUS_DOC_TYPES.join(", ")}`);
  }
  if (!isNonEmptyString(d.source_type)) errors.push("document.source_type is required");
  if (!isNonEmptyString(d.source_ref)) errors.push("document.source_ref is required");
  if (!isNonEmptyString(d.content)) errors.push("document.content is required and non-empty");
  if (!isNonEmptyString(d.captured_at)) errors.push("document.captured_at is required");
  if (d.effective_at != null && !isNonEmptyString(d.effective_at)) {
    errors.push("document.effective_at must be a non-empty string when present");
  }
  if (d.version != null && !isPositiveInt(d.version)) {
    errors.push("document.version must be a positive integer");
  }
  if (d.source_uri != null && typeof d.source_uri !== "string") {
    errors.push("document.source_uri must be a string");
  }
  if (d.supersedes_corpus_id != null && !isNonEmptyString(d.supersedes_corpus_id)) {
    errors.push("document.supersedes_corpus_id must be a non-empty string when present");
  }
  if (d.sensitivity != null && !isNonEmptyString(d.sensitivity)) {
    errors.push("document.sensitivity must be a non-empty string when present");
  }
  if (d.metadata != null && (typeof d.metadata !== "object" || Array.isArray(d.metadata))) {
    errors.push("document.metadata must be an object");
  }
  return result(errors);
}

export function validateCorpusLink(link) {
  const errors = [];
  const l = link || {};
  if (!CORPUS_REF_TYPES.includes(l.ref_type)) {
    errors.push(`link.ref_type must be one of: ${CORPUS_REF_TYPES.join(", ")}`);
  }
  if (!isNonEmptyString(l.ref_id)) errors.push("link.ref_id is required");
  if (l.section_anchor != null && typeof l.section_anchor !== "string") {
    errors.push("link.section_anchor must be a string when present");
  }
  return result(errors);
}

// ── Whole ingest payload (design doc §7 ingest contract) ─────────────────
export function validateIngestPayload(payload) {
  const errors = [];
  const p = payload || {};

  const run = p.run || {};
  if (!isNonEmptyString(run.run_id)) errors.push("run.run_id is required");
  if (!isNonEmptyString(run.cadence)) errors.push("run.cadence is required");

  const signals = Array.isArray(p.signals) ? p.signals : [];
  if (!Array.isArray(p.signals)) errors.push("signals must be an array");
  signals.forEach((sig, idx) => {
    const r = validateSignal(sig);
    if (!r.ok) errors.push(...r.errors.map((e) => `signals[${idx}]: ${e}`));
  });

  const snap = validateSnapshot(p.snapshot);
  if (!snap.ok) errors.push(...snap.errors);

  const insights = Array.isArray(p.insights) ? p.insights : [];
  if (!Array.isArray(p.insights)) errors.push("insights must be an array");
  insights.forEach((ins, idx) => {
    const r = validateInsight(ins);
    if (!r.ok) errors.push(...r.errors.map((e) => `insights[${idx}]: ${e}`));
  });

  return result(errors);
}
