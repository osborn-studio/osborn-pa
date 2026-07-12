// __tests__/strategic-radar-run.test.js
// Task 8 — run queue + Mac mini worker (design doc §7; gap report P9:
// strategic_radar_runs IS the queue, no legacy mac_command_queue). The /run
// route only enqueues and never touches the filesystem; the worker claims a
// queued run, invokes the skill (injected exec), posts to /ingest (injected
// fetch) and lets ingest set the terminal status.

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createRepository } from "../app/api/lib/strategic-radar/repository.js";
import { queueRadarRun, ingestSnapshot } from "../app/api/lib/strategic-radar/ingest.js";
import { runOnce } from "../scripts/strategic-radar-worker.mjs";

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

function makeDb() {
  const tables = {
    strategic_radar_runs: [],
    strategic_radar_snapshots: [],
    strategic_radar_signals: [],
    strategic_radar_insights: [],
    strategic_radar_decisions: [],
  };
  let idc = 0;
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
      eq(c, v) { filters.push([c, v]); return api; },
      in(c, vals) { predicates.push((r) => Array.isArray(vals) && vals.includes(r[c])); return api; },
      order(c, o) { orderBy = [c, o]; return api; },
      limit(n) { limitN = n; return api; },
      _run() {
        if (mode === "insert") {
          const arr = Array.isArray(payload) ? payload : [payload];
          return arr.map((p) => { const row = { id: `row_${++idc}`, created_at: `t_${idc}`, ...p }; rows.push(row); return row; });
        }
        let sel = rows.filter(match);
        if (mode === "update") { sel.forEach((r) => Object.assign(r, payload)); return sel; }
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
  return { from, _tables: tables };
}

function ingestPayload(over = {}) {
  return {
    workspace_id: "personal",
    run: { run_id: "run_2026-07-12_weekly", cadence: "weekly" },
    signals: [
      {
        signal_id: "sig_a",
        fingerprint: "fp_a",
        source_type: "codex_session",
        source_ref: "s:1",
        observed_at: "2026-07-12T09:00:00Z",
        title: "t",
        summary: "s",
        sensitivity: "private",
        confidence: 0.9,
      },
    ],
    snapshot: {
      snapshot_id: "snap_w",
      cadence: "weekly",
      period_start: "2026-07-06T00:00:00Z",
      period_end: "2026-07-12T23:59:59Z",
      generated_at: "2026-07-12T10:00:00Z",
      source_coverage: over.source_coverage || { codex_session: { count: 1 } },
      insights: [],
      migrations: [],
    },
    insights: [],
    ...over,
  };
}

let db;
let repo;
beforeEach(() => {
  db = makeDb();
  repo = createRepository(db);
});

// ── /run enqueue behaviour ───────────────────────────────────────────────
describe("queueRadarRun", () => {
  it("inserts exactly one queued run with a stable idempotency key", async () => {
    const res = await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    expect(res.queued).toBe(true);
    expect(res.duplicate).toBe(false);
    expect(res.run.status).toBe("queued");
    expect(res.run.idempotency_key).toBe("run:weekly:2026-07-12");
    const runs = db._tables.strategic_radar_runs;
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("queued");
    expect(runs[0].user_id).toBe(OWNER);
    expect(runs[0].workspace_id).toBe("personal");
  });

  it("retrying the same key is a no-op that returns the existing run", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const res2 = await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    expect(res2.queued).toBe(false);
    expect(res2.duplicate).toBe(true);
    expect(db._tables.strategic_radar_runs).toHaveLength(1);
  });

  it("retrying an already-completed run is also a no-op", async () => {
    const first = await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    // simulate completion
    const row = db._tables.strategic_radar_runs[0];
    row.status = "succeeded";
    const res2 = await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    expect(res2.duplicate).toBe(true);
    expect(res2.run.run_id).toBe(first.run.run_id);
    expect(db._tables.strategic_radar_runs).toHaveLength(1);
  });

  it("re-queues a FAILED run under the same key (retry path)", async () => {
    const first = await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    const row = db._tables.strategic_radar_runs[0];
    row.status = "failed";
    row.error_summary = "skill exited 1";
    row.finished_at = "2026-07-12T03:00:00Z";
    const res2 = await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    expect(res2.queued).toBe(true);
    expect(res2.requeued).toBe(true);
    expect(res2.duplicate).toBe(false);
    expect(res2.run.run_id).toBe(first.run.run_id);
    // same row, reset in place — no second row
    expect(db._tables.strategic_radar_runs).toHaveLength(1);
    expect(db._tables.strategic_radar_runs[0].status).toBe("queued");
    expect(db._tables.strategic_radar_runs[0].error_summary).toBeNull();
    expect(db._tables.strategic_radar_runs[0].finished_at).toBeNull();
    expect(db._tables.strategic_radar_runs[0].metadata.retry_count).toBe(1);
  });

  // ── bounded retry (follow-up to the 2026-07-12 incident): a deterministic
  // crash must not requeue forever — metadata.retry_count caps at 3, after
  // which the row stays failed for manual inspection.
  function failRun(row, summary = "skill exited 1") {
    row.status = "failed";
    row.error_summary = summary;
    row.finished_at = "2026-07-12T03:00:00Z";
  }

  it("increments metadata.retry_count on every retry", async () => {
    await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    const row = db._tables.strategic_radar_runs[0];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      failRun(row, `crash #${attempt}`);
      const res = await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
      expect(res.requeued).toBe(true);
      expect(row.metadata.retry_count).toBe(attempt);
    }
  });

  it("stops retrying after 3 retries — failed row stays failed with retries_exhausted", async () => {
    await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    const row = db._tables.strategic_radar_runs[0];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      failRun(row);
      await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    }
    failRun(row, "still crashing");
    const res = await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    expect(res.queued).toBe(false);
    expect(res.duplicate).toBe(true);
    expect(res.retries_exhausted).toBe(true);
    // the row is untouched: still failed, error kept for inspection
    expect(row.status).toBe("failed");
    expect(row.error_summary).toBe("still crashing");
    expect(row.metadata.retry_count).toBe(3);
    expect(db._tables.strategic_radar_runs).toHaveLength(1);
  });

  it("a retried run that later succeeds is a plain duplicate no-op again", async () => {
    await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    const row = db._tables.strategic_radar_runs[0];
    failRun(row);
    await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    row.status = "succeeded"; // worker claimed the retry and finished
    const res = await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    expect(res.queued).toBe(false);
    expect(res.duplicate).toBe(true);
    expect(res.requeued).toBeUndefined();
    expect(res.retries_exhausted).toBeUndefined();
    expect(row.status).toBe("succeeded");
  });

  it("does NOT re-queue queued or running runs (still duplicate no-ops)", async () => {
    await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
    const row = db._tables.strategic_radar_runs[0];
    for (const st of ["queued", "running"]) {
      row.status = st;
      const res = await queueRadarRun({ cadence: "daily", period: "2026-07-12" }, { userId: OWNER }, repo);
      expect(res.queued).toBe(false);
      expect(res.duplicate).toBe(true);
    }
    expect(db._tables.strategic_radar_runs).toHaveLength(1);
  });
});

// ── migration: runs table gains metadata jsonb for retry accounting ───────
describe("strategic_radar_runs metadata migration", () => {
  it("adds a metadata jsonb column with a {} default (backfills existing rows)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const SQL = readFileSync(
      resolve(here, "..", "..", "..", "supabase/migrations/20260713000000_radar_runs_metadata.sql"),
      "utf8",
    );
    expect(SQL).toMatch(/alter table strategic_radar_runs/i);
    expect(SQL).toMatch(/add column if not exists metadata jsonb not null default '\{\}'::jsonb/i);
  });
});

// ── /run route: enqueue only, never the filesystem ───────────────────────
describe("POST /api/strategic-radar/run route", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const SRC = readFileSync(resolve(here, "..", "app/api/strategic-radar/run/route.js"), "utf8");

  it("never imports or uses node:fs (no local scanning on Vercel)", () => {
    expect(SRC).not.toMatch(/from\s+["']node:fs["']/);
    expect(SRC).not.toMatch(/require\(["']fs["']\)/);
    expect(SRC).not.toMatch(/\bfs\./);
  });

  it("gates on the machine bearer token and enqueues via queueRadarRun", () => {
    expect(SRC).toMatch(/machineAuth/);
    expect(SRC).toMatch(/queueRadarRun/);
  });
});

// ── Part 1: /run accepts machine token OR a strict browser session ────────
// The browser has no machine token, so the run button posts as an
// authenticated session. Security ruling 2026-07-11: the browser channel is
// sessionAuth (session-only — INBOX_TOKEN is public via NEXT_PUBLIC_INBOX_TOKEN,
// so the token/cron branches are disabled) and the machine channel is
// machineAuth with the dedicated STRATEGIC_RADAR_TOKEN only. 401 only when
// neither resolves. It must stay queue-only (no filesystem).
describe("POST /run OR-auth (browser session or machine token)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const SRC = readFileSync(resolve(here, "..", "app/api/strategic-radar/run/route.js"), "utf8");

  it("still accepts the Mac worker's machine bearer token", () => {
    expect(SRC).toMatch(/machineAuth/);
  });

  it("also accepts a strict authenticated browser session (session-only channel)", () => {
    expect(SRC).toMatch(/sessionAuth/);
    expect(SRC).not.toMatch(/resolveUserIdOrOwner/);
  });

  it("401s only when neither the machine token nor a session resolves", () => {
    expect(SRC).toMatch(/if\s*\(\s*!userId\s*\)/);
    expect(SRC).toMatch(/status:\s*401/);
  });

  it("remains queue-only — never scans the local filesystem", () => {
    expect(SRC).not.toMatch(/from\s+["']node:fs["']/);
    expect(SRC).not.toMatch(/require\(["']fs["']\)/);
    expect(SRC).not.toMatch(/\bfs\./);
  });
});

// ── Mac mini worker ──────────────────────────────────────────────────────
// A fetch stub that fulfils the POST /ingest by running the real ingest
// pipeline against the same in-memory repo (so terminal status is set by
// ingest, exactly as in production).
function makeIngestFetch(repoRef) {
  return async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const idempotencyKey = opts.headers["idempotency-key"];
    try {
      const result = await ingestSnapshot(body, { userId: OWNER, workspaceId: "personal", idempotencyKey, repo: repoRef });
      return { ok: true, status: 200, json: async () => result, text: async () => "" };
    } catch (err) {
      return { ok: false, status: err.statusCode || 500, json: async () => ({ error: err.message }), text: async () => err.message };
    }
  };
}

const ENV = { PA_BASE_URL: "http://pa.local", STRATEGIC_RADAR_TOKEN: "tok" };

describe("worker runOnce", () => {
  it("returns claimed:false when the queue is empty", async () => {
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec: async () => ({}), fetch: async () => ({ ok: true, json: async () => ({}) }), env: ENV });
    expect(res.claimed).toBe(false);
  });

  it("claims the oldest queued run, runs the skill, ingests, and ends succeeded", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async (run) => {
      expect(run.status).toBe("running"); // claimed before exec
      return ingestPayload();
    };
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: makeIngestFetch(repo), env: ENV });
    expect(res.claimed).toBe(true);
    expect(res.status).toBe("succeeded");
    const runRow = db._tables.strategic_radar_runs[0];
    expect(runRow.status).toBe("succeeded");
    expect(db._tables.strategic_radar_signals).toHaveLength(1);
  });

  it("partial source failure → status succeeded with the warning kept in source_coverage", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async () =>
      ingestPayload({ source_coverage: { codex_session: { count: 5 }, claude_session: { count: 0, status: "failed" } } });
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: makeIngestFetch(repo), env: ENV });
    expect(res.status).toBe("succeeded");
    const runRow = db._tables.strategic_radar_runs[0];
    expect(["queued", "running", "succeeded", "failed"]).toContain(runRow.status); // never outside the enum
    expect(runRow.status).toBe("succeeded");
    expect(runRow.source_coverage.claude_session.status).toBe("failed");
  });

  it("skill failure → run marked failed, never a false success", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async () => {
      throw new Error("skill exploded");
    };
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: makeIngestFetch(repo), env: ENV });
    expect(res.status).toBe("failed");
    const runRow = db._tables.strategic_radar_runs[0];
    expect(runRow.status).toBe("failed");
    expect(runRow.error_summary).toMatch(/skill exploded/);
  });

  it("ingest HTTP error → run marked failed", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async () => ingestPayload();
    const badFetch = async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => "server error" });
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: badFetch, env: ENV });
    expect(res.status).toBe("failed");
    expect(db._tables.strategic_radar_runs[0].status).toBe("failed");
  });

  // ── 413 fallback (2026-07-12 incident) ─────────────────────────────────
  // A full-history backfill (5.7MB / 1343 signals) exceeded Vercel's function
  // body limit → FUNCTION_PAYLOAD_TOO_LARGE. The worker already holds the
  // service-role repo, so it falls back to ingesting directly instead of
  // needing a hand-written recovery script.
  it("413 → falls back to direct ingest and the run ends succeeded", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    let httpAttempts = 0;
    const exec = async () => ingestPayload();
    const fetch413 = async () => {
      httpAttempts += 1;
      return { ok: false, status: 413, json: async () => ({}), text: async () => "FUNCTION_PAYLOAD_TOO_LARGE" };
    };
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: fetch413, env: ENV });
    expect(httpAttempts).toBe(1); // HTTP was tried first, THEN the fallback
    expect(res.status).toBe("succeeded");
    expect(res.fallback).toBe("direct-ingest");
    const runRow = db._tables.strategic_radar_runs[0];
    expect(runRow.status).toBe("succeeded");
    // The direct ingest actually persisted the payload.
    expect(db._tables.strategic_radar_signals).toHaveLength(1);
    expect(db._tables.strategic_radar_snapshots).toHaveLength(1);
  });

  it("non-413 status whose body says FUNCTION_PAYLOAD_TOO_LARGE also falls back", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async () => ingestPayload();
    const fetchMarker = async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => "Error: FUNCTION_PAYLOAD_TOO_LARGE (body exceeded 4.5MB)",
    });
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: fetchMarker, env: ENV });
    expect(res.status).toBe("succeeded");
    expect(res.fallback).toBe("direct-ingest");
    expect(db._tables.strategic_radar_signals).toHaveLength(1);
  });

  it("a plain 500 (no oversized marker) still fails and does NOT fall back", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async () => ingestPayload();
    const badFetch = async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => "server error" });
    const res = await runOnce({ repo, userId: OWNER, workspaceId: "personal", exec, fetch: badFetch, env: ENV });
    expect(res.status).toBe("failed");
    expect(res.fallback).toBeUndefined();
    // No direct ingest happened — nothing was written.
    expect(db._tables.strategic_radar_signals).toHaveLength(0);
    expect(db._tables.strategic_radar_snapshots).toHaveLength(0);
  });

  it("a failing direct-ingest fallback still marks the run failed (no false success)", async () => {
    await queueRadarRun({ cadence: "weekly", period: "2026-07-12" }, { userId: OWNER }, repo);
    const exec = async () => ingestPayload();
    const fetch413 = async () => ({ ok: false, status: 413, json: async () => ({}), text: async () => "FUNCTION_PAYLOAD_TOO_LARGE" });
    // Injected ingest that blows up (e.g. a DB error during the direct path).
    const ingestSnapshot = async () => {
      throw new Error("direct ingest boom");
    };
    const res = await runOnce({
      repo, userId: OWNER, workspaceId: "personal", exec, fetch: fetch413, env: ENV, ingestSnapshot,
    });
    expect(res.status).toBe("failed");
    expect(res.error).toMatch(/direct ingest boom/);
    expect(db._tables.strategic_radar_runs[0].status).toBe("failed");
  });
});

// ── standalone-safety of the worker script (fix/radar-worker-standalone) ──
// main() runs outside Next.js on the Mac mini: importing resolve-user.js
// drags in next/headers and crashes the process, and env values sourced
// from vercel-pulled .env files carry a literal trailing "\n".
import { cleanEnvValue } from "../scripts/strategic-radar-worker.mjs";

describe("worker standalone safety", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const WORKER_SRC = readFileSync(resolve(here, "..", "scripts/strategic-radar-worker.mjs"), "utf8");

  it("never imports resolve-user (next/headers cannot resolve outside Next)", () => {
    // Match import syntax only — explanatory comments may name the modules.
    expect(WORKER_SRC).not.toMatch(/import\s*\(\s*["'`][^"'`]*resolve-user/);
    expect(WORKER_SRC).not.toMatch(/from\s+["'][^"']*resolve-user/);
    expect(WORKER_SRC).not.toMatch(/import\s*\(\s*["'`]next\/headers/);
    expect(WORKER_SRC).not.toMatch(/from\s+["']next\/headers/);
  });

  it("cleanEnvValue strips literal trailing \\n from shell-sourced env", () => {
    expect(cleanEnvValue("https://x.supabase.co\\n")).toBe("https://x.supabase.co");
    expect(cleanEnvValue("abc\\n\\n")).toBe("abc");
    expect(cleanEnvValue("  padded \\n")).toBe("padded");
    expect(cleanEnvValue("plain")).toBe("plain");
    expect(cleanEnvValue("")).toBeNull();
    expect(cleanEnvValue(undefined)).toBeNull();
  });
});
