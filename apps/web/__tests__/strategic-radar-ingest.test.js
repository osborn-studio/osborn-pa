// __tests__/strategic-radar-ingest.test.js
// Task 6 — idempotent ingestion (design doc §3 dedup/merge, §7 ingest
// contract; gap report P4/P9). Uses an in-memory fake Supabase client so
// repository.js + ingest.js are exercised end-to-end without a DB.

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createRepository } from "../app/api/lib/strategic-radar/repository.js";
import { ingestSnapshot } from "../app/api/lib/strategic-radar/ingest.js";

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

// ── Minimal in-memory Supabase test double ───────────────────────────────
function makeDb() {
  const tables = {
    strategic_radar_runs: [],
    strategic_radar_snapshots: [],
    strategic_radar_signals: [],
    strategic_radar_insights: [],
    strategic_radar_decisions: [],
  };
  let idc = 0;
  let calls = 0; // DB round-trips (terminal executions) — proves batching
  function from(name) {
    const rows = tables[name];
    let mode = null;
    let payload = null;
    const filters = [];
    const predicates = [];
    let orderBy = null;
    let limitN = null;
    const match = (r) => filters.every(([c, v]) => r[c] === v) && predicates.every((p) => p(r));
    const api = {
      select() { return api; },
      insert(p) { mode = "insert"; payload = p; return api; },
      update(p) { mode = "update"; payload = p; return api; },
      delete() { mode = "delete"; return api; },
      eq(c, v) { filters.push([c, v]); return api; },
      in(c, vals) { predicates.push((r) => Array.isArray(vals) && vals.includes(r[c])); return api; },
      order(c, o) { orderBy = [c, o]; return api; },
      limit(n) { limitN = n; return api; },
      _run() {
        calls += 1;
        if (mode === "insert") {
          const arr = Array.isArray(payload) ? payload : [payload];
          const created = arr.map((p) => {
            const row = { id: `row_${++idc}`, ...p };
            rows.push(row);
            return row;
          });
          return created;
        }
        let sel = rows.filter(match);
        if (mode === "update") {
          sel.forEach((r) => Object.assign(r, payload));
          return sel;
        }
        if (mode === "delete") {
          for (const r of sel) rows.splice(rows.indexOf(r), 1);
          return sel;
        }
        if (orderBy) {
          const [c, o] = orderBy;
          const dir = o?.ascending === false ? -1 : 1;
          sel = [...sel].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * dir);
        }
        if (limitN != null) sel = sel.slice(0, limitN);
        return sel;
      },
      single() { const rs = api._run(); return Promise.resolve({ data: rs[0] ?? null, error: null }); },
      maybeSingle() { const rs = api._run(); return Promise.resolve({ data: rs[0] ?? null, error: null }); },
      then(res) { const rs = api._run(); return res({ data: rs, error: null }); },
    };
    return api;
  }
  return { from, _tables: tables, _callCount: () => calls };
}

function signal(over = {}) {
  return {
    signal_id: "sig_a",
    fingerprint: "fp_a",
    source_type: "codex_session",
    source_ref: "sessionA:turn-1",
    observed_at: "2026-07-12T09:00:00Z",
    title: "占位标题",
    summary: "占位摘要。",
    evidence_excerpt: "证据片段 A",
    sensitivity: "private",
    confidence: 0.9,
    ...over,
  };
}

function snapshot(over = {}) {
  return {
    snapshot_id: "snap_2026-07-12_weekly",
    cadence: "weekly",
    period_start: "2026-07-06T00:00:00Z",
    period_end: "2026-07-12T23:59:59Z",
    generated_at: "2026-07-12T10:00:00Z",
    source_coverage: { codex_session: { count: 1 } },
    insights: [],
    migrations: [],
    ...over,
  };
}

function insight(over = {}) {
  return {
    insight_id: "ins_a",
    snapshot_id: "snap_2026-07-12_weekly",
    title: "占位洞察",
    quadrant: "unknown_known",
    epistemic_status: "inference",
    classification: "add",
    rationale: "占位理由。",
    signal_ids: ["sig_a"],
    confidence: 0.8,
    first_seen_at: "2026-06-01T00:00:00Z",
    last_seen_at: "2026-07-12T00:00:00Z",
    ...over,
  };
}

function payload(over = {}) {
  return {
    workspace_id: "personal",
    run: { run_id: "run_2026-07-12_weekly", cadence: "weekly" },
    signals: [signal()],
    snapshot: snapshot(),
    insights: [insight()],
    ...over,
  };
}

let db;
let repo;
function run(p, opts = {}) {
  return ingestSnapshot(p, { userId: OWNER, workspaceId: "personal", idempotencyKey: "key-1", repo, ...opts });
}

beforeEach(() => {
  db = makeDb();
  repo = createRepository(db);
});

describe("first insert", () => {
  it("persists run, signals, snapshot and insights", async () => {
    const res = await run(payload());
    expect(res.ok).toBe(true);
    expect(res.duplicate).toBe(false);
    expect(res.signals_inserted).toBe(1);
    expect(res.signals_merged).toBe(0);
    expect(res.snapshot_inserted).toBe(true);
    expect(res.insights_inserted).toBe(1);
    expect(db._tables.strategic_radar_signals).toHaveLength(1);
    expect(db._tables.strategic_radar_snapshots).toHaveLength(1);
    expect(db._tables.strategic_radar_insights).toHaveLength(1);
    const runRow = db._tables.strategic_radar_runs[0];
    expect(runRow.status).toBe("succeeded");
    expect(runRow.user_id).toBe(OWNER);
    expect(runRow.workspace_id).toBe("personal");
  });

  it("stamps user_id + workspace_id on every row", async () => {
    await run(payload());
    for (const t of Object.keys(db._tables)) {
      for (const row of db._tables[t]) {
        expect(row.user_id).toBe(OWNER);
        expect(row.workspace_id).toBe("personal");
      }
    }
  });
});

describe("identical retry (same Idempotency-Key)", () => {
  it("creates no duplicates and reports duplicate:true", async () => {
    await run(payload());
    const res2 = await run(payload());
    expect(res2.duplicate).toBe(true);
    expect(res2.signals_inserted).toBe(0);
    expect(res2.insights_inserted).toBe(0);
    expect(res2.snapshot_inserted).toBe(false);
    expect(db._tables.strategic_radar_signals).toHaveLength(1);
    expect(db._tables.strategic_radar_snapshots).toHaveLength(1);
    expect(db._tables.strategic_radar_runs).toHaveLength(1);
  });
});

describe("same fingerprint + new source_ref → merge", () => {
  it("increments occurrence_count, appends evidence, updates last_seen_at", async () => {
    await run(payload());
    // second run: same fingerprint, a NEW source_ref + later observation
    const res2 = await run(
      payload({
        run: { run_id: "run_2", cadence: "weekly" },
        signals: [
          signal({
            signal_id: "sig_a2",
            source_ref: "sessionB:turn-9",
            observed_at: "2026-07-13T09:00:00Z",
            evidence_excerpt: "证据片段 B",
          }),
        ],
        snapshot: snapshot({ snapshot_id: "snap_week_2" }),
        insights: [insight({ insight_id: "ins_a2", snapshot_id: "snap_week_2" })],
      }),
      { idempotencyKey: "key-2" },
    );
    expect(res2.signals_merged).toBe(1);
    expect(res2.signals_inserted).toBe(0);
    const sigs = db._tables.strategic_radar_signals;
    expect(sigs).toHaveLength(1); // merged into the canonical row, not a new one
    expect(sigs[0].occurrence_count).toBe(2);
    expect(sigs[0].last_seen_at).toBe("2026-07-13T09:00:00Z");
    const sources = sigs[0].metadata.sources;
    expect(sources).toHaveLength(2);
    expect(sources.map((s) => s.source_ref)).toContain("sessionB:turn-9");
  });

  it("exact same source_ref again is a no-op (neither insert nor merge)", async () => {
    await run(payload());
    const res2 = await run(payload({ run: { run_id: "run_dup", cadence: "weekly" }, snapshot: snapshot({ snapshot_id: "snap_dup" }), insights: [] }), { idempotencyKey: "key-dup" });
    expect(res2.signals_inserted).toBe(0);
    expect(res2.signals_merged).toBe(0);
    expect(db._tables.strategic_radar_signals[0].occurrence_count).toBe(1);
  });
});

describe("contradiction → new signal, never overwrite", () => {
  it("creates a second row and leaves the original untouched", async () => {
    await run(payload());
    const res2 = await run(
      payload({
        run: { run_id: "run_c", cadence: "weekly" },
        signals: [
          signal({
            signal_id: "sig_contra",
            fingerprint: "fp_contradiction",
            source_ref: "sessionC:turn-3",
            summary: "相反的事实。",
            relation: "contradicts",
          }),
        ],
        snapshot: snapshot({ snapshot_id: "snap_c" }),
        insights: [],
      }),
      { idempotencyKey: "key-c" },
    );
    expect(res2.signals_inserted).toBe(1);
    const sigs = db._tables.strategic_radar_signals;
    expect(sigs).toHaveLength(2);
    const original = sigs.find((s) => s.fingerprint === "fp_a");
    expect(original.summary).toBe("占位摘要。"); // unchanged
    expect(original.occurrence_count).toBe(1);
    const contra = sigs.find((s) => s.fingerprint === "fp_contradiction");
    expect(contra.metadata.relation).toBe("contradicts");
  });
});

describe("user_confirmed supersedes inference without deleting it", () => {
  it("keeps the inference row and flags it superseded_by", async () => {
    await run(payload());
    const res2 = await run(
      payload({
        run: { run_id: "run_uc", cadence: "weekly" },
        signals: [
          signal({
            signal_id: "sig_uc",
            fingerprint: "fp_user_confirmed",
            source_type: "user_decision",
            source_ref: "decision:1",
            epistemic_status: "user_confirmed",
            supersedes_signal_id: "sig_a",
          }),
        ],
        snapshot: snapshot({ snapshot_id: "snap_uc" }),
        insights: [],
      }),
      { idempotencyKey: "key-uc" },
    );
    expect(res2.signals_inserted).toBe(1);
    const sigs = db._tables.strategic_radar_signals;
    expect(sigs).toHaveLength(2);
    const inference = sigs.find((s) => s.signal_id === "sig_a");
    expect(inference).toBeTruthy(); // not deleted
    expect(inference.metadata.superseded_by).toBe("sig_uc");
    const confirmed = sigs.find((s) => s.signal_id === "sig_uc");
    expect(confirmed.metadata.epistemic_status).toBe("user_confirmed");
  });
});

describe("snapshot immutability", () => {
  it("rejects a second snapshot reusing snapshot_id with a mutated payload", async () => {
    await run(payload());
    await expect(
      run(
        payload({
          run: { run_id: "run_mut", cadence: "weekly" },
          signals: [],
          snapshot: snapshot({ insights: [{ insight_id: "changed" }] }), // same snapshot_id, different payload
          insights: [],
        }),
        { idempotencyKey: "key-mut" },
      ),
    ).rejects.toThrow(/immutab|snapshot/i);
    // and the failed run must be recorded as failed, not succeeded
    const failed = db._tables.strategic_radar_runs.find((r) => r.run_id === "run_mut");
    expect(failed.status).toBe("failed");
  });
});

describe("partial DB error → run failed, no false success", () => {
  it("marks the run failed and rethrows when an insert errors", async () => {
    // Sabotage insight insert to force a mid-transaction error.
    const original = db.from;
    db.from = (name) => {
      const api = original(name);
      if (name === "strategic_radar_insights") {
        api.single = () => Promise.resolve({ data: null, error: { message: "boom" } });
      }
      return api;
    };
    await expect(run(payload({ idempotencyKey: "key-err" }))).rejects.toThrow(/boom/);
    const runRow = db._tables.strategic_radar_runs[0];
    expect(runRow.status).toBe("failed");
    expect(runRow.error_summary).toMatch(/boom/);
  });
});

// ── Batched signal upsert (perf, 2026-07-12 incident) ────────────────────
// A full-history backfill (1300+ signals) must not fan out into one read +
// one write PER signal. The upsert phase bulk-fetches existing rows by
// fingerprint (chunks of ≤200) and bulk-inserts brand-new rows (chunks of
// ≤200), keeping merge/supersede semantics byte-for-byte identical.
describe("batched signal upsert", () => {
  function bulkSignals(n, over = () => ({})) {
    return Array.from({ length: n }, (_, i) =>
      signal({ signal_id: `sig_${i}`, fingerprint: `fp_${i}`, source_ref: `s:${i}`, ...over(i) }),
    );
  }

  it("ingests a 500-signal payload with sub-linear DB calls (chunked, not per-row)", async () => {
    const N = 500;
    const before = db._callCount();
    const res = await run(payload({ signals: bulkSignals(N), insights: [] }), { idempotencyKey: "key-bulk" });
    const dbCalls = db._callCount() - before;

    expect(res.signals_inserted).toBe(N);
    expect(res.signals_merged).toBe(0);
    expect(db._tables.strategic_radar_signals).toHaveLength(N);

    // The old per-row loop was 2 DB calls/signal (~1000). Batched: signal
    // reads + writes are chunked at 200 (ceil(500/200)=3 each = 6), plus a
    // handful of run/snapshot calls — a couple dozen total, never ~N.
    expect(dbCalls).toBeLessThan(30);
    expect(dbCalls).toBeLessThan(N);
  });

  it("re-ingesting the identical 300-signal payload (new key) is all no-ops, no row growth", async () => {
    const N = 300;
    const sigs = bulkSignals(N);
    await run(payload({ signals: sigs, insights: [] }), { idempotencyKey: "key-b1" });
    const res2 = await run(
      payload({ signals: sigs, insights: [], snapshot: snapshot({ snapshot_id: "snap_b2" }) }),
      { idempotencyKey: "key-b2" },
    );
    expect(res2.signals_inserted).toBe(0);
    expect(res2.signals_merged).toBe(0);
    expect(db._tables.strategic_radar_signals).toHaveLength(N);
  });

  it("counts inserts and merges correctly across a batched mix", async () => {
    // Seed 100 canonical rows.
    await run(payload({ signals: bulkSignals(100), insights: [] }), { idempotencyKey: "key-mix0" });
    // Next batch: 100 brand-new fingerprints + 50 merges (existing fp, NEW ref).
    const fresh = Array.from({ length: 100 }, (_, i) =>
      signal({ signal_id: `new_${i}`, fingerprint: `gp_${i}`, source_ref: `t:${i}` }),
    );
    const merges = Array.from({ length: 50 }, (_, i) =>
      signal({ signal_id: `mrg_${i}`, fingerprint: `fp_${i}`, source_ref: `s2:${i}`, observed_at: "2026-07-20T00:00:00Z" }),
    );
    const res = await run(
      payload({ signals: [...fresh, ...merges], insights: [], snapshot: snapshot({ snapshot_id: "snap_mix" }) }),
      { idempotencyKey: "key-mix1" },
    );
    expect(res.signals_inserted).toBe(100);
    expect(res.signals_merged).toBe(50);
    // 100 seed + 100 fresh; the 50 merges appended sources, they did not fork.
    expect(db._tables.strategic_radar_signals).toHaveLength(200);
    const merged = db._tables.strategic_radar_signals.find((s) => s.fingerprint === "fp_0");
    expect(merged.occurrence_count).toBe(2);
    expect(merged.metadata.sources).toHaveLength(2);
    expect(merged.last_seen_at).toBe("2026-07-20T00:00:00Z");
  });

  it("preserves sequential semantics for two same-fingerprint signals in ONE payload", async () => {
    const res = await run(
      payload({
        signals: [
          signal({ signal_id: "p1", fingerprint: "fp_dup", source_ref: "a:1" }),
          signal({ signal_id: "p2", fingerprint: "fp_dup", source_ref: "a:2", observed_at: "2026-07-14T00:00:00Z" }),
        ],
        insights: [],
      }),
      { idempotencyKey: "key-dup" },
    );
    // First inserts the canonical row, the second merges into it (not a 2nd row).
    expect(res.signals_inserted).toBe(1);
    expect(res.signals_merged).toBe(1);
    const sigs = db._tables.strategic_radar_signals;
    expect(sigs).toHaveLength(1);
    expect(sigs[0].occurrence_count).toBe(2);
    expect(sigs[0].metadata.sources).toHaveLength(2);
    expect(sigs[0].last_seen_at).toBe("2026-07-14T00:00:00Z");
  });

  it("resolves supersedes against a row inserted earlier in the SAME payload", async () => {
    const res = await run(
      payload({
        signals: [
          signal({ signal_id: "base", fingerprint: "fp_base", source_ref: "b:1" }),
          signal({
            signal_id: "conf",
            fingerprint: "fp_conf",
            source_type: "user_decision",
            source_ref: "d:1",
            epistemic_status: "user_confirmed",
            supersedes_signal_id: "base",
          }),
        ],
        insights: [],
      }),
      { idempotencyKey: "key-super" },
    );
    expect(res.signals_inserted).toBe(2);
    const sigs = db._tables.strategic_radar_signals;
    const base = sigs.find((s) => s.signal_id === "base");
    expect(base.metadata.superseded_by).toBe("conf");
  });
});

// ── Route wiring (structural, design doc §7 + gap report P4) ─────────────
describe("POST /api/strategic-radar/ingest route", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const SRC = readFileSync(resolve(here, "..", "app/api/strategic-radar/ingest/route.js"), "utf8");

  it("gates on the dedicated STRATEGIC_RADAR_TOKEN only (INBOX_TOKEN is public via NEXT_PUBLIC_INBOX_TOKEN)", () => {
    expect(SRC).toMatch(/STRATEGIC_RADAR_TOKEN/);
    // Comments may reference NEXT_PUBLIC_INBOX_TOKEN to explain the bundle
    // exposure; any other INBOX_TOKEN occurrence (i.e. actual use) is banned.
    expect(SRC).not.toMatch(/(?<!NEXT_PUBLIC_)INBOX_TOKEN/);
  });

  it("requires an Idempotency-Key header", () => {
    expect(SRC).toMatch(/idempotency-key/i);
  });

  it("resolves the machine identity to OWNER_USER_ID (no browser owner fallback helper)", () => {
    expect(SRC).toMatch(/OWNER_USER_ID|getOwnerUserId/);
    expect(SRC).not.toMatch(/resolveUserIdOrOwner/);
  });
});
