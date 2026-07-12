// app/api/lib/strategic-radar/ingest.js — idempotent snapshot ingestion
// (design doc §3 dedup/merge rules, §7 ingest contract; gap report P9 —
// strategic_radar_runs is itself the run ledger/queue).
//
// Transaction-like order (no cross-statement DB txn on the service client,
// so the run row is the durable status of record):
//   1. validate the ENTIRE payload up front (schema.js);
//   2. idempotency: a succeeded run for this key short-circuits to a
//      duplicate response; a queued/failed run is re-locked to 'running';
//   3. snapshot immutability guard (append-only history);
//   4. upsert signals (insert / merge / supersede / contradiction);
//   5. insert the immutable snapshot;
//   6. insert insights;
//   7. finish: mark the run succeeded.
// Any error → mark the run 'failed' with error_summary and rethrow, so a
// partial write can never masquerade as success.

import { validateIngestPayload, validateSnapshotImmutable } from "./schema.js";

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function conflict(message) {
  const err = new Error(message);
  err.statusCode = 409;
  return err;
}

/**
 * @param {object} payload  { run, signals[], snapshot, insights[] }
 * @param {object} ctx
 * @param {string} ctx.userId
 * @param {string} [ctx.workspaceId]
 * @param {string} ctx.idempotencyKey
 * @param {object} ctx.repo   createRepository(db) instance
 */
export async function ingestSnapshot(payload, ctx = {}) {
  const { userId, workspaceId = "personal", idempotencyKey, repo } = ctx;
  if (!userId) throw badRequest("userId is required");
  if (!idempotencyKey) throw badRequest("Idempotency-Key is required");
  if (!repo) throw new Error("repo dependency is required");

  // 1. Validate everything before touching the database.
  const v = validateIngestPayload(payload);
  if (!v.ok) {
    const err = badRequest(`invalid ingest payload: ${v.errors.join("; ")}`);
    err.details = v.errors;
    throw err;
  }

  const { run, signals, snapshot, insights } = payload;

  // 2. Idempotency / run lock.
  const existingRun = await repo.findRunByIdempotencyKey(userId, workspaceId, idempotencyKey);
  if (existingRun && existingRun.status === "succeeded") {
    return {
      ok: true,
      duplicate: true,
      run_id: existingRun.run_id,
      signals_inserted: 0,
      signals_merged: 0,
      insights_inserted: 0,
      snapshot_inserted: false,
    };
  }

  let runRow;
  if (existingRun) {
    runRow = await repo.updateRun(existingRun.id, { status: "running" });
  } else {
    runRow = await repo.createRun({
      userId,
      workspaceId,
      runId: run.run_id,
      cadence: run.cadence,
      idempotencyKey,
      status: "running",
      sourceCoverage: snapshot.source_coverage || {},
    });
  }

  try {
    // 3. Snapshot immutability guard.
    const priorSnapshot = await repo.findSnapshot(userId, workspaceId, snapshot.snapshot_id);
    const imm = validateSnapshotImmutable(priorSnapshot, { snapshot_id: snapshot.snapshot_id, payload: snapshot });
    if (!imm.ok) throw conflict(imm.errors.join("; "));

    // 4. Signals: insert / merge / supersede / contradiction.
    let signalsInserted = 0;
    let signalsMerged = 0;
    for (const sig of signals) {
      const outcome = await upsertSignal(sig, { userId, workspaceId, repo });
      if (outcome === "inserted") signalsInserted += 1;
      else if (outcome === "merged") signalsMerged += 1;
      // "noop" (exact same source_ref) counts as neither.
    }

    // 5. Immutable snapshot (skip if an identical one already exists).
    let snapshotInserted = false;
    if (!priorSnapshot) {
      await repo.insertSnapshot({ userId, workspaceId, snapshot });
      snapshotInserted = true;
    }

    // 6. Insights.
    let insightsInserted = 0;
    for (const ins of insights) {
      await repo.insertInsight(insightRow(ins, { userId, workspaceId }));
      insightsInserted += 1;
    }

    // 7. Finish.
    await repo.updateRun(runRow.id, {
      status: "succeeded",
      source_coverage: snapshot.source_coverage || {},
      finished_at: new Date().toISOString(),
    });

    return {
      ok: true,
      duplicate: false,
      run_id: run.run_id,
      signals_inserted: signalsInserted,
      signals_merged: signalsMerged,
      insights_inserted: insightsInserted,
      snapshot_inserted: snapshotInserted,
    };
  } catch (err) {
    // Never report false success: the run is the durable status of record.
    try {
      await repo.updateRun(runRow.id, {
        status: "failed",
        error_summary: String(err?.message || err).slice(0, 500),
        finished_at: new Date().toISOString(),
      });
    } catch {
      // If even the failure write fails, still surface the original error.
    }
    throw err;
  }
}

// ── Run queue (design doc §7 /run; gap report P9) ────────────────────────
// /api/strategic-radar/run only ENQUEUES — it never scans the filesystem on
// Vercel. A stable idempotency key makes retrying a completed/queued run a
// no-op that returns the existing row. The Mac mini worker later claims the
// queued run and does the local scan + ingest.
function runWire(row) {
  return {
    run_id: row.run_id,
    cadence: row.cadence,
    status: row.status,
    idempotency_key: row.idempotency_key,
    created_at: row.created_at ?? null,
  };
}

// A deterministic crash must not requeue forever: past this many retries the
// row stays failed for manual inspection (metadata.retry_count on the run).
const MAX_RUN_RETRIES = 3;

export async function queueRadarRun(input = {}, ctx = {}, repo, deps = {}) {
  const { userId, workspaceId = "personal" } = ctx;
  if (!userId) throw badRequest("userId is required");
  if (!repo) throw new Error("repo dependency is required");

  const cadence = input.cadence || "weekly";
  const now = deps.now ? new Date(deps.now) : new Date();
  const periodKey = input.period || now.toISOString().slice(0, 10);
  const idempotencyKey = input.idempotency_key || `run:${cadence}:${periodKey}`;

  const existing = await repo.findRunByIdempotencyKey(userId, workspaceId, idempotencyKey);
  if (existing) {
    // A failed run is retryable: reset the SAME row to queued so the worker
    // picks it up again (each POST = one retry, bounded by MAX_RUN_RETRIES;
    // succeeded/queued/running stay idempotent no-ops). See
    // 40_STRATEGIC_BLINDSPOT_RADAR.md.
    if (existing.status === "failed") {
      const retryCount = Number(existing.metadata?.retry_count) || 0;
      if (retryCount >= MAX_RUN_RETRIES) {
        return { ok: true, queued: false, duplicate: true, retries_exhausted: true, run: runWire(existing) };
      }
      const reset = await repo.updateRun(existing.id, {
        status: "queued",
        error_summary: null,
        finished_at: null,
        metadata: { ...(existing.metadata || {}), retry_count: retryCount + 1 },
      });
      return { ok: true, queued: true, requeued: true, duplicate: false, run: runWire(reset) };
    }
    return { ok: true, queued: false, duplicate: true, run: runWire(existing) };
  }

  const runId = input.run_id || `run_${cadence}_${periodKey}`;
  const created = await repo.createRun({
    userId,
    workspaceId,
    runId,
    cadence,
    idempotencyKey,
    status: "queued",
    sourceCoverage: input.source_coverage || {},
  });
  return { ok: true, queued: true, duplicate: false, run: runWire(created) };
}

function sourceEntry(sig) {
  return {
    source_ref: sig.source_ref,
    source_type: sig.source_type,
    evidence_excerpt: sig.evidence_excerpt ?? null,
    observed_at: sig.observed_at,
  };
}

function baseMetadata(sig) {
  const meta = { ...(sig.metadata || {}) };
  if (sig.epistemic_status) meta.epistemic_status = sig.epistemic_status;
  if (sig.relation) meta.relation = sig.relation;
  return meta;
}

/**
 * Dedup/merge for one signal (design doc §3):
 *  - unseen fingerprint            → insert a fresh canonical row;
 *  - seen fingerprint, new ref     → merge: occurrence_count+1, append
 *                                    evidence, advance last_seen_at;
 *  - seen fingerprint, same ref    → no-op (idempotent);
 *  - contradiction (new fingerprint, relation=contradicts) → new row, the
 *    original is never overwritten (falls out of the "unseen" branch);
 *  - user_confirmed with supersedes_signal_id → new row + flag the prior
 *    inference superseded_by without deleting it.
 * @returns {"inserted"|"merged"|"noop"}
 */
async function upsertSignal(sig, { userId, workspaceId, repo }) {
  const existing = await repo.findSignalByFingerprint(userId, workspaceId, sig.fingerprint);

  if (!existing) {
    const meta = baseMetadata(sig);
    meta.sources = [sourceEntry(sig)];
    await repo.insertSignal({
      user_id: userId,
      workspace_id: workspaceId,
      signal_id: sig.signal_id,
      fingerprint: sig.fingerprint,
      source_type: sig.source_type,
      source_ref: sig.source_ref,
      source_uri: sig.source_uri ?? null,
      observed_at: sig.observed_at,
      title: sig.title,
      summary: sig.summary,
      evidence_excerpt: sig.evidence_excerpt ?? null,
      themes: sig.themes || [],
      business_lines: sig.business_lines || [],
      sensitivity: sig.sensitivity || "private",
      confidence: sig.confidence,
      occurrence_count: 1,
      first_seen_at: sig.observed_at,
      last_seen_at: sig.observed_at,
      metadata: meta,
    });

    // User confirmation supersedes a prior inference without deleting it.
    if (sig.supersedes_signal_id) {
      const prior = await repo.findSignalBySignalId(userId, workspaceId, sig.supersedes_signal_id);
      if (prior) {
        await repo.updateSignal(prior.id, {
          metadata: { ...(prior.metadata || {}), superseded_by: sig.signal_id },
        });
      }
    }
    return "inserted";
  }

  // Same fingerprint already recorded — merge unless this exact source_ref
  // has been seen before (idempotent no-op).
  const sources = Array.isArray(existing.metadata?.sources) ? existing.metadata.sources : [];
  if (sources.some((s) => s.source_ref === sig.source_ref)) return "noop";

  const mergedSources = [...sources, sourceEntry(sig)];
  const lastSeen =
    new Date(sig.observed_at) > new Date(existing.last_seen_at) ? sig.observed_at : existing.last_seen_at;
  await repo.updateSignal(existing.id, {
    occurrence_count: (existing.occurrence_count || 1) + 1,
    last_seen_at: lastSeen,
    metadata: { ...(existing.metadata || {}), sources: mergedSources },
  });
  return "merged";
}

function insightRow(ins, { userId, workspaceId }) {
  return {
    user_id: userId,
    workspace_id: workspaceId,
    insight_id: ins.insight_id,
    snapshot_id: ins.snapshot_id,
    title: ins.title,
    quadrant: ins.quadrant,
    epistemic_status: ins.epistemic_status,
    classification: ins.classification,
    rationale: ins.rationale,
    signal_ids: ins.signal_ids || [],
    confidence: ins.confidence,
    first_seen_at: ins.first_seen_at,
    last_seen_at: ins.last_seen_at,
    validation_probe: ins.validation_probe ?? null,
    trigger_condition: ins.trigger_condition ?? null,
    kill_condition: ins.kill_condition ?? null,
    actions_30d: ins.actions_30d || [],
    actions_60d: ins.actions_60d || [],
    actions_90d: ins.actions_90d || [],
  };
}
