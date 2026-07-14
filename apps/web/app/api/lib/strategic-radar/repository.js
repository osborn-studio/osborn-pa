// app/api/lib/strategic-radar/repository.js — data access for the strategic
// radar (design doc §6 tables). Every Supabase call lives here behind an
// injected client so ingest.js / current.js orchestration is unit-testable
// with an in-memory fake. Isolation is enforced app-side: every query is
// scoped by (user_id, workspace_id), matching the service-role convention in
// knowledge/supabase.js (RLS is bypassed by the service key, so the filters
// ARE the tenant boundary).

const TBL = {
  runs: "strategic_radar_runs",
  snapshots: "strategic_radar_snapshots",
  signals: "strategic_radar_signals",
  insights: "strategic_radar_insights",
  decisions: "strategic_radar_decisions",
  corpusDocs: "strategic_radar_corpus_documents",
  corpusLinks: "strategic_radar_corpus_links",
};

function unwrap({ data, error }, ctx) {
  if (error) throw new Error(`supabase(${ctx}): ${error.message}`);
  return data;
}

export function createRepository(db) {
  const scoped = (table, userId, workspaceId) =>
    db.from(table).select("*").eq("user_id", userId).eq("workspace_id", workspaceId);

  return {
    // ── runs ───────────────────────────────────────────────────────────
    async findRunByIdempotencyKey(userId, workspaceId, idempotencyKey) {
      const data = unwrap(
        await scoped(TBL.runs, userId, workspaceId).eq("idempotency_key", idempotencyKey).maybeSingle(),
        "findRun",
      );
      return data || null;
    },
    async createRun({ userId, workspaceId, runId, cadence, idempotencyKey, status, sourceCoverage }) {
      return unwrap(
        await db
          .from(TBL.runs)
          .insert({
            user_id: userId,
            workspace_id: workspaceId,
            run_id: runId,
            cadence,
            idempotency_key: idempotencyKey,
            status,
            source_coverage: sourceCoverage || {},
          })
          .select("*")
          .single(),
        "createRun",
      );
    },
    async updateRun(id, patch) {
      return unwrap(
        await db.from(TBL.runs).update(patch).eq("id", id).select("*").single(),
        "updateRun",
      );
    },
    // The Mac mini worker (gap report P9) claims the oldest queued run —
    // strategic_radar_runs IS the queue, so no legacy mac_command_queue.
    async nextQueuedRun(userId, workspaceId) {
      const data = unwrap(
        await scoped(TBL.runs, userId, workspaceId)
          .eq("status", "queued")
          .order("created_at", { ascending: true })
          .limit(1),
        "nextQueuedRun",
      );
      return (data && data[0]) || null;
    },

    // ── snapshots ──────────────────────────────────────────────────────
    async findSnapshot(userId, workspaceId, snapshotId) {
      const data = unwrap(
        await scoped(TBL.snapshots, userId, workspaceId).eq("snapshot_id", snapshotId).maybeSingle(),
        "findSnapshot",
      );
      return data || null;
    },
    async insertSnapshot({ userId, workspaceId, snapshot }) {
      return unwrap(
        await db
          .from(TBL.snapshots)
          .insert({
            user_id: userId,
            workspace_id: workspaceId,
            snapshot_id: snapshot.snapshot_id,
            cadence: snapshot.cadence,
            period_start: snapshot.period_start,
            period_end: snapshot.period_end,
            generated_at: snapshot.generated_at,
            source_coverage: snapshot.source_coverage || {},
            payload: snapshot,
          })
          .select("*")
          .single(),
        "insertSnapshot",
      );
    },
    async latestSnapshot(userId, workspaceId) {
      const data = unwrap(
        await scoped(TBL.snapshots, userId, workspaceId).order("generated_at", { ascending: false }).limit(1),
        "latestSnapshot",
      );
      return (data && data[0]) || null;
    },
    async listSnapshots(userId, workspaceId, limit = 12) {
      return (
        unwrap(
          await scoped(TBL.snapshots, userId, workspaceId)
            .order("generated_at", { ascending: false })
            .limit(limit),
          "listSnapshots",
        ) || []
      );
    },

    // ── signals ────────────────────────────────────────────────────────
    async findSignalByFingerprint(userId, workspaceId, fingerprint) {
      const data = unwrap(
        await scoped(TBL.signals, userId, workspaceId)
          .eq("fingerprint", fingerprint)
          .order("captured_at", { ascending: true }),
        "findSignalByFingerprint",
      );
      return (data && data[0]) || null;
    },
    async findSignalBySignalId(userId, workspaceId, signalId) {
      const data = unwrap(
        await scoped(TBL.signals, userId, workspaceId).eq("signal_id", signalId).maybeSingle(),
        "findSignalBySignalId",
      );
      return data || null;
    },
    // Batch counterpart to findSignalByFingerprint: fetch every canonical row
    // matching any fingerprint in one round-trip (caller chunks to ≤200).
    // Ordered by captured_at asc so the caller can keep the earliest row per
    // fingerprint, exactly as the single-row finder does.
    async findSignalsByFingerprints(userId, workspaceId, fingerprints) {
      if (!Array.isArray(fingerprints) || fingerprints.length === 0) return [];
      return (
        unwrap(
          await scoped(TBL.signals, userId, workspaceId)
            .in("fingerprint", fingerprints)
            .order("captured_at", { ascending: true }),
          "findSignalsByFingerprints",
        ) || []
      );
    },
    async insertSignal(row) {
      return unwrap(await db.from(TBL.signals).insert(row).select("*").single(), "insertSignal");
    },
    // Bulk insert brand-new signal rows in a single round-trip (caller chunks
    // to ≤200). Returns the created rows.
    async insertSignals(rows) {
      if (!Array.isArray(rows) || rows.length === 0) return [];
      return unwrap(await db.from(TBL.signals).insert(rows).select("*"), "insertSignals") || [];
    },
    async updateSignal(id, patch) {
      return unwrap(await db.from(TBL.signals).update(patch).eq("id", id).select("*").single(), "updateSignal");
    },
    async listSignals(userId, workspaceId) {
      return (
        unwrap(
          await scoped(TBL.signals, userId, workspaceId).order("last_seen_at", { ascending: false }),
          "listSignals",
        ) || []
      );
    },

    // ── insights ───────────────────────────────────────────────────────
    async insertInsight(row) {
      return unwrap(await db.from(TBL.insights).insert(row).select("*").single(), "insertInsight");
    },
    async listInsightsForSnapshot(userId, workspaceId, snapshotId) {
      return (
        unwrap(
          await scoped(TBL.insights, userId, workspaceId).eq("snapshot_id", snapshotId),
          "listInsightsForSnapshot",
        ) || []
      );
    },

    // ── decisions ──────────────────────────────────────────────────────
    async insertDecision(row) {
      return unwrap(await db.from(TBL.decisions).insert(row).select("*").single(), "insertDecision");
    },
    async listDecisions(userId, workspaceId) {
      return (
        unwrap(
          await scoped(TBL.decisions, userId, workspaceId).order("decided_at", { ascending: false }),
          "listDecisions",
        ) || []
      );
    },

    // ── corpus documents (requirement §11) ──────────────────────────────
    // Append-only, versioned source documents. content/content_hash are never
    // updated in place — a correction is a NEW row pointing back via
    // supersedes_corpus_id (immutability enforced app-side in corpus.js).
    async findCorpusDocumentByContentHash(userId, workspaceId, contentHash) {
      const data = unwrap(
        await scoped(TBL.corpusDocs, userId, workspaceId).eq("content_hash", contentHash).maybeSingle(),
        "findCorpusDocumentByContentHash",
      );
      return data || null;
    },
    async findCorpusDocumentByCorpusId(userId, workspaceId, corpusId) {
      const data = unwrap(
        await scoped(TBL.corpusDocs, userId, workspaceId).eq("corpus_id", corpusId).maybeSingle(),
        "findCorpusDocumentByCorpusId",
      );
      return data || null;
    },
    async insertCorpusDocument(row) {
      return unwrap(
        await db.from(TBL.corpusDocs).insert(row).select("*").single(),
        "insertCorpusDocument",
      );
    },
    async listCorpusDocuments(userId, workspaceId, opts = {}) {
      let q = scoped(TBL.corpusDocs, userId, workspaceId);
      if (opts.docType) q = q.eq("doc_type", opts.docType);
      return unwrap(await q.order("effective_at", { ascending: false }), "listCorpusDocuments") || [];
    },
    // The document (if any) that supersedes the given corpus_id — i.e. whose
    // supersedes_corpus_id points at it. Newest effective_at wins.
    async findCorpusSupersededBy(userId, workspaceId, corpusId) {
      const data = unwrap(
        await scoped(TBL.corpusDocs, userId, workspaceId)
          .eq("supersedes_corpus_id", corpusId)
          .order("effective_at", { ascending: false }),
        "findCorpusSupersededBy",
      );
      return (data && data[0]) || null;
    },

    // ── corpus links (requirement §11) ──────────────────────────────────
    async listCorpusLinksForDocument(userId, workspaceId, corpusId) {
      return (
        unwrap(
          await scoped(TBL.corpusLinks, userId, workspaceId).eq("corpus_id", corpusId),
          "listCorpusLinksForDocument",
        ) || []
      );
    },
    async insertCorpusLinks(rows) {
      if (!Array.isArray(rows) || rows.length === 0) return [];
      return unwrap(await db.from(TBL.corpusLinks).insert(rows).select("*"), "insertCorpusLinks") || [];
    },
  };
}
