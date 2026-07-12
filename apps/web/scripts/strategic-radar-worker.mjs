#!/usr/bin/env node
// apps/web/scripts/strategic-radar-worker.mjs — Mac mini local worker
// (design doc §7/§8; gap report P9). strategic_radar_runs IS the queue: the
// worker claims the oldest queued run (status → running), invokes the
// installed strategic-blindspot-radar Skill locally, POSTs the validated
// ingestion payload to PA Cloud /api/strategic-radar/ingest, and lets the
// idempotent ingest pipeline set the terminal status (succeeded, with any
// partial-source warning preserved in source_coverage). A skill or ingest
// failure marks the run failed — never a false success, never a status
// outside the SQL enum (queued|running|succeeded|failed).
//
// Oversized-payload fallback (2026-07-12 incident): a full-history backfill
// (5.7MB / 1343 signals) exceeded Vercel's function body limit — the POST
// returned HTTP 413 FUNCTION_PAYLOAD_TOO_LARGE and the run could only be
// recovered by a hand-written local script. runOnce now detects that case
// and ingests the payload directly via ingestSnapshot with the service-role
// repo it already holds (same idempotency key → run marked succeeded),
// instead of failing. Any other HTTP error still fails the run as before.
//
// runOnce() takes fully injected deps (repo, exec, fetch, env) so it is
// unit-testable with no network and no filesystem. main() wires the real
// service-role repo, `execFile` skill invocation, global fetch, and the
// runtime cursor directory. The cursor dir is referenced only at runtime.

import os from "node:os";
import path from "node:path";
// Static import is safe standalone: ingest.js only depends on the pure
// schema.js (no next/headers), so importing it here does not break the Mac
// mini worker. Used as the 413 fallback path (see runOnce).
import { ingestSnapshot } from "../app/api/lib/strategic-radar/ingest.js";

// Runtime cursor location (design doc §4 — 0700 dir, never used in tests).
export const CURSOR_DIR = path.join(os.homedir(), ".osborn-pa", "strategic-radar", "cursors");

function nowIso(now) {
  return (now ? new Date(now) : new Date()).toISOString();
}

/**
 * Normalize an env value read outside a dotenv parser: `vercel env pull`
 * writes values whose trailing newline survives as a literal backslash-n
 * when the file is `source`d by a shell, which silently breaks URL/uuid
 * comparisons. Exported for tests.
 */
export function cleanEnvValue(value) {
  if (typeof value !== "string") return value ?? null;
  const cleaned = value.replace(/(\\n)+$/, "").trim();
  return cleaned || null;
}

/**
 * Claim and process a single queued run.
 * @param {object} deps
 * @param {object} deps.repo    createRepository(db) instance
 * @param {string} deps.userId  OWNER_USER_ID (machine identity)
 * @param {string} [deps.workspaceId]
 * @param {(run:object)=>Promise<object>} deps.exec  runs the Skill, resolves the ingestion payload
 * @param {typeof fetch} deps.fetch                  POSTs to /ingest
 * @param {object} deps.env     { PA_BASE_URL, STRATEGIC_RADAR_TOKEN }
 * @param {(payload:object, ctx:object)=>Promise<object>} [deps.ingestSnapshot] injectable 413-fallback ingest
 * @param {(...a:any)=>void} [deps.log]
 */
export async function runOnce(deps) {
  const {
    repo,
    userId,
    workspaceId = "personal",
    exec,
    fetch: fetchImpl,
    env,
    now,
    ingestSnapshot: ingestDirect = ingestSnapshot,
    log = () => {},
  } = deps;

  const run = await repo.nextQueuedRun(userId, workspaceId);
  if (!run) return { claimed: false };

  // Lock the run so no second worker grabs it.
  await repo.updateRun(run.id, { status: "running" });
  log(`[radar-worker] claimed run ${run.run_id}`);

  try {
    const runningRun = { ...run, status: "running" };
    const payload = await exec(runningRun);

    const resp = await fetchImpl(`${env.PA_BASE_URL}/api/strategic-radar/ingest`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.STRATEGIC_RADAR_TOKEN}`,
        "idempotency-key": run.idempotency_key,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      const text = typeof resp.text === "function" ? await resp.text() : "";
      // A full-history backfill can exceed Vercel's function body limit
      // (FUNCTION_PAYLOAD_TOO_LARGE, HTTP 413). The worker already holds the
      // service-role repo, so it ingests the payload directly instead of
      // failing the run — the same idempotency key lets the ingest path mark
      // the run succeeded, identical to the HTTP path.
      const oversized = resp.status === 413 || /FUNCTION_PAYLOAD_TOO_LARGE/i.test(text);
      if (oversized) {
        log(`[radar-worker] payload too large for HTTP ingest (status ${resp.status}); falling back to direct ingest`);
        const result = await ingestDirect(payload, {
          userId,
          workspaceId,
          idempotencyKey: run.idempotency_key,
          repo,
        });
        log(`[radar-worker] direct-ingested run ${run.run_id} (duplicate=${!!result.duplicate})`);
        return {
          claimed: true,
          runId: run.run_id,
          status: "succeeded",
          duplicate: !!result.duplicate,
          fallback: "direct-ingest",
        };
      }
      throw new Error(`ingest HTTP ${resp.status}${text ? `: ${text}` : ""}`);
    }
    const body = await resp.json();
    // Ingest already transitioned the run to 'succeeded' (same idempotency
    // key), preserving any partial-source warning in source_coverage.
    log(`[radar-worker] ingested run ${run.run_id} (duplicate=${!!body.duplicate})`);
    return { claimed: true, runId: run.run_id, status: "succeeded", duplicate: !!body.duplicate };
  } catch (err) {
    await repo.updateRun(run.id, {
      status: "failed",
      error_summary: String(err?.message || err).slice(0, 500),
      finished_at: nowIso(now),
    });
    log(`[radar-worker] run ${run.run_id} failed: ${err?.message || err}`);
    return { claimed: true, runId: run.run_id, status: "failed", error: String(err?.message || err) };
  }
}

/**
 * Poll loop: drain the queue, then sleep. Injected deps keep it testable.
 */
export async function pollLoop(deps) {
  const { intervalMs = 15000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), signal } = deps;
  for (;;) {
    if (signal?.aborted) return;
    // Drain everything currently queued before sleeping.
    // eslint-disable-next-line no-await-in-loop
    let drained = await runOnce(deps);
    // eslint-disable-next-line no-await-in-loop
    while (drained.claimed) drained = await runOnce(deps);
    // eslint-disable-next-line no-await-in-loop
    await sleep(intervalMs);
  }
}

// ── main (runtime only; not exercised by tests) ──────────────────────────
async function main() {
  const { createRepository } = await import("../app/api/lib/strategic-radar/repository.js");
  const { getSupabase } = await import("../app/api/lib/knowledge/supabase.js");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const fs = await import("node:fs/promises");
  const execFileAsync = promisify(execFile);

  await fs.mkdir(CURSOR_DIR, { recursive: true, mode: 0o700 });

  const env = {
    PA_BASE_URL: cleanEnvValue(process.env.STRATEGIC_RADAR_PA_BASE_URL) || cleanEnvValue(process.env.PA_BASE_URL) || "http://localhost:3000",
    // The server accepts ONLY the dedicated token (INBOX_TOKEN ships in the
    // public bundle as NEXT_PUBLIC_INBOX_TOKEN and is deliberately rejected),
    // so fail fast instead of polling into guaranteed 401s.
    STRATEGIC_RADAR_TOKEN: cleanEnvValue(process.env.STRATEGIC_RADAR_TOKEN),
  };
  if (!env.STRATEGIC_RADAR_TOKEN) {
    throw new Error("STRATEGIC_RADAR_TOKEN must be set for the strategic radar worker (INBOX_TOKEN is not accepted by the server)");
  }
  // Read OWNER_USER_ID directly: importing resolve-user.js drags in
  // next/headers, which cannot resolve outside a Next.js build — and this
  // script runs standalone on the Mac mini. cleanEnvValue also strips the
  // literal trailing "\n" that vercel-pulled .env files carry when sourced
  // by a shell instead of a dotenv parser.
  const userId = cleanEnvValue(process.env.OWNER_USER_ID);
  if (!userId) throw new Error("OWNER_USER_ID must be set for the strategic radar worker");

  const repo = createRepository(getSupabase());
  const exec = async (run) => {
    // Invoke the installed Skill; it emits the validated ingestion JSON on stdout.
    const skillCmd = cleanEnvValue(process.env.STRATEGIC_RADAR_SKILL_CMD) || "strategic-blindspot-radar";
    const { stdout } = await execFileAsync(
      skillCmd,
      ["--cadence", run.cadence, "--cursor-dir", CURSOR_DIR, "--emit", "ingest-json"],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    return JSON.parse(stdout);
  };

  await pollLoop({ repo, userId, workspaceId: "personal", exec, fetch: globalThis.fetch, env, log: console.log });
}

// Only auto-run when invoked directly (not on import from tests).
const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error("[radar-worker] fatal:", err);
    process.exitCode = 1;
  });
}
