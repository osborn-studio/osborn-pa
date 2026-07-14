// app/api/strategic-radar/ingest/route.js — POST ingest (design doc §7).
// Machine route: Bearer STRATEGIC_RADAR_TOKEN ONLY (no shared-token fallback
// — that value is public via NEXT_PUBLIC_INBOX_TOKEN; security ruling
// 2026-07-11), resolved to OWNER_USER_ID; an Idempotency-Key header is
// required. Runs the idempotent ingestSnapshot orchestration on the
// service-role client.

import { NextResponse } from "next/server";
import { machineAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import { ingestSnapshot } from "../../lib/strategic-radar/ingest.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";
import { recordAudit } from "../../lib/audit.js";

export async function POST(request) {
  const gate = machineAuth(request);
  if (!gate.ok) {
    return NextResponse.json({ error: "unauthorized", message: "需要 Bearer STRATEGIC_RADAR_TOKEN" }, { status: 401 });
  }

  const idempotencyKey = request.headers.get("idempotency-key");
  if (!idempotencyKey) {
    return NextResponse.json({ error: "bad_request", message: "Idempotency-Key header is required" }, { status: 400 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const workspaceId = body?.workspace_id || "personal";
  try {
    const repo = createRepository(getSupabase());
    const result = await ingestSnapshot(body, {
      userId: gate.userId,
      workspaceId,
      idempotencyKey,
      repo,
    });
    if (!result.duplicate) {
      await recordAudit({
        userId: gate.userId,
        event: "strategic_radar.ingested",
        payload: {
          run_id: result.run_id,
          signals_inserted: result.signals_inserted,
          signals_merged: result.signals_merged,
          insights_inserted: result.insights_inserted,
        },
      });
    }
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const status = err.statusCode || 500;
    return NextResponse.json(
      { error: status === 500 ? "internal_error" : "bad_request", message: err.message, details: err.details },
      { status },
    );
  }
}
