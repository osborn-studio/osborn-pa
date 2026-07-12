// app/api/strategic-radar/run/route.js — POST enqueue a run (design doc §7;
// gap report P9). This route ONLY inserts a queued row into
// strategic_radar_runs (the queue). It must never scan the local filesystem
// on Vercel — the Mac mini worker claims the queued run and does the local
// analysis.
//
// Auth (two accepted identities, no owner fallback for anonymous browsers;
// security ruling 2026-07-11 — the shared inbox token is public via
// NEXT_PUBLIC_INBOX_TOKEN and can never gate this feature):
//   • machineAuth — Bearer STRATEGIC_RADAR_TOKEN ONLY (no shared-token
//     fallback) resolved to OWNER_USER_ID (the Mac mini worker).
//   • sessionAuth — a strict authenticated browser session with the
//     shared-token/cron branches disabled, so the in-app "run now" button
//     works via session cookies. 401 only when NEITHER resolves.

import { NextResponse } from "next/server";
import { machineAuth, sessionAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import { queueRadarRun } from "../../lib/strategic-radar/ingest.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";
import { recordAudit } from "../../lib/audit.js";

export async function POST(request) {
  // Machine token first (cheap, no auth round-trip); otherwise a session-only
  // browser identity (no owner fallback, no shared token).
  const gate = machineAuth(request);
  let userId = gate.ok ? gate.userId : null;
  if (!userId) {
    userId = await sessionAuth(request);
  }
  if (!userId) {
    return NextResponse.json(
      { error: "unauthorized", message: "需要 Bearer STRATEGIC_RADAR_TOKEN 或已登录会话" },
      { status: 401 },
    );
  }

  let body = {};
  try {
    body = (await request.json()) || {};
  } catch {
    body = {};
  }

  const workspaceId = body?.workspace_id || "personal";
  try {
    const repo = createRepository(getSupabase());
    const result = await queueRadarRun(body, { userId, workspaceId }, repo);
    if (result.queued) {
      await recordAudit({
        userId,
        event: "strategic_radar.run_queued",
        payload: { run_id: result.run.run_id, cadence: result.run.cadence, idempotency_key: result.run.idempotency_key },
      });
    }
    return NextResponse.json(result, { status: result.queued ? 201 : 200 });
  } catch (err) {
    const status = err.statusCode || 500;
    return NextResponse.json(
      { error: status === 500 ? "internal_error" : "bad_request", message: err.message },
      { status },
    );
  }
}
