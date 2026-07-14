// app/api/strategic-radar/decisions/route.js — POST an append-only decision
// (design doc §7). Browser route: SESSION-ONLY sessionAuth → 401 when no
// session resolves; no owner fallback and no shared-token/cron access
// (INBOX_TOKEN is public via NEXT_PUBLIC_INBOX_TOKEN — security ruling
// 2026-07-11). Reject requires a reason; observe requires review_at
// (enforced by validateDecision in the service).

import { NextResponse } from "next/server";
import { sessionAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import { recordRadarDecision } from "../../lib/strategic-radar/current.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";
import { recordAudit } from "../../lib/audit.js";

export async function POST(request) {
  const userId = await sessionAuth(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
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
    const decision = await recordRadarDecision(body, { userId, workspaceId }, repo);
    await recordAudit({
      userId,
      event: "strategic_radar.decided",
      payload: { insight_id: decision.insight_id, action: decision.action, decision_id: decision.decision_id },
    });
    return NextResponse.json(decision, { status: 201 });
  } catch (err) {
    const status = err.statusCode || 500;
    return NextResponse.json(
      { error: status === 500 ? "internal_error" : "bad_request", message: err.message, details: err.details },
      { status },
    );
  }
}
