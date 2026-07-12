// app/api/strategic-radar/current/route.js — GET current radar (design doc
// §7). Browser route: SESSION-ONLY sessionAuth → 401 when no session
// resolves. No owner fallback, and no shared-token/cron access: INBOX_TOKEN
// ships in the public client bundle via NEXT_PUBLIC_INBOX_TOKEN, so it can
// never gate this feature (gap report P4; security ruling 2026-07-11).

import { NextResponse } from "next/server";
import { sessionAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import { getCurrentRadar } from "../../lib/strategic-radar/current.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";

export async function GET(request) {
  const userId = await sessionAuth(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspace_id") || "personal";
  try {
    const repo = createRepository(getSupabase());
    const data = await getCurrentRadar({ userId, workspaceId }, repo);
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: err.statusCode || 500 });
  }
}
