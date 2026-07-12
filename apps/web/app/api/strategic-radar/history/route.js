// app/api/strategic-radar/history/route.js — GET snapshot history (design doc
// §7). Browser route: SESSION-ONLY sessionAuth → 401 when no session
// resolves; no owner fallback and no shared-token/cron access (INBOX_TOKEN
// is public via NEXT_PUBLIC_INBOX_TOKEN — security ruling 2026-07-11).
// Returns immutable snapshot summaries + explicit quadrant migrations.
// ?limit=12 by default.

import { NextResponse } from "next/server";
import { sessionAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import { getRadarHistory } from "../../lib/strategic-radar/current.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";

export async function GET(request) {
  const userId = await sessionAuth(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspace_id") || "personal";
  const limit = searchParams.get("limit") || undefined;
  try {
    const repo = createRepository(getSupabase());
    const data = await getRadarHistory({ userId, workspaceId }, repo, { limit });
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: err.statusCode || 500 });
  }
}
